import { z } from "zod";
import { whiteLabelEligible } from "./billing-entitlements.js";
import { capacityAddons, capacityEntries, validCapacityQuantity } from "./capacity-catalog.js";
import { plans } from "./config.js";
import { HttpError, codeDigest, consume, digest, id, parse, safeEqual } from "./primitives.js";

const skus = ["whiteLabel", ...capacityEntries.map(([sku]) => sku)];
const quantities = z.strictObject(Object.fromEntries(skus.map(sku => [sku, z.number().int().nonnegative().optional()])));
const reviewSchema = z.strictObject({ quantities });
const planReviewSchema = z.strictObject({
  plan: z.literal("business"), interval: z.enum(["month", "year"]), workspace: z.uuid().optional(),
});
const applySchema = z.strictObject({ quote: z.string().regex(/^[A-Za-z0-9_-]{1,2048}\.[A-Za-z0-9_-]{43}$/) });
const planApplySchema = applySchema.extend({ workspace: z.uuid().optional() });
const planStatusSchema = z.strictObject({ workspace: z.uuid().optional() });
const quoteWindow = 5 * 60_000;
const providerGrace = 2 * 60_000;
const expand = ["default_payment_method", "customer.invoice_settings.default_payment_method", "latest_invoice"];
const currencyCode = /^[a-z]{3}$/;
const providerConflict = "Your subscription changed. Open Add-ons again to review the current selection.";
const portalReason = "Manage your subscription or payment method in the Stripe billing portal before changing add-ons.";
const planReviewUnavailable = "An online estimate is available for active Pro subscriptions with add-ons that keep their billing interval.";
const planConflict = "Your subscription changed. Review the Agency upgrade again.";

function stripeId(value) {
  return typeof value === "string" ? value : value?.id;
}

export function matchesFixedRecurringPrice(price, interval, currency) {
  return price?.currency === currency && Number.isSafeInteger(price.unit_amount) && price.unit_amount >= 0 &&
    price.billing_scheme === "per_unit" && price.transform_quantity == null && price.custom_unit_amount == null &&
    price.recurring?.usage_type === "licensed" &&
    price.recurring.interval === interval && price.recurring.interval_count === 1;
}

function allowedQuantity(sku, quantity) {
  return sku === "whiteLabel" ? quantity === 0 || quantity === 1 : quantity === 0 || validCapacityQuantity(sku, quantity);
}

function changeKey(actor, kind = "addon") {
  return `billing-${kind}:${actor.workspace}:${actor.id}`;
}

