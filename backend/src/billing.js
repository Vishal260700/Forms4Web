import { Router } from "express";
import Stripe from "stripe";
import { z } from "zod";
import { matchesFixedRecurringPrice, registerAddonChanges } from "./billing-addon-changes.js";
import { registerBillingDetails } from "./billing-details.js";
import { whiteLabelEligible } from "./billing-entitlements.js";
import { capacityAddons, capacityEntries, validCapacityQuantity } from "./capacity-catalog.js";
import { plans } from "./config.js";
import { HttpError, codeDigest, consume, id, parse, randomToken, safeEqual } from "./primitives.js";

const checkoutQuoteSchema = z.strictObject({
  currency: z.string().regex(/^[a-z]{3}$/),
  subtotal: z.number().int().nonnegative(),
});
const checkoutSchema = z.object({
  plan: z.enum(["pro", "business"]),
  interval: z.enum(["month", "year"]),
  workspace: z.uuid().optional(),
  expectedPrice: checkoutQuoteSchema.optional(),
  whiteLabel: z.boolean().default(false),
  capacityPacks: z.strictObject(Object.fromEntries(capacityEntries.map(([sku]) =>
    [sku, z.number().int().nonnegative().optional()]))).optional(),
});
const pendingCheckoutSchema = z.strictObject({
  reference: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  action: z.enum(["resume", "discard"]),
  workspace: z.uuid().optional(),
});
const checkoutReturnSchema = z.strictObject({
  workspace: z.uuid(),
  sessionId: z.string().regex(/^cs_[A-Za-z0-9_]{1,200}$/),
});
const optionalWorkspace = z.object({ workspace: z.uuid().optional() });
const addonPricesSchema = z.object({ interval: z.enum(["month", "year"]) });
const invoiceIdPattern = /^in_[A-Za-z0-9_]{1,128}$/;
const invoiceCursorSchema = z.object({ cursor: z.string().regex(/^in_[A-Za-z0-9_]{1,128}\.[A-Za-z0-9_-]{43}$/).optional() });
const invoiceStatuses = new Set(["open", "paid", "uncollectible", "void"]);
const invoiceHosts = new Set(["invoice.stripe.com", "pay.stripe.com"]);
const reconcileEvents = new Set([
  "customer.subscription.created", "customer.subscription.updated",
  "customer.subscription.pending_update_applied", "customer.subscription.pending_update_expired",
]);
const checkoutEvents = new Set(["checkout.session.completed", "checkout.session.expired"]);
const invoicePaidEvent = "invoice.paid";
const eligible = new Set(["active", "trialing"]);
const ended = new Set(["canceled", "incomplete_expired"]);
const subscriptionStatuses = new Set([...eligible, ...ended, "incomplete", "past_due", "unpaid", "paused"]);
const checkoutWindow = 2 * 60 * 60_000;
const checkoutMinimum = 31 * 60_000;
const priceCatalogLifetime = 60_000;
const reconciliationWindow = 90_000;
const clearCheckout = "checkout_key = NULL, checkout_until = NULL, checkout_price = NULL, checkout_session = NULL";

function safeInvoiceUrl(value) {
  if (!value) return null;
  try {
    const url = new URL(value);
    if (url.protocol === "https:" && !url.port && !url.username && !url.password && invoiceHosts.has(url.hostname)) return url.href;
  } catch { /* The provider did not supply a usable invoice link. */ }
  return null;
}

function billingTimestamp(seconds) {
  return Number.isSafeInteger(seconds) && seconds > 0 && seconds <= 8_640_000_000_000 ? seconds * 1000 : null;
}

function stripeId(value) {
  return typeof value === "string" ? value : value?.id;
}

function checkoutPrice(price, id, interval) {
  if (price?.id !== id || price.active !== true || !/^[a-z]{3}$/.test(price.currency) ||
      !matchesFixedRecurringPrice(price, interval, price.currency)) return null;
  return { amount: price.unit_amount, currency: price.currency };
}

function invoiceSubscriptionId(invoice) {
  if (invoice.parent) {
    return invoice.parent.type === "subscription_details" ? stripeId(invoice.parent.subscription_details?.subscription) : undefined;
  }
  // Webhook deliveries can still use versions before Stripe moved this field under parent.
  return stripeId(invoice.subscription);
}