export function registerAddonChanges({ router, auth, store, config, stripe, configured, provider, pricePlans, signSecret, safeInvoiceUrl }) {
  const { db } = store;
  const { requireSession, requireOwner, protectMutation } = auth;

  async function currentSubscription(workspaceId) {
    const workspace = await db.prepare("SELECT stripe_customer, stripe_subscription FROM workspaces WHERE id = ?").get(workspaceId);
    if (!workspace?.stripe_subscription || !workspace.stripe_customer) return null;
    const subscription = await provider(() => stripe.subscriptions.retrieve(workspace.stripe_subscription, { expand }));
    if (subscription?.id !== workspace.stripe_subscription || stripeId(subscription.customer) !== workspace.stripe_customer ||
        subscription.metadata?.workspaceId !== workspaceId) return null;
    return subscription;
  }

  function paymentLink(subscription) {
    const invoice = subscription?.latest_invoice;
    return stripeId(invoice?.customer) === stripeId(subscription?.customer) &&
      (invoice?.currency == null || invoice.currency === subscription?.currency) && invoice?.status === "open"
      ? safeInvoiceUrl(invoice.hosted_invoice_url) : null;
  }

  function describe(subscription, allowPending = false) {
    const pending = subscription?.pending_update;
    const currency = subscription?.currency;
    if (pending && !allowPending) return { state: "pending", invoiceUrl: paymentLink(subscription) };
    if (!subscription || subscription.status !== "active" || typeof currency !== "string" || !currencyCode.test(currency) ||
        subscription.collection_method !== "charge_automatically" ||
        subscription.cancel_at_period_end || subscription.cancel_at || subscription.pause_collection || subscription.schedule ||
        (subscription.latest_invoice?.currency != null && subscription.latest_invoice.currency !== currency) ||
        (!pending && subscription.latest_invoice?.status !== "paid") || subscription.items?.has_more) {
      return { state: "unavailable", reason: portalReason };
    }
    const method = subscription.default_payment_method ?? subscription.customer?.invoice_settings?.default_payment_method;
    if (!["card", "link"].includes(method?.type) || (subscription.default_source && !subscription.default_payment_method)) {
      return { state: "unavailable", reason: portalReason };
    }

    const items = subscription.items?.data ?? [];
    const bases = items.filter(item => pricePlans.has(item.price?.id));
    const base = bases.length === 1 && bases[0];
    const plan = base && pricePlans.get(base.price.id);
    if (!plan || !whiteLabelEligible(plan.plan) || base.quantity !== 1 || !matchesFixedRecurringPrice(base.price, plan.interval, currency)) {
      return { state: "unavailable", reason: portalReason };
    }
    const catalog = Object.fromEntries(skus.map(sku => [
      sku, sku === "whiteLabel" ? config.whiteLabelPrices?.[plan.interval] : config.capacityPrices?.[sku]?.[plan.interval],
    ]).filter(([, priceId]) => priceId));
    const activeItems = new Map();
    for (const item of items) {
      if (item === base) continue;
      const sku = skus.find(candidate => catalog[candidate] === item.price?.id);
      if (!sku || activeItems.has(sku) || !allowedQuantity(sku, item.quantity) || item.quantity === 0 || !matchesFixedRecurringPrice(item.price, plan.interval, currency)) {
        return { state: "unavailable", reason: portalReason };
      }
      activeItems.set(sku, item);
    }
    if (!Object.keys(catalog).length) return { state: "unavailable", reason: "Add-on prices are unavailable for this subscription." };

    const periodEnd = base.current_period_end;
    if (!Number.isSafeInteger(base.current_period_start) || !Number.isSafeInteger(periodEnd) ||
        items.some(item => item.current_period_start !== base.current_period_start || item.current_period_end !== periodEnd)) {
      return { state: "unavailable", reason: portalReason };
    }
    const signature = digest(JSON.stringify({
      subscription: subscription.id, invoice: subscription.latest_invoice.id, method: method.id, catalog,
      items: items.map(item => [item.id, item.price.id, item.quantity, item.current_period_start, item.current_period_end]).sort(),
    }));
    return { state: "ready", plan, base, currency, catalog, activeItems, signature, periodEnd };
  }

  function paymentPending(subscription) {
    return { status: "pending", invoiceUrl: paymentLink(subscription) };
  }

  function eligiblePlanChange(selection, interval) {
    if (selection.state !== "ready" || selection.plan.plan !== "pro" || selection.plan.interval !== interval ||
        !selection.activeItems.size || selection.base.price.unit_amount === 0) return false;
    const ids = [selection.base.id, ...[...selection.activeItems.values()].map(item => item.id)];
    return ids.every(id => typeof id === "string" && id.length > 0) && new Set(ids).size === ids.length;
  }

  function planItems(selection, targetPrice) {
    return [{ id: selection.base.id, price: targetPrice, quantity: 1 }, ...[...selection.activeItems.values()].map(item => ({
      id: item.id, price: item.price.id, quantity: item.quantity,
    }))];
  }

  function itemSignature(items) {
    return digest(JSON.stringify(items.map(({ id, price, quantity }) => [id, stripeId(price), quantity]).sort()));
  }

  function pendingPlanChange(subscription) {
    const pending = subscription?.pending_update;
    if (!pending || !Number.isSafeInteger(pending.expires_at) || pending.expires_at * 1000 <= Date.now() ||
        !Array.isArray(pending.subscription_items) || pending.cancel_at_period_end || pending.trial_end || pending.trial_from_plan ||
        (pending.billing_cycle_anchor != null && pending.billing_cycle_anchor !== subscription.billing_cycle_anchor)) return null;
    const selection = describe(subscription, true);
    const interval = selection.plan?.interval;
    if (!eligiblePlanChange(selection, interval)) return null;
    const targetPrice = config.prices.business[interval];
    if (!targetPrice) return null;
    const expected = planItems(selection, targetPrice);
    const targetSignature = itemSignature(expected);
    if (itemSignature(pending.subscription_items.map(item => ({ ...item, quantity: item.quantity ?? 1 }))) !== targetSignature) return null;
    return {
      interval,
      invoiceUrl: subscriptionInvoice(subscription) ? paymentLink(subscription) : null,
      targetSignature,
    };
  }

  function subscriptionInvoice(subscription) {
    const invoice = subscription.latest_invoice;
    const invoiceSubscription = stripeId(invoice?.parent?.subscription_details?.subscription ?? invoice?.subscription);
    return invoice?.id && invoiceSubscription === subscription.id && stripeId(invoice.customer) === stripeId(subscription.customer) &&
      (invoice.currency == null || invoice.currency === subscription.currency)
      ? invoice : null;
  }

  function appliedPlanChange(subscription, terms) {
    const items = subscription.items?.data;
    return !subscription.pending_update && subscription.status === "active" && subscriptionInvoice(subscription)?.status === "paid" &&
      !subscription.items?.has_more && Array.isArray(items) && itemSignature(items) === terms.targetSignature &&
      items.every(item => matchesFixedRecurringPrice(item.price, terms.interval, subscription.currency));
  }

  function changeSet(selection, desired) {
    if (selection.state !== "ready") throw new HttpError(409, selection.reason ?? "Complete the pending Stripe invoice before changing add-ons.");
    const changes = [];
    for (const [sku, after] of Object.entries(desired)) {
      if (!selection.catalog[sku] || !allowedQuantity(sku, after)) throw new HttpError(400, "Choose an available add-on and valid quantity.");
      if (sku === "storage" && after > 0 &&
          plans[selection.plan.plan].attachmentStorageBytes + after * capacityAddons.storage.units > config.GLOBAL_ATTACHMENT_STORAGE_BYTES) {
        throw new HttpError(409, "The selected storage packs exceed this deployment's capacity.");
      }
      const item = selection.activeItems.get(sku);
      const before = item?.quantity ?? 0;
      if (before === after) continue;
      const instruction = item ? { id: item.id, ...(after ? { quantity: after } : { deleted: true }) }
        : { price: selection.catalog[sku], quantity: after };
      changes.push({ sku, before, after, instruction });
    }
    return changes;
  }

  async function rateFor(sku, selection) {
    const price = await provider(() => stripe.prices.retrieve(selection.catalog[sku]));
    if (price?.id !== selection.catalog[sku] || !matchesFixedRecurringPrice(price, selection.plan.interval, selection.currency)) return null;
    return { amount: price.unit_amount, canIncrease: price.active === true };
  }

  function reviewLines(changes, selection) {
    return Promise.all(changes.map(async ({ sku, before, after }) => {
      const rate = await rateFor(sku, selection);
      if (!rate || (after > before && !rate.canIncrease) || !Number.isSafeInteger(rate.amount * after)) {
        throw new HttpError(409, "An add-on price or quantity is unavailable. Review your selection.");
      }
      return { sku, before, after, amount: rate.amount };
    }));
  }

  async function invoicePreview(subscription, options) {
    const result = await provider(() => stripe.invoices.createPreview({ subscription: subscription.id, ...options }));
    const invoiceSubscription = stripeId(result?.parent?.subscription_details?.subscription);
    if (result?.currency !== subscription.currency || stripeId(result.customer) !== stripeId(subscription.customer) ||
        (invoiceSubscription && invoiceSubscription !== subscription.id) ||
        result.lines?.has_more || !Array.isArray(result.lines?.data) ||
        (result.automatic_tax?.enabled && result.automatic_tax.status !== "complete")) {
      throw new HttpError(409, "Stripe could not estimate this update. Check billing details in the Stripe portal.");
    }
    return result;
  }

  async function preview(subscription, items, when) {
    const result = await invoicePreview(subscription, {
      subscription_details: { items, proration_behavior: "always_invoice", proration_date: when },
    });
    let adjustment = 0;
    for (const line of result.lines.data) {
      const details = line.parent?.subscription_item_details ?? line.parent?.invoice_item_details;
      if (details?.proration && line.period?.start === when) {
        adjustment += line.amount;
        for (const tax of line.taxes ?? []) if (tax.tax_behavior === "exclusive") adjustment += tax.amount;
      }
    }
    if (!Number.isSafeInteger(adjustment)) throw new HttpError(502, "Stripe returned an incomplete estimate.");
    return adjustment;
  }

  async function recurringPreview(subscription, items, expectedItems) {
    const result = await invoicePreview(subscription, {
      preview_mode: "recurring", subscription_details: { items, proration_behavior: "none" },
    });
    const prices = result.lines.data.filter(line => line?.parent?.type === "subscription_item_details");
    if (!Number.isSafeInteger(result.total) || result.total < 0 || prices.length !== expectedItems.length ||
        expectedItems.some(({ price, quantity }) => !prices.some(line =>
          stripeId(line.pricing?.price_details?.price) === price && line.quantity === quantity))) {
      throw new HttpError(502, "Stripe returned an incomplete recurring estimate.");
    }
    return result.total;
  }

  async function agencyPrice(selection, interval) {
    const storage = selection.activeItems.get("storage");
    if (storage && plans.business.attachmentStorageBytes + storage.quantity * capacityAddons.storage.units > config.GLOBAL_ATTACHMENT_STORAGE_BYTES) {
      throw new HttpError(409, "The current storage packs exceed this deployment's capacity on the new plan.");
    }
    const priceId = config.prices.business[interval];
    const unavailable = "The Agency price is unavailable for this billing interval.";
    if (!priceId) throw new HttpError(409, unavailable);
    const replacement = await provider(() => stripe.prices.retrieve(priceId));
    if (replacement?.id !== priceId || replacement.active !== true ||
        !matchesFixedRecurringPrice(replacement, interval, selection.currency) || replacement.unit_amount === 0) {
      throw new HttpError(409, unavailable);
    }
    return replacement;
  }

  function planEstimate(subscription, expectedItems, when) {
    const items = [expectedItems[0]];
    return Promise.all([preview(subscription, items, when), recurringPreview(subscription, items, expectedItems)]);
  }

  function sign(actor, data, kind) {
    const encoded = Buffer.from(JSON.stringify(data)).toString("base64url");
    return encoded + "." + codeDigest(signSecret, changeKey(actor, kind), encoded);
  }

  function readQuote(actor, quote, kind) {
    const [encoded, expected] = quote.split(".");
    const expired = kind === "plan" ? "This review has expired. Review the Agency upgrade again." : "This review has expired. Review the add-on changes again.";
    if (!safeEqual(expected, codeDigest(signSecret, changeKey(actor, kind), encoded))) throw new HttpError(409, expired);
    const data = JSON.parse(Buffer.from(encoded, "base64url").toString());
    if (data.expiresAt <= Date.now()) throw new HttpError(409, expired);
    return data;
  }

  async function lock(workspace, requestId, expiresAt, startedId = requestId) {
    const now = Date.now();
    const claimed = await db.prepare(`
      INSERT INTO billing_addon_requests (workspace, request_id, expires_at, in_flight_until) VALUES (?, ?, ?, ?)
      ON CONFLICT (workspace) DO UPDATE SET request_id = CASE
        WHEN billing_addon_requests.request_id = ? AND billing_addon_requests.expires_at > ? THEN billing_addon_requests.request_id
        ELSE excluded.request_id END, expires_at = excluded.expires_at,
        in_flight_until = excluded.in_flight_until
      WHERE billing_addon_requests.expires_at <= ? OR
        (billing_addon_requests.request_id IN (excluded.request_id, ?) AND billing_addon_requests.in_flight_until <= ?)
      RETURNING request_id
    `).get(workspace, requestId, expiresAt + providerGrace, now + providerGrace, startedId, now, now, startedId, now);
    if (!claimed) throw new HttpError(409, "Another subscription update is being processed. Refresh billing before trying again.");
    return claimed.request_id;
  }

  function release(workspace, requestId) {
    return db.prepare("DELETE FROM billing_addon_requests WHERE workspace = ? AND request_id = ?").run(workspace, requestId);
  }

  function allowRetry(workspace, requestId) {
    return db.prepare("UPDATE billing_addon_requests SET in_flight_until = 0 WHERE workspace = ? AND request_id = ?")
      .run(workspace, requestId);
  }

  async function markProviderStarted(workspace, requestId, startedId) {
    const claimed = await db.prepare("UPDATE billing_addon_requests SET request_id = ? WHERE workspace = ? AND request_id = ? AND in_flight_until > ?")
      .run(startedId, workspace, requestId, Date.now());
    if (!claimed.changes) throw new HttpError(409, planConflict);
  }

  function activeWorkspace(req, requestedWorkspace) {
    const { workspace } = req.actor;
    if (requestedWorkspace !== undefined && requestedWorkspace !== workspace) {
      throw new HttpError(409, "The active workspace changed. Reload the page to continue.");
    }
    return workspace;
  }

  router.get("/billing/addons", requireSession, requireOwner, configured, async (req, res) => {
    activeWorkspace(req, req.query.workspace);
    await consume(db, "billing-addons:" + req.actor.workspace, 30, 60_000);
    const subscription = await currentSubscription(req.actor.workspace);
    const selection = describe(subscription);
    if (selection.state !== "ready") return res.json(selection);
    const addons = await Promise.all(Object.keys(selection.catalog).map(async sku => {
      const rate = await rateFor(sku, selection);
      const quantity = selection.activeItems.get(sku)?.quantity ?? 0;
      return [sku, { quantity, amount: rate?.amount ?? null, canIncrease: rate?.canIncrease ?? false }];
    }));
    return res.json({ state: "ready", interval: selection.plan.interval, currency: selection.currency, addons: Object.fromEntries(addons) });
  });

  router.post("/billing/addons/review", protectMutation, requireSession, requireOwner, configured, async (req, res) => {
    activeWorkspace(req, req.query.workspace);
    const desired = parse(reviewSchema, req.body).quantities;
    await consume(db, "billing-addon-review:" + req.actor.workspace, 20, 60_000);
    const subscription = await currentSubscription(req.actor.workspace);
    const selection = describe(subscription);
    const changes = changeSet(selection, desired);
    if (!changes.length) throw new HttpError(400, "Choose at least one add-on change.");
    const when = Math.floor(Date.now() / 1000);
    const expiresAt = Math.min(Date.now() + quoteWindow, selection.periodEnd * 1000);
    if (expiresAt - Date.now() < 1_000) throw new HttpError(409, "Stripe is closing your billing period. Review the change after renewal.");
    const [lines, adjustment] = await Promise.all([
      reviewLines(changes, selection), preview(subscription, changes.map(change => change.instruction), when),
    ]);
    const { currency, signature } = selection;
    const current = describe(await currentSubscription(req.actor.workspace));
    if (current.signature !== signature || current.currency !== currency || Date.now() >= expiresAt) {
      throw new HttpError(409, providerConflict);
    }
    const quote = sign(req.actor, { key: id(), expiresAt, when, adjustment, currency, signature, desired, subscription: subscription.id });
    return res.json({ quote, adjustment, currency, expiresAt, interval: selection.plan.interval, changes: lines });
  });

  router.get("/billing/plan-changes", requireSession, requireOwner, configured, async (req, res) => {
    const workspace = activeWorkspace(req, parse(planStatusSchema, req.query).workspace);
    await consume(db, "billing-plan-status:" + workspace, 30, 60_000);
    const subscription = await currentSubscription(workspace);
    const pending = pendingPlanChange(subscription);
    if (pending) return res.json({ state: "pending", interval: pending.interval, invoiceUrl: pending.invoiceUrl });
    const selection = describe(subscription);
    const interval = selection.plan?.interval;
    if (!eligiblePlanChange(selection, interval) || !config.prices.business[interval]) return res.json({ state: "unavailable" });
    return res.json({ state: "ready", interval });
  });

  router.post("/billing/plan-changes/review", protectMutation, requireSession, requireOwner, configured, async (req, res) => {
    const { plan, interval, workspace: requestedWorkspace } = parse(planReviewSchema, req.body);
    const workspace = activeWorkspace(req, requestedWorkspace);
    await consume(db, "billing-plan-review:" + workspace, 10, 60_000);
    const subscription = await currentSubscription(workspace);
    const selection = describe(subscription);
    if (!eligiblePlanChange(selection, interval)) throw new HttpError(409, planReviewUnavailable);
    const replacement = await agencyPrice(selection, interval);

    const now = Date.now();
    const when = Math.floor(now / 1000);
    const expiresAt = Math.min(now + quoteWindow, selection.periodEnd * 1000);
    if (when < selection.base.current_period_start || expiresAt - now < 1_000) {
      throw new HttpError(409, "Stripe is updating your billing period. Review the change after renewal.");
    }
    const expectedItems = planItems(selection, replacement.id);
    const [adjustment, recurringTotal] = await planEstimate(subscription, expectedItems, when);
    const current = describe(await currentSubscription(workspace));
    if (current.signature !== selection.signature || current.currency !== selection.currency || Date.now() >= expiresAt) {
      throw new HttpError(409, "Your subscription changed during the estimate. Review the change again.");
    }

    const addOns = [...selection.activeItems].map(([sku, item]) => ({ sku, quantity: item.quantity, unitAmount: item.price.unit_amount }));
    const { currency } = selection;
    const quote = sign(req.actor, {
      key: id(), expiresAt, when, interval, adjustment, recurringTotal, currency, priceId: replacement.id,
      subscription: subscription.id, signature: selection.signature, targetSignature: itemSignature(expectedItems),
    }, "plan");
    return res.json({
      quote, expiresAt, adjustment, recurringTotal, currency, interval, nextBillingDate: selection.periodEnd * 1000,
      from: { plan: selection.plan.plan, unitAmount: selection.base.price.unit_amount }, to: { plan, unitAmount: replacement.unit_amount }, addOns,
    });
  });

  router.post("/billing/plan-changes/apply", protectMutation, requireSession, requireOwner, configured, async (req, res) => {
    const { quote, workspace: requestedWorkspace } = parse(planApplySchema, req.body);
    const workspace = activeWorkspace(req, requestedWorkspace);
    const terms = readQuote(req.actor, quote, "plan");
    const currency = terms.currency ?? "usd";
    await consume(db, "billing-plan-apply:" + workspace, 10, 60_000);

    const startedId = "plan:" + terms.key;
    let claim = await lock(workspace, terms.key, terms.expiresAt, startedId);
    try {
      const subscription = await currentSubscription(workspace);
      if (!subscription || subscription.id !== terms.subscription || subscription.currency !== currency) throw new HttpError(409, planConflict);
      if (subscription.pending_update) {
        const pending = pendingPlanChange(subscription);
        if (claim !== startedId || pending?.targetSignature !== terms.targetSignature) throw new HttpError(409, planConflict);
        await allowRetry(workspace, claim);
        return res.json({ status: "pending", invoiceUrl: pending.invoiceUrl });
      }
      if (appliedPlanChange(subscription, terms)) {
        await release(workspace, claim);
        return res.json({ status: "applied" });
      }
      const selection = describe(subscription);
      if (!eligiblePlanChange(selection, terms.interval) || selection.signature !== terms.signature) throw new HttpError(409, planConflict);
      const replacement = await agencyPrice(selection, terms.interval);
      const expectedItems = planItems(selection, replacement.id);
      if (replacement.id !== terms.priceId || itemSignature(expectedItems) !== terms.targetSignature) throw new HttpError(409, planConflict);
      const [adjustment, recurringTotal] = await planEstimate(subscription, expectedItems, terms.when);
      if (adjustment !== terms.adjustment || recurringTotal !== terms.recurringTotal) {
        throw new HttpError(409, "The estimated price changed. Review the Agency upgrade again.");
      }
      const current = describe(await currentSubscription(workspace));
      if (current.signature !== terms.signature || current.currency !== currency || Date.now() >= terms.expiresAt) throw new HttpError(409, planConflict);

      // Stripe holds the new price until the upgrade invoice is paid.
      if (claim !== startedId) await markProviderStarted(workspace, claim, startedId);
      claim = startedId;
      const updated = await provider(() => stripe.subscriptions.update(subscription.id, {
        items: [expectedItems[0]], expand,
        payment_behavior: "pending_if_incomplete", proration_behavior: "always_invoice", proration_date: terms.when,
      }, { idempotencyKey: "forms4web-plan:" + terms.key }));
      if (updated?.id !== subscription.id || updated.currency !== currency || stripeId(updated.customer) !== stripeId(subscription.customer) ||
          updated.metadata?.workspaceId !== workspace) {
        throw new HttpError(502, "Stripe is still verifying the change. Check billing status before trying again.");
      }
      if (appliedPlanChange(updated, terms)) {
        await release(workspace, claim);
        return res.json({ status: "applied" });
      }
      await allowRetry(workspace, claim);
      const pending = pendingPlanChange(updated);
      if (pending?.targetSignature === terms.targetSignature) return res.json({ status: "pending", invoiceUrl: pending.invoiceUrl });
      return res.json({ status: "processing" });
    } catch (error) {
      await (claim === startedId ? allowRetry(workspace, claim) : release(workspace, claim)).catch(() => {});
      throw error;
    }
  });

  router.post("/billing/addons/apply", protectMutation, requireSession, requireOwner, configured, async (req, res) => {
    activeWorkspace(req, req.query.workspace);
    const { quote } = parse(applySchema, req.body);
    const terms = readQuote(req.actor, quote);
    const currency = terms.currency ?? "usd";
    const { workspace } = req.actor;
    await consume(db, "billing-addon-apply:" + workspace, 10, 60_000);

    await lock(workspace, terms.key, terms.expiresAt);
    let providerStarted = false;
    try {
      const subscription = await currentSubscription(workspace);
      if (!subscription || subscription.id !== terms.subscription || subscription.currency !== currency) throw new HttpError(409, providerConflict);
      if (subscription.pending_update) {
        await release(workspace, terms.key);
        return res.json(paymentPending(subscription));
      }
      const selection = describe(subscription);
      const changes = changeSet(selection, terms.desired);
      if (!changes.length) {
        await release(workspace, terms.key);
        return res.json({ status: "applied" });
      }
      if (selection.signature !== terms.signature) throw new HttpError(409, providerConflict);
      const items = changes.map(change => change.instruction);
      const [currentAdjustment] = await Promise.all([
        preview(subscription, items, terms.when), reviewLines(changes, selection),
      ]);
      if (currentAdjustment !== terms.adjustment) throw new HttpError(409, "The estimated proration changed. Review the add-ons again.");
      const current = describe(await currentSubscription(workspace));
      if (current.signature !== terms.signature || current.currency !== currency || Date.now() >= terms.expiresAt) {
        throw new HttpError(409, providerConflict);
      }

      // Capture the exact plan, active items, and proration date the owner approved.
      // Stripe holds any unpaid update on the invoice and keeps the previous items live.
      providerStarted = true;
      const updated = await provider(() => stripe.subscriptions.update(subscription.id, {
        items,
        expand: ["latest_invoice"],
        payment_behavior: "pending_if_incomplete",
        proration_behavior: "always_invoice",
        proration_date: terms.when,
      }, { idempotencyKey: "forms4web-addon:" + terms.key }));

      if (updated?.id !== subscription.id || updated.currency !== currency || stripeId(updated.customer) !== stripeId(subscription.customer) ||
          updated.metadata?.workspaceId !== workspace) {
        throw new HttpError(502, "Stripe is still verifying the change. Check billing status before trying again.");
      }
      if (updated.pending_update) {
        await release(workspace, terms.key);
        return res.json(paymentPending(updated));
      }
      const currentItems = updated.items?.data;
      const invoice = updated.latest_invoice;
      const applied = updated.status === "active" && invoice?.status === "paid" && (invoice.currency == null || invoice.currency === currency) &&
        !updated.items?.has_more && Array.isArray(currentItems) &&
        currentItems.every(item => matchesFixedRecurringPrice(item.price, selection.plan.interval, currency)) &&
        changes.every(({ sku, after }) => (currentItems.find(item => item.price.id === selection.catalog[sku])?.quantity ?? 0) === after);
      if (applied) {
        await release(workspace, terms.key);
        return res.json({ status: "applied" });
      }
      await allowRetry(workspace, terms.key);
      return res.json({ status: "processing" });
    } catch (error) {
      await (providerStarted ? allowRetry(workspace, terms.key) : release(workspace, terms.key)).catch(() => {});
      throw error;
    }
  });
}