export function createBilling(config, store, auth, providerClient, findAgreement) {
  const { db, transaction } = store;
  const stripe = config.stripe ? providerClient ?? new Stripe(config.STRIPE_SECRET_KEY, { timeout: 10_000, maxNetworkRetries: 1 }) : null;
  const router = Router();
  const { requireSession, requireOwner, protectMutation } = auth;
  const pricePlans = new Map(Object.entries(config.prices).flatMap(([plan, options]) =>
    Object.entries(options).filter(([, price]) => price).map(([interval, price]) => [price, { plan, interval }])));
  const addonPrices = config.whiteLabelPrices ?? {};
  const addonSet = new Set(Object.values(addonPrices).filter(Boolean));
  const capacityPrices = config.capacityPrices ?? {};
  const capacityPriceSkus = new Map(Object.entries(capacityPrices).flatMap(([sku, prices]) =>
    Object.values(prices).filter(Boolean).map(price => [price, sku])));
  const reconciling = new Map();
  const cursorSecret = config.AUTH_SECRET ?? randomToken();
  let priceCatalog;

  function configured(_req, _res, next) {
    if (!stripe) throw new HttpError(503, "Billing is not configured for this deployment.");
    next();
  }

  function requireWorkspace(actor, expected) {
    if (expected !== undefined && expected !== actor.workspace) {
      throw new HttpError(409, "The active workspace changed. Reload the page to continue.");
    }
  }

  function billingReturn(workspace, result) {
    return config.origin + "/app/billing?" + new URLSearchParams({ ...result, workspace });
  }

  async function provider(operation) {
    try { return await operation(); } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(502, "The billing provider is temporarily unavailable. Try again shortly.");
    }
  }

  function readCheckoutPrice(priceId, interval) {
    return provider(async () => {
      try {
        return checkoutPrice(await stripe.prices.retrieve(priceId), priceId, interval);
      } catch (error) {
        if (error?.code === "resource_missing" && error?.statusCode === 404) return null;
        throw error;
      }
    });
  }

  async function readPriceCatalog() {
    if (priceCatalog?.expiresAt > Date.now()) return priceCatalog.result;
    const configuredPrices = {
      ...Object.fromEntries(["pro", "business"].map(plan => [plan, config.prices[plan]])),
      whiteLabel: addonPrices,
      ...capacityPrices,
    };
    const result = Promise.all(Object.entries(configuredPrices).map(async ([sku, intervals]) => {
      const entries = await Promise.all(Object.entries(intervals).filter(([, priceId]) => priceId).map(async ([interval, priceId]) => [
        interval, await readCheckoutPrice(priceId, interval),
      ]));
      return [sku, Object.fromEntries(entries.filter(([, price]) => price))];
    })).then(Object.fromEntries);
    priceCatalog = { result, expiresAt: Date.now() + priceCatalogLifetime };
    try {
      return await result;
    } catch (error) {
      if (priceCatalog?.result === result) priceCatalog = undefined;
      throw error;
    }
  }

  async function ensureCustomer(workspace, actor) {
    if (workspace.stripe_customer) return workspace.stripe_customer;
    const customer = await provider(() => stripe.customers.create({
      email: actor.email, name: workspace.name, metadata: { workspaceId: workspace.id },
    }, { idempotencyKey: "forms4web-workspace:" + workspace.id }));
    await db.prepare("UPDATE workspaces SET stripe_customer = ? WHERE id = ? AND stripe_customer IS NULL")
      .run(customer.id, workspace.id);
    const updated = await db.prepare("SELECT stripe_customer FROM workspaces WHERE id = ?").get(workspace.id);
    if (!updated?.stripe_customer) throw new HttpError(404, "Workspace not found.");
    return updated.stripe_customer;
  }

  async function startCheckout(actor, { plan, interval, whiteLabel = false, capacityPacks = {}, expectedPrice }) {
    const workspaceId = actor.workspace;
    await consume(db, "checkout:" + workspaceId, 10, 60_000);
    const price = config.prices[plan][interval];
    const addon = whiteLabel && whiteLabelEligible(plan) ? addonPrices[interval] : undefined;
    if (whiteLabel && !addon) throw new HttpError(409, "Email branding removal is unavailable for this checkout.");
    const capacityItems = capacityEntries.flatMap(([sku]) => {
      const quantity = capacityPacks[sku] ?? 0;
      if (!quantity) return [];
      const addonPrice = capacityPrices[sku]?.[interval];
      if (!whiteLabelEligible(plan) || !addonPrice || !validCapacityQuantity(sku, quantity)) {
        throw new HttpError(409, "The selected capacity add-on is unavailable for this checkout.");
      }
      if (sku === "storage" &&
        plans[plan].attachmentStorageBytes + quantity * capacityAddons.storage.units > config.GLOBAL_ATTACHMENT_STORAGE_BYTES) {
        throw new HttpError(409, "The selected storage packs exceed this deployment's capacity.");
      }
      return [{ price: addonPrice, quantity }];
    });
    const items = [{ price, quantity: 1 }, ...(addon ? [{ price: addon, quantity: 1 }] : []), ...capacityItems];
    if (expectedPrice) {
      const quotes = await Promise.all(items.map(item => readCheckoutPrice(item.price, interval)));
      const subtotal = quotes.reduce((total, quote, index) => total + (quote?.amount ?? 0) * items[index].quantity, 0);
      if (quotes.some(quote => quote?.currency !== expectedPrice.currency) || !Number.isSafeInteger(subtotal) || subtotal !== expectedPrice.subtotal) {
        priceCatalog = undefined;
        throw new HttpError(409, "The checkout prices changed or use different currencies. Review the latest prices.");
      }
    }
    const legacySelection = capacityItems.length ? JSON.stringify(items) : addon ? JSON.stringify([price, addon]) : price;
    const selection = expectedPrice ? JSON.stringify({ items, currency: expectedPrice.currency, subtotal: expectedPrice.subtotal }) : legacySelection;
    const workspace = await transaction(async () => {
      const selected = await db.prepare("SELECT * FROM workspaces WHERE id = ?").get(workspaceId);
      if (!selected) throw new HttpError(404, "Workspace not found.");
      if (selected.stripe_subscription) throw new HttpError(409, "Manage the current subscription from the billing portal.");
      if (selected.checkout_until > Date.now()) {
        if (![selection, legacySelection].includes(selected.checkout_price)) throw new HttpError(409, "Complete or wait for the existing checkout to expire before changing your selection.");
        return selected;
      }
      return db.prepare(`
        UPDATE workspaces SET checkout_key = ?, checkout_until = ?, checkout_price = ?, checkout_session = NULL
        WHERE id = ? RETURNING *
      `).get(id(), Date.now() + checkoutWindow, selection, workspaceId);
    });
    if (workspace.checkout_session) {
      const checkout = await provider(() => stripe.checkout.sessions.retrieve(workspace.checkout_session));
      if (checkout.status === "open" && checkout.url) return checkout.url;
      throw new HttpError(409, "This checkout is complete. Refresh billing after processing finishes.");
    }
    if (workspace.checkout_until - Date.now() <= checkoutMinimum) {
      const error = new HttpError(409, "The prior checkout is expiring. Try starting checkout again after it expires.");
      error.retryAfter = Math.max(0, Math.ceil((workspace.checkout_until - Date.now()) / 1000));
      throw error;
    }
    const customer = await ensureCustomer(workspace, actor);
    const currency = expectedPrice && workspace.checkout_price === selection ? expectedPrice.currency : undefined;
    const checkout = await provider(() => stripe.checkout.sessions.create({
      mode: "subscription", customer, client_reference_id: workspaceId, expires_at: Math.floor(workspace.checkout_until / 1000),
      ...(currency && { currency, adaptive_pricing: { enabled: false } }),
      line_items: items,
      metadata: { workspaceId, checkoutKey: workspace.checkout_key },
      subscription_data: { metadata: { workspaceId } },
      success_url: billingReturn(workspaceId, { checkout: "success" }) + "&session_id={CHECKOUT_SESSION_ID}",
      cancel_url: billingReturn(workspaceId, { checkout: "cancelled" }),
    }, { idempotencyKey: "forms4web-checkout:" + workspace.checkout_key }));
    await db.prepare("UPDATE workspaces SET checkout_session = ? WHERE id = ? AND checkout_key = ?")
      .run(checkout.id, workspaceId, workspace.checkout_key);
    if (checkout.status !== "open" || !checkout.url) throw new HttpError(409, "This checkout is no longer open.");
    return checkout.url;
  }

  router.get("/billing/checkout/prices", requireSession, requireOwner, configured, async (req, res) => {
    requireWorkspace(req.actor, req.query.workspace);
    await consume(db, "checkout-prices:" + req.actor.workspace, 20, 60_000);
    res.json({ prices: await readPriceCatalog() });
  });

  router.post("/billing/checkout", protectMutation, requireSession, requireOwner, configured, async (req, res) => {
    const selection = parse(checkoutSchema, req.body);
    requireWorkspace(req.actor, selection.workspace);
    res.json({ url: await startCheckout(req.actor, selection) });
  });

  const readCheckoutReservation = db.prepare(`
    SELECT id, plan, stripe_customer, stripe_subscription, checkout_key, checkout_until, checkout_session, checkout_price
    FROM workspaces WHERE id = ?
  `);

  function pendingCheckoutReference(workspace) {
    if (!workspace?.stripe_customer || workspace.stripe_subscription || !workspace.checkout_session ||
        !workspace.checkout_key || workspace.checkout_until <= Date.now()) return null;
    return codeDigest(cursorSecret, `pending-checkout:${workspace.id}`, `${workspace.checkout_key}:${workspace.checkout_session}`);
  }

  function pendingSelection(value) {
    if (typeof value !== "string") return undefined;
    let stored = value;
    if (value.startsWith("[") || value.startsWith("{")) {
      try { stored = JSON.parse(value); } catch { return undefined; }
    }
    const quoted = typeof stored === "object" && !Array.isArray(stored);
    const lines = quoted ? stored?.items : Array.isArray(stored) ? stored : [stored];
    if (!Array.isArray(lines) || !lines.length || lines.length > capacityEntries.length + 2) return undefined;
    const items = lines.map(item => typeof item === "string" ? { price: item, quantity: 1 } : item);
    const base = pricePlans.get(items[0]?.price);
    if (!base || items[0].quantity !== 1 || (items.length > 1 && !whiteLabelEligible(base.plan))) return undefined;
    const { plan, interval } = base;
    let whiteLabel = false;
    const capacityPacks = {};
    for (const item of items.slice(1)) {
      const { price, quantity } = item ?? {};
      if (typeof price !== "string") return undefined;
      if (price === addonPrices[interval] && quantity === 1 && !whiteLabel) {
        whiteLabel = true;
        continue;
      }
      const sku = capacityPriceSkus.get(price);
      if (!sku || capacityPrices[sku][interval] !== price || Object.hasOwn(capacityPacks, sku) || !validCapacityQuantity(sku, quantity)) {
        return undefined;
      }
      capacityPacks[sku] = quantity;
    }
    const quote = quoted ? checkoutQuoteSchema.safeParse({ currency: stored.currency, subtotal: stored.subtotal }).data : undefined;
    return { plan, interval, whiteLabel, capacityPacks, ...(quote && { quote }) };
  }

  function verifiedCheckout(workspace, session) {
    const customer = session?.customer?.id ?? session?.customer;
    if (session?.id !== workspace.checkout_session || customer !== workspace.stripe_customer || session.mode !== "subscription" ||
        session.metadata?.workspaceId !== workspace.id || session.metadata?.checkoutKey !== workspace.checkout_key) {
      throw new HttpError(502, "The billing provider could not verify this checkout. The checkout is unchanged.");
    }
    return session;
  }

  function checkoutAlreadyCompleted() {
    return new HttpError(409, "This checkout has completed or payment is processing. Refresh your plan to check its status.");
  }

  function checkoutChanged() {
    return new HttpError(409, "The pending checkout changed. Refresh billing and review it again.");
  }

  router.post("/billing/checkout/return", protectMutation, requireSession, requireOwner, configured, async (req, res) => {
    const { workspace: workspaceId, sessionId } = parse(checkoutReturnSchema, req.body);
    requireWorkspace(req.actor, workspaceId);
    const workspace = await readCheckoutReservation.get(workspaceId);
    if (workspace?.stripe_subscription && workspace.plan !== "free") return res.json({ status: "current" });
    if (!workspace?.stripe_customer || !workspace.checkout_key || workspace.checkout_session !== sessionId) {
      return res.json({ status: "unavailable" });
    }
    await consume(db, "checkout-return:" + workspaceId, 12, 60_000);
    const session = verifiedCheckout(workspace, await provider(() => stripe.checkout.sessions.retrieve(sessionId)));
    if (session.status === "expired") return res.json({ status: "expired" });
    const subscriptionId = stripeId(session.subscription);
    if (session.status !== "complete" || !["paid", "no_payment_required"].includes(session.payment_status) || !subscriptionId) {
      return res.json({ status: "pending" });
    }
    const recovery = { type: "checkout.return", data: { object: session } };
    await provider(() => applyEvent(recovery, subscriptionId, workspace));
    const confirmed = await readCheckoutReservation.get(workspaceId);
    return res.json({ status: confirmed?.stripe_subscription === subscriptionId && confirmed.plan !== "free" ? "current" : "pending" });
  });

  router.get("/billing/checkout/pending", requireSession, requireOwner, configured, async (req, res) => {
    requireWorkspace(req.actor, req.query.workspace);
    const workspace = await readCheckoutReservation.get(req.actor.workspace);
    const reference = pendingCheckoutReference(workspace);
    const selection = reference && pendingSelection(workspace.checkout_price);
    res.json({ reference, ...(selection && { selection }) });
  });

  router.post("/billing/checkout/pending", protectMutation, requireSession, requireOwner, configured, async (req, res) => {
    const { action, reference, workspace: expectedWorkspace } = parse(pendingCheckoutSchema, req.body);
    requireWorkspace(req.actor, expectedWorkspace);
    await consume(db, "checkout-recovery:" + req.actor.workspace, 10, 60_000);
    const workspace = await readCheckoutReservation.get(req.actor.workspace);
    if (workspace?.stripe_subscription) throw checkoutAlreadyCompleted();
    const activeReference = pendingCheckoutReference(workspace);
    if (!activeReference || !safeEqual(reference, activeReference)) throw checkoutChanged();

    const sessions = stripe.checkout.sessions;
    const retrieve = async () => verifiedCheckout(workspace, await provider(() => sessions.retrieve(workspace.checkout_session)));
    let session = await retrieve();
    if (session.status === "complete" || session.subscription || session.payment_status !== "unpaid") throw checkoutAlreadyCompleted();
    if (session.status === "open") {
      if (action === "resume" && session.url) return res.json({ url: session.url });
      if (action === "discard") {
        try {
          session = verifiedCheckout(workspace, await provider(() => sessions.expire(session.id)));
        } catch (error) {
          // Payment or expiration can win the race while Stripe handles the request.
          session = await retrieve();
          if (session.status === "open") throw error;
        }
      }
    }
    if (session.status === "complete" || session.subscription || session.payment_status !== "unpaid") throw checkoutAlreadyCompleted();
    if (session.status !== "expired") throw new HttpError(502, "The billing provider could not resolve this checkout. Try again shortly.");

    const cleared = await db.prepare(`UPDATE workspaces SET ${clearCheckout}
      WHERE id = ? AND checkout_key = ? AND checkout_session = ? AND stripe_subscription IS NULL`)
      .run(workspace.id, workspace.checkout_key, workspace.checkout_session);
    if (!cleared.changes) {
      const current = await readCheckoutReservation.get(workspace.id);
      if (current?.stripe_subscription) throw checkoutAlreadyCompleted();
      if (current?.checkout_key) throw checkoutChanged();
    }
    return res.json({ expired: true });
  });

  router.get("/billing/addon-prices", requireSession, requireOwner, configured, async (req, res) => {
    const { interval } = parse(addonPricesSchema, req.query);
    await consume(db, "addon-prices:" + req.actor.workspace, 15, 60_000);
    const prices = [["whiteLabel", addonPrices[interval]], ...capacityEntries.map(([sku]) => [sku, capacityPrices[sku]?.[interval]])];
    const quotes = await provider(() => Promise.all(prices.filter(([, priceId]) => priceId).map(async ([sku, priceId]) => {
      const price = await stripe.prices.retrieve(priceId);
      const amount = price.active && price.currency === "usd" && price.recurring?.interval === interval &&
        price.recurring.interval_count === 1 && Number.isSafeInteger(price.unit_amount) ? price.unit_amount : null;
      return [sku, amount];
    })));
    res.json({ quotes: Object.fromEntries(quotes.filter(([, amount]) => amount !== null)) });
  });

  registerAddonChanges({ router, auth, store, config, stripe, configured, provider, pricePlans, signSecret: cursorSecret, safeInvoiceUrl });
  registerBillingDetails({ router, auth, store, stripe, configured, provider, safeInvoiceUrl, requireWorkspace });

  router.get("/billing/subscription", requireSession, requireOwner, configured, async (req, res) => {
    const { workspace } = req.actor;
    requireWorkspace(req.actor, req.query.workspace);
    const account = await db.prepare("SELECT stripe_customer, stripe_subscription FROM workspaces WHERE id = ?").get(workspace);
    if (!account?.stripe_customer || !account.stripe_subscription) return res.json({ subscription: null });
    await consume(db, "billing-subscription:" + workspace, 40, 60_000);
    const subscription = await provider(() => stripe.subscriptions.retrieve(account.stripe_subscription));
    const customer = subscription?.customer?.id ?? subscription?.customer;
    if (subscription?.id !== account.stripe_subscription || customer !== account.stripe_customer ||
        subscription.metadata?.workspaceId !== workspace || !subscriptionStatuses.has(subscription.status)) {
      throw new HttpError(502, "Stripe returned an unexpected subscription. Try again shortly.");
    }
    const availableItems = subscription.items?.data ?? [];
    const products = new Set(availableItems.map(({ price }) => price?.product?.id ?? price?.product)
      .filter(id => typeof id === "string" && id.length > 0));
    const items = subscription.items?.has_more ? [] : availableItems;
    const base = items.filter(item => pricePlans.has(item.price?.id));
    const plan = base.length === 1 ? pricePlans.get(base[0].price.id) : null;
    const periodEnd = base.length === 1 && items.every(item => item.current_period_end === base[0].current_period_end)
      ? billingTimestamp(base[0].current_period_end) : null;
    const cancelAt = billingTimestamp(subscription.cancel_at);
    const cancellationScheduled = !ended.has(subscription.status) && (cancelAt !== null || subscription.cancel_at_period_end === true);
    return res.json({
      subscription: {
        status: subscription.status,
        plan: plan?.plan ?? null,
        interval: plan?.interval ?? null,
        currentPeriodEnd: eligible.has(subscription.status) ? periodEnd : null,
        portalPlanChangesRestricted: !ended.has(subscription.status) && products.size > 1,
        cancellationScheduled,
        cancelAt: cancellationScheduled ? cancelAt ?? periodEnd : null,
      },
    });
  });

  router.post("/billing/portal", protectMutation, requireSession, requireOwner, configured, async (req, res) => {
    const { workspace } = parse(optionalWorkspace, req.body ?? {});
    requireWorkspace(req.actor, workspace);
    const row = await db.prepare("SELECT stripe_customer FROM workspaces WHERE id = ?").get(req.actor.workspace);
    const customer = row?.stripe_customer;
    if (!customer) throw new HttpError(404, "This workspace does not have a billing account yet.");
    const portal = await provider(() => stripe.billingPortal.sessions.create({
      customer, return_url: billingReturn(req.actor.workspace, { portal: "return" }),
      ...(config.STRIPE_PORTAL_CONFIGURATION_ID ? { configuration: config.STRIPE_PORTAL_CONFIGURATION_ID } : {}),
    }));
    res.json({ url: portal.url });
  });

  router.get("/billing/invoices", requireSession, requireOwner, configured, async (req, res) => {
    requireWorkspace(req.actor, req.query.workspace);
    const { cursor } = parse(invoiceCursorSchema, req.query);
    const { workspace } = req.actor;
    const row = await db.prepare("SELECT stripe_customer FROM workspaces WHERE id = ?").get(workspace);
    const customer = row?.stripe_customer;
    if (!customer) return res.json({ invoices: [], nextCursor: null });
    const sign = invoiceId => codeDigest(cursorSecret, `invoices:${workspace}:${customer}`, invoiceId);
    const [after, signature] = cursor?.split(".") ?? [];
    if (after && !safeEqual(signature, sign(after))) throw new HttpError(400, "The invoice page has expired. Return to the first page.");
    await consume(db, "invoices:" + workspace, 40, 60_000);
    const page = await provider(() => stripe.invoices.list({ customer, limit: 10, ...(after ? { starting_after: after } : {}) }));
    const ownInvoices = page.data.filter(invoice => invoiceIdPattern.test(invoice.id) &&
      (invoice.customer?.id ?? invoice.customer) === customer);
    const invoices = ownInvoices.filter(invoice => invoiceStatuses.has(invoice.status)).map(invoice => ({
      id: invoice.id,
      number: invoice.number ?? null,
      created: invoice.created * 1000,
      status: invoice.status,
      total: invoice.total,
      currency: invoice.currency,
      hostedUrl: safeInvoiceUrl(invoice.hosted_invoice_url),
      pdfUrl: safeInvoiceUrl(invoice.invoice_pdf),
    }));
    const last = ownInvoices.at(-1)?.id;
    const nextCursor = page.has_more && last && last !== after ? last + "." + sign(last) : null;
    return res.json({ invoices, nextCursor });
  });

  router.get("/billing/dpa", requireSession, async (_req, res, next) => {
    if (!config.DPA_PDF_PATH) throw new HttpError(404, "A processing agreement PDF is unavailable. Contact support to request an agreement.");
    const agreement = await findAgreement();
    if (!agreement) throw new HttpError(404, "The processing agreement PDF is temporarily unavailable.");
    if (agreement.date) {
      return res.attachment(`forms4web-data-processing-agreement-${agreement.date}.pdf`).type("application/pdf").send(agreement.bytes);
    }
    res.download(agreement.path, "forms4web-data-processing-agreement.pdf", error => {
      if (error) next(new HttpError(404, "The processing agreement PDF is temporarily unavailable."));
    });
  });

  async function replaceCapacity(workspace, selection, subscription) {
    await db.prepare("DELETE FROM workspace_capacity_addons WHERE workspace = ?").run(workspace);
    if (!selection || subscription.status !== "active" || !whiteLabelEligible(selection.plan)) return;
    const insert = db.prepare("INSERT INTO workspace_capacity_addons (workspace, sku, price, quantity) VALUES (?, ?, ?, ?)");
    for (const [sku] of capacityEntries) {
      const price = capacityPrices[sku]?.[selection.interval];
      const item = price && subscription.items.data.find(line => line.price.id === price);
      if (item) await insert.run(workspace, sku, price, item.quantity);
    }
  }

  const eventAlreadyApplied = db.prepare("SELECT 1 FROM billing_events WHERE id = ?");

  function reconciliationBusy() {
    const error = new HttpError(503, "The subscription is updating. Try again shortly.");
    error.retryAfter = 10;
    return error;
  }

  async function applyEvent(event, subscriptionId, recoveredCheckout) {
    if (!recoveredCheckout && await eventAlreadyApplied.get(event.id)) return;
    if (!subscriptionId) {
      // A terminal deletion can commit immediately. Its tombstone blocks stale active snapshots.
      return applySnapshot(event, event.type === "customer.subscription.deleted" ? event.data.object : undefined);
    }
    const token = id();
    const now = Date.now();
    const lease = await db.prepare(`
      INSERT INTO billing_reconciliation_leases (subscription_id, token, held_until) VALUES (?, ?, ?)
      ON CONFLICT (subscription_id) DO UPDATE SET token = excluded.token, held_until = excluded.held_until
      WHERE billing_reconciliation_leases.held_until <= ?
    `).run(subscriptionId, token, now + reconciliationWindow, now);
    if (!lease.changes) {
      if (!recoveredCheckout && await eventAlreadyApplied.get(event.id)) return;
      throw reconciliationBusy();
    }
    try {
      if (!recoveredCheckout && await eventAlreadyApplied.get(event.id)) return;
      const subscription = await stripe.subscriptions.retrieve(subscriptionId, { expand: ["latest_invoice"] });
      if (subscription?.id !== subscriptionId) throw new HttpError(502, "The billing provider returned an unexpected subscription.");
      await applySnapshot(event, subscription, token, recoveredCheckout);
    } finally {
      await db.prepare("DELETE FROM billing_reconciliation_leases WHERE subscription_id = ? AND token = ?")
        .run(subscriptionId, token).catch(() => {});
    }
  }

  async function applySnapshot(event, subscription, token, recoveredCheckout) {
    const item = event.data.object;

    await transaction(async () => {
      if (token) {
        const fenced = await db.prepare(`
          UPDATE billing_reconciliation_leases SET held_until = held_until
          WHERE subscription_id = ? AND token = ? AND held_until > ?
        `).run(subscription.id, token, Date.now());
        if (!fenced.changes) throw reconciliationBusy();
      }
      if (recoveredCheckout) {
        // Another replica can clear or replace the reservation during the Stripe lookup.
        const current = await readCheckoutReservation.get(recoveredCheckout.id);
        if (!current || current.checkout_key !== recoveredCheckout.checkout_key ||
            current.checkout_session !== recoveredCheckout.checkout_session ||
            stripeId(subscription.customer) !== current.stripe_customer || subscription.metadata?.workspaceId !== current.id ||
            !eligible.has(subscription.status)) return;
      } else {
        const accepted = await db.prepare("INSERT INTO billing_events (id, received_at) VALUES (?, ?) ON CONFLICT DO NOTHING")
          .run(event.id, Date.now());
        if (!accepted.changes) return;
      }
      if (event.type === "checkout.session.expired" && item.metadata?.workspaceId && item.metadata?.checkoutKey) {
        await db.prepare("UPDATE workspaces SET " + clearCheckout + " WHERE id = ? AND checkout_key = ?")
          .run(item.metadata.workspaceId, item.metadata.checkoutKey);
      }
      if (!subscription) return;
      const customer = subscription.customer?.id ?? subscription.customer;
      const workspace = customer && await db.prepare("SELECT * FROM workspaces WHERE stripe_customer = ?").get(customer);
      if (!workspace || subscription.metadata?.workspaceId !== workspace.id) return;
      if (ended.has(subscription.status)) {
        await db.prepare("INSERT INTO ended_billing_subscriptions (id, ended_at) VALUES (?, ?) ON CONFLICT DO NOTHING")
          .run(subscription.id, Date.now());
      } else if (await db.prepare("SELECT 1 FROM ended_billing_subscriptions WHERE id = ?").get(subscription.id)) {
        return;
      }
      if (workspace.stripe_subscription && workspace.stripe_subscription !== subscription.id) return;
      const items = subscription.items.data;
      const base = items.filter(line => pricePlans.has(line.price.id));
      const oneOfEach = !subscription.items.has_more && base.length === 1 &&
        new Set(items.map(line => line.price.id)).size === items.length && items.every(line => {
          const sku = capacityPriceSkus.get(line.price.id);
          return sku ? validCapacityQuantity(sku, line.quantity)
            : (line.quantity ?? 1) === 1 && (pricePlans.has(line.price.id) || addonSet.has(line.price.id));
        });
      const selection = oneOfEach ? pricePlans.get(base[0].price.id) : undefined;
      const agencyUpgrade = eligible.has(subscription.status) && workspace.stripe_subscription === subscription.id &&
        workspace.plan !== "business" && selection?.plan === "business" && items.length > 1;
      const paidEvent = event.type === invoicePaidEvent;
      if (paidEvent && !agencyUpgrade) return;
      if (agencyUpgrade) {
        const invoice = subscription.latest_invoice;
        // Stripe can apply a pending change during resumption even if its invoice remains unpaid.
        if (subscription.status !== "active" || subscription.pending_update || invoice?.status !== "paid" || !invoiceIdPattern.test(invoice.id ?? "") ||
            stripeId(invoice.customer) !== customer || invoiceSubscriptionId(invoice) !== subscription.id ||
            (paidEvent && (item.id !== invoice.id || stripeId(item.customer) !== customer))) return;
      }
      if (eligible.has(subscription.status) && selection) {
        await db.prepare("UPDATE workspaces SET plan = ?, stripe_subscription = ?, " + clearCheckout + " WHERE id = ?")
          .run(selection.plan, subscription.id, workspace.id);
        const addon = addonPrices[selection.interval];
        if (subscription.status === "active" && whiteLabelEligible(selection.plan) && addon && items.some(line => line.price.id === addon)) {
          await db.prepare(`INSERT INTO workspace_white_label (workspace, price) VALUES (?, ?)
            ON CONFLICT (workspace) DO UPDATE SET price = excluded.price`).run(workspace.id, addon);
        } else {
          await db.prepare("DELETE FROM workspace_white_label WHERE workspace = ?").run(workspace.id);
        }
        await replaceCapacity(workspace.id, selection, subscription);
      } else if (ended.has(subscription.status)) {
        if (workspace.stripe_subscription === subscription.id) {
          await db.prepare("UPDATE workspaces SET plan = 'free', stripe_subscription = NULL WHERE id = ?").run(workspace.id);
          await db.prepare("DELETE FROM workspace_white_label WHERE workspace = ?").run(workspace.id);
          await replaceCapacity(workspace.id);
        }
      } else if (workspace.stripe_subscription === subscription.id) {
        await db.prepare("UPDATE workspaces SET plan = 'free' WHERE id = ?").run(workspace.id);
        await db.prepare("DELETE FROM workspace_white_label WHERE workspace = ?").run(workspace.id);
        await replaceCapacity(workspace.id);
      }
    });
  }

  async function webhook(req, res) {
    if (!stripe) throw new HttpError(503, "Billing is not configured for this deployment.");
    let event;
    try {
      event = stripe.webhooks.constructEvent(req.body, req.get("stripe-signature"), config.STRIPE_WEBHOOK_SECRET);
    } catch {
      throw new HttpError(400, "The webhook signature is invalid.");
    }
    const item = event.data.object;
    const liveKey = /^(sk|rk)_live_/.test(config.STRIPE_SECRET_KEY);
    const paidEvent = event.type === invoicePaidEvent;
    const relevant = reconcileEvents.has(event.type) || checkoutEvents.has(event.type) || event.type === "customer.subscription.deleted" || paidEvent;
    if (!relevant || (typeof event.livemode === "boolean" && event.livemode !== liveKey)) return res.json({ received: true });
    const customer = stripeId(item.customer);
    const billedSubscription = paidEvent ? invoiceSubscriptionId(item) : undefined;
    if (paidEvent) {
      if (!customer || item.status !== "paid" || !invoiceIdPattern.test(item.id ?? "") || !billedSubscription ||
          !await db.prepare("SELECT 1 FROM workspaces WHERE stripe_customer = ? AND stripe_subscription = ?").get(customer, billedSubscription)) {
        return res.json({ received: true });
      }
    } else if (customer && !await db.prepare("SELECT 1 FROM workspaces WHERE stripe_customer = ?").get(customer)) {
      return res.json({ received: true });
    }
    const subscriptionId = event.type === "checkout.session.completed" ? (item.subscription?.id ?? item.subscription)
      : reconcileEvents.has(event.type) ? item.id : billedSubscription;
    if (subscriptionId) {
      // Each reconciliation retrieves a fresh snapshot after the previous one has committed.
      const pending = reconciling.get(subscriptionId);
      const next = (pending ? pending.catch(() => {}) : Promise.resolve()).then(() => applyEvent(event, subscriptionId));
      reconciling.set(subscriptionId, next);
      try { await next; } finally {
        if (reconciling.get(subscriptionId) === next) reconciling.delete(subscriptionId);
      }
    } else {
      await applyEvent(event);
    }
    res.json({ received: true });
  }

  async function startApprovedStarterCheckout(workspace) {
    if (!stripe || !config.prices.starter.year) throw new HttpError(503, "The Starter price is not configured.");
    const owner = await db.prepare(`
      SELECT users.email FROM memberships JOIN users ON users.id = memberships.user_id
      WHERE memberships.workspace = ? AND memberships.role = 'owner'
        AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = users.id)
    `).get(workspace);
    if (!owner) throw new HttpError(404, "Workspace owner not found.");
    return startCheckout({ workspace, email: owner.email }, { plan: "starter", interval: "year" });
  }

  return { router, webhook, startApprovedStarterCheckout };
}
