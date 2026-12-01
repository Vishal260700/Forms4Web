import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import Stripe from "stripe";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";

const config = loadConfig({
  NODE_ENV: "test",
  DATA_PATH: ":memory:",
  AUTH_SECRET: "test-forms4web-addon-review-signing",
  STRIPE_SECRET_KEY: "sk_test_not_used",
  STRIPE_WEBHOOK_SECRET: "whsec_test_addon_changes",
  STRIPE_PRO_MONTH_PRICE_ID: "price_pro_month",
  STRIPE_PRO_YEAR_PRICE_ID: "price_pro_year",
  STRIPE_BUSINESS_MONTH_PRICE_ID: "price_business_month",
  STRIPE_BUSINESS_YEAR_PRICE_ID: "price_business_year",
  STRIPE_WHITE_LABEL_MONTH_PRICE_ID: "price_label_month",
  STRIPE_WHITE_LABEL_YEAR_PRICE_ID: "price_label_year",
  STRIPE_TEAM_SEAT_MONTH_PRICE_ID: "price_seat_month",
  STRIPE_TEAM_SEAT_YEAR_PRICE_ID: "price_seat_year",
});

function price(id, unitAmount = 400, currency = "usd") {
  return {
    id, currency, unit_amount: unitAmount, active: true, billing_scheme: "per_unit",
    recurring: { interval: id.endsWith("_year") ? "year" : "month", interval_count: 1, usage_type: "licensed" },
  };
}

function recurringInvoice(input, subscription) {
  const [replacement] = input.subscription_details.items;
  const data = subscription.items.data.map(item => ({
    parent: { type: "subscription_item_details" },
    pricing: { price_details: { price: item.id === replacement.id ? replacement.price : item.price.id } },
    quantity: item.quantity,
  }));
  return { customer: subscription.customer, currency: subscription.currency, total: 3750, lines: { has_more: false, data } };
}

async function billingTest(t) {
  const subscriptions = new Map();
  const updates = [];
  const previews = [];
  const simulated = {};
  const stripe = {
    prices: { retrieve: async id => simulated.price ? simulated.price(id) : price(id, id.startsWith("price_business_") ? 2900 : 400) },
    invoices: {
      createPreview: async input => {
        previews.push(input);
        const subscription = subscriptions.get(input.subscription);
        const { customer, currency } = subscription ?? {};
        if (simulated.preview) return simulated.preview(input, customer);
        if (input.preview_mode === "recurring") return recurringInvoice(input, subscription);
        return {
          customer, currency, lines: { has_more: false, data: [
            { amount: 2500, parent: { subscription_item_details: { proration: false } } },
            { amount: 125, period: { start: input.subscription_details.proration_date },
              parent: { subscription_item_details: { proration: true } }, taxes: [{ amount: 15, tax_behavior: "exclusive" }] },
          ] },
        };
      },
    },
    subscriptions: {
      retrieve: async id => structuredClone(subscriptions.get(id)),
      update: async (id, params, options) => {
        updates.push({ id, params, options });
        return simulated.update(id, params, options);
      },
    },
    webhooks: Stripe.webhooks,
  };
  const app = createApp(config, { stripeClient: stripe });
  const server = app.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closing = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closing;
    await app.stop();
  });
  const root = "http://127.0.0.1:" + server.address().port + "/api";

  async function api(path, { cookie, json, origin = config.origin, headers, body } = {}) {
    const result = await fetch(root + path, {
      method: json || body ? "POST" : "GET",
      headers: { origin, ...(cookie ? { cookie } : {}), ...(json ? { "content-type": "application/json" } : {}), ...headers },
      body: json ? JSON.stringify(json) : body,
    });
    return { status: result.status, body: await result.json(), cookie: result.headers.get("set-cookie")?.split(";")[0] };
  }

  async function signIn(email) {
    const challenge = await api("/auth/request", { json: { email } });
    const signed = await api("/auth/verify", { json: { email, code: challenge.body.devCode } });
    assert.equal(signed.status, 200);
    return { workspace: signed.body.workspace.id, user: signed.body.user.id, cookie: signed.cookie };
  }

  function subscribe(owner, { currency = "usd", baseAmount = 1200 } = {}) {
    const customer = "cus_local_" + owner.workspace;
    const id = "sub_local_" + owner.workspace;
    const now = Math.floor(Date.now() / 1000);
    const subscription = {
      id, customer, metadata: { workspaceId: owner.workspace }, status: "active", currency,
      default_payment_method: { id: "pm_local", type: "card" },
      latest_invoice: { id: "in_paid", status: "paid", customer, currency },
      collection_method: "charge_automatically",
      items: { has_more: false, data: [
        { id: "si_base", price: price("price_pro_month", baseAmount, currency), quantity: 1, current_period_start: now - 3600, current_period_end: now + 3600 },
      ] },
    };
    app.store.db.prepare("UPDATE workspaces SET stripe_customer = ?, stripe_subscription = ?, plan = 'pro' WHERE id = ?")
      .run(customer, id, owner.workspace);
    subscriptions.set(id, subscription);
    return subscription;
  }

  async function event(type, subscription) {
    const body = JSON.stringify({ id: "evt_" + crypto.randomUUID(), type, data: { object: subscription } });
    const signature = Stripe.webhooks.generateTestHeaderString({ payload: body, secret: config.STRIPE_WEBHOOK_SECRET });
    return api("/billing/webhook", { body, headers: { "content-type": "application/json", "stripe-signature": signature } });
  }

  return { api, signIn, subscribe, event, simulated, updates, previews, db: app.store.db };
}

function review(server, cookie, quantities) {
  return server.api("/billing/addons/review", { cookie, json: { quantities } });
}

function apply(server, cookie, quote, origin) {
  return server.api("/billing/addons/apply", { cookie, json: { quote }, origin });
}

test("paid add-on review and pending Stripe invoice reconcile only after the update is applied", async t => {
  const server = await billingTest(t);
  const owner = await server.signIn("addon-owner@example.test");
  const subscription = server.subscribe(owner);
  const other = await server.signIn("addon-other@example.test");
  server.subscribe(other);
  const current = await server.api("/billing/addons", { cookie: owner.cookie });
  assert.equal(current.body.interval, "month");
  assert.equal(current.body.addons.whiteLabel.quantity, 0);
  assert.equal((await review(server, owner.cookie, { whiteLabel: 2 })).status, 400);

  const { status, body: estimate } = await review(server, owner.cookie, { whiteLabel: 1, seats: 2 });
  assert.equal(status, 200);
  assert.equal(estimate.adjustment, 140);
  assert.equal(estimate.changes.length, 2);
  assert.equal(server.updates.length, 0);
  assert.equal((await apply(server, other.cookie, estimate.quote)).status, 409);
  assert.equal((await apply(server, owner.cookie, estimate.quote, "https://other.example")).status, 403);
  server.simulated.update = async () => {
    subscription.pending_update = { expires_at: Date.now() / 1000 + 3600 };
    subscription.latest_invoice = {
      id: "in_pending", status: "open", customer: subscription.customer, hosted_invoice_url: "https://invoice.stripe.com/i/example",
    };
    return structuredClone(subscription);
  };
  const pending = await apply(server, owner.cookie, estimate.quote);
  assert.deepEqual(pending.body, { status: "pending", invoiceUrl: "https://invoice.stripe.com/i/example" });
  assert.deepEqual(server.updates[0].params.items, [{ price: "price_label_month", quantity: 1 }, { price: "price_seat_month", quantity: 2 }]);
  assert.equal(server.updates[0].params.payment_behavior, "pending_if_incomplete");
  assert.equal(server.updates[0].params.proration_behavior, "always_invoice");
  assert.equal(server.updates[0].params.proration_date, server.previews[0].subscription_details.proration_date);
  assert.equal((await server.event("customer.subscription.updated", subscription)).status, 200);
  const pendingAccount = await server.api("/me", { cookie: owner.cookie });
  assert.equal(pendingAccount.body.workspace.whiteLabel, false);
  assert.deepEqual(pendingAccount.body.workspace.capacityPacks, {});
  assert.equal((await review(server, owner.cookie, { seats: 1 })).status, 409);

  subscription.pending_update = null;
  subscription.latest_invoice.status = "paid";
  const periods = {
    current_period_start: subscription.items.data[0].current_period_start,
    current_period_end: subscription.items.data[0].current_period_end,
  };
  subscription.items.data.push(
    { ...periods, id: "si_label", price: price("price_label_month"), quantity: 1 },
    { ...periods, id: "si_seat", price: price("price_seat_month"), quantity: 2 },
  );
  assert.equal((await server.event("customer.subscription.pending_update_applied", subscription)).status, 200);
  const activated = await server.api("/me", { cookie: owner.cookie });
  assert.equal(activated.body.workspace.whiteLabel, true);
  assert.deepEqual(activated.body.workspace.capacityPacks, { seats: 2 });

  const removal = await review(server, owner.cookie, { whiteLabel: 0, seats: 1 });
  server.simulated.update = async () => {
    subscription.items.data = subscription.items.data.filter(item => item.id !== "si_label");
    subscription.items.data.find(item => item.id === "si_seat").quantity = 1;
    return structuredClone(subscription);
  };
  assert.equal((await apply(server, owner.cookie, removal.body.quote)).body.status, "applied");
  assert.deepEqual(server.updates[1].params.items, [{ id: "si_label", deleted: true }, { id: "si_seat", quantity: 1 }]);
  assert.equal((await server.event("customer.subscription.updated", subscription)).status, 200);
  const reduced = await server.api("/me", { cookie: owner.cookie });
  assert.equal(reduced.body.workspace.whiteLabel, false);
  assert.deepEqual(reduced.body.workspace.capacityPacks, { seats: 1 });
});

test("add-on confirmation rejects stale and incompatible requests and resumes an uncertain Stripe update", async t => {
  const server = await billingTest(t);
  const owner = await server.signIn("addon-fixture@example.test");
  const subscription = server.subscribe(owner);
  const member = await server.signIn("addon-member@example.test");
  server.db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'member')").run(owner.workspace, member.user);
  server.db.prepare("UPDATE sessions SET workspace = ? WHERE user_id = ?").run(owner.workspace, member.user);
  assert.equal((await server.api("/billing/addons", { cookie: member.cookie })).status, 403);
  assert.equal((await review(server, member.cookie, { seats: 3 })).status, 403);

  subscription.collection_method = "send_invoice";
  assert.equal((await server.api("/billing/addons", { cookie: owner.cookie })).body.state, "unavailable");
  subscription.collection_method = "charge_automatically";
  const stale = await review(server, owner.cookie, { seats: 1 });
  subscription.latest_invoice.id = "in_changed";
  assert.equal((await apply(server, owner.cookie, stale.body.quote)).status, 409);
  assert.equal(server.updates.length, 0);

  const reviewed = await review(server, owner.cookie, { seats: 1 });
  const competing = await review(server, owner.cookie, { seats: 2 });
  let entered;
  let finish;
  const updateEntered = new Promise(resolve => { entered = resolve; });
  const finishUpdate = new Promise(resolve => { finish = resolve; });
  server.simulated.update = async () => {
    entered();
    await finishUpdate;
    throw new Error("Simulated Stripe connection loss");
  };
  const first = apply(server, owner.cookie, reviewed.body.quote);
  await updateEntered;
  assert.equal((await apply(server, owner.cookie, competing.body.quote)).status, 409);
  assert.equal((await apply(server, owner.cookie, reviewed.body.quote)).status, 409);
  finish();
  assert.equal((await first).status, 502);

  server.simulated.update = async () => {
    subscription.pending_update = { expires_at: Date.now() / 1000 + 3600 };
    subscription.latest_invoice = {
      id: "in_bad_link", status: "open", customer: subscription.customer, hosted_invoice_url: "https://another.example",
    };
    return structuredClone(subscription);
  };
  const resumed = await apply(server, owner.cookie, reviewed.body.quote);
  assert.equal(resumed.body.status, "pending");
  assert.equal(resumed.body.invoiceUrl, null);
  assert.deepEqual(server.updates[0], server.updates[1]);
});

function reviewPlan(server, owner, interval = "month", options = {}) {
  return server.api("/billing/plan-changes/review", {
    cookie: owner.cookie, json: { plan: "business", interval, workspace: owner.workspace }, ...options,
  });
}

function addSeats(subscription, interval, unitAmount = 400) {
  const { current_period_start, current_period_end } = subscription.items.data[0];
  const seats = {
    id: "si_seats", price: price(`price_seat_${interval}`, unitAmount, subscription.currency), quantity: 2, current_period_start, current_period_end,
  };
  subscription.items.data.push(seats);
  return seats;
}

function confirmPlan(server, owner, quote, options = {}) {
  return server.api("/billing/plan-changes/apply", { cookie: owner.cookie, json: { quote, workspace: owner.workspace }, ...options });
}

function planChangeStatus(server, owner) {
  return server.api(`/billing/plan-changes?workspace=${owner.workspace}`, { cookie: owner.cookie });
}

function agencyItems(subscription) {
  return subscription.items.data.map(item => item.id === "si_base" ? { ...item, price: price("price_business_month", 2900) } : { ...item });
}

function upgradeInvoice(subscription, status, details = {}) {
  return { id: "in_upgrade", status, customer: subscription.customer, currency: subscription.currency, hosted_invoice_url: "https://invoice.stripe.com/i/upgrade",
    parent: { type: "subscription_details", subscription_details: { subscription: subscription.id } }, ...details };
}

test("fixed INR subscriptions quote and apply add-on and Agency changes in INR", async t => {
  const server = await billingTest(t);
  const owner = await server.signIn("inr-subscription@example.test");
  const subscription = server.subscribe(owner, { currency: "inr", baseAmount: 39900 });
  const seats = addSeats(subscription, "month", 25000);
  const targetPrice = price("price_business_month", 99900, "inr");
  server.simulated.price = id => id === targetPrice.id ? targetPrice : price(id, 25000, "inr");
  server.simulated.preview = input => input.preview_mode
    ? { ...recurringInvoice(input, subscription), total: targetPrice.unit_amount + seats.price.unit_amount * seats.quantity }
    : {
      customer: subscription.customer, currency: subscription.currency, lines: { data: [{
        amount: 5700, period: { start: input.subscription_details.proration_date },
        parent: { subscription_item_details: { proration: true } },
      }] },
    };

  const catalog = await server.api("/billing/addons", { cookie: owner.cookie });
  assert.equal(catalog.status, 200);
  assert.equal(catalog.body.currency, "inr");
  assert.deepEqual(catalog.body.addons.seats, { quantity: 2, amount: 25000, canIncrease: true });
  const addon = await review(server, owner.cookie, { seats: 3 });
  assert.equal(addon.status, 200);
  assert.equal(addon.body.currency, "inr");
  assert.equal(addon.body.adjustment, 5700);
  assert.deepEqual(addon.body.changes, [{ sku: "seats", before: 2, after: 3, amount: 25000 }]);
  server.simulated.update = async () => {
    const updated = structuredClone(subscription);
    const changed = updated.items.data.find(item => item.id === seats.id);
    changed.quantity = 3;
    changed.price.currency = "usd";
    return updated;
  };
  assert.deepEqual((await apply(server, owner.cookie, addon.body.quote)).body, { status: "processing" });
  server.simulated.update = async () => {
    seats.quantity = 3;
    return structuredClone(subscription);
  };
  assert.deepEqual((await apply(server, owner.cookie, addon.body.quote)).body, { status: "applied" });
  assert.deepEqual(server.updates[0].params.items, [{ id: seats.id, quantity: 3 }]);
  assert.deepEqual(server.updates[0], server.updates[1]);

  const agency = await reviewPlan(server, owner);
  assert.equal(agency.status, 200);
  assert.equal(agency.body.currency, "inr");
  assert.equal(agency.body.recurringTotal, 174900);
  assert.deepEqual(agency.body.from, { plan: "pro", unitAmount: 39900 });
  assert.deepEqual(agency.body.to, { plan: "business", unitAmount: 99900 });
  assert.deepEqual(agency.body.addOns, [{ sku: "seats", quantity: 3, unitAmount: 25000 }]);
  server.simulated.update = async () => {
    subscription.items.data[0].price = targetPrice;
    subscription.latest_invoice = upgradeInvoice(subscription, "paid");
    return structuredClone(subscription);
  };
  assert.deepEqual((await confirmPlan(server, owner, agency.body.quote)).body, { status: "applied" });
  assert.deepEqual(server.updates[2].params.items, [{ id: "si_base", price: targetPrice.id, quantity: 1 }]);
});

test("mixed-currency catalog prices, invoice previews, and stale confirmations are rejected", async t => {
  const server = await billingTest(t);
  const owner = await server.signIn("mixed-currency@example.test");
  const subscription = server.subscribe(owner, { currency: "inr", baseAmount: 39900 });
  const seats = addSeats(subscription, "month", 25000);
  const addon = await review(server, owner.cookie, { seats: 3 });
  assert.equal(addon.status, 409);
  assert.equal((await review(server, owner.cookie, { seats: 1 })).status, 409);
  assert.equal((await reviewPlan(server, owner)).status, 409);
  const catalog = await server.api("/billing/addons", { cookie: owner.cookie });
  assert.deepEqual(catalog.body.addons.seats, { quantity: 2, amount: null, canIncrease: false });

  server.simulated.price = id => price(id, 25000, "inr");
  const previewCount = server.previews.length;
  seats.price.currency = "usd";
  assert.equal((await server.api("/billing/addons", { cookie: owner.cookie })).body.state, "unavailable");
  assert.equal((await reviewPlan(server, owner)).status, 409);
  assert.equal(server.previews.length, previewCount);
  seats.price.currency = "inr";
  server.simulated.preview = () => ({ customer: subscription.customer, currency: "usd", lines: { data: [] } });
  assert.equal((await review(server, owner.cookie, { seats: 3 })).status, 409);
  assert.equal((await reviewPlan(server, owner)).status, 409);
  server.simulated.preview = undefined;

  const addonReview = await review(server, owner.cookie, { seats: 3 });
  const agencyReview = await reviewPlan(server, owner);
  assert.equal(addonReview.status, 200);
  assert.equal(agencyReview.status, 200);
  subscription.currency = "usd";
  subscription.latest_invoice.currency = "usd";
  subscription.items.data.forEach(item => { item.price.currency = "usd"; });
  server.simulated.price = undefined;
  assert.equal((await apply(server, owner.cookie, addonReview.body.quote)).status, 409);
  assert.equal((await confirmPlan(server, owner, agencyReview.body.quote)).status, 409);
  assert.equal(server.updates.length, 0);
});

test("the Agency estimate replaces only the existing base item across monthly and yearly subscriptions", async t => {
  const server = await billingTest(t);
  const owner = await server.signIn("plan-review@example.test");
  const subscription = server.subscribe(owner);
  const seats = addSeats(subscription, "month");
  const before = Date.now();
  const { status, body } = await reviewPlan(server, owner);
  assert.equal(status, 200);
  assert.equal(body.currency, "usd");
  assert.equal(body.interval, "month");
  assert.equal(body.adjustment, 140);
  assert.equal(body.recurringTotal, 3750);
  assert.deepEqual(body.from, { plan: "pro", unitAmount: 1200 });
  assert.deepEqual(body.to, { plan: "business", unitAmount: 2900 });
  assert.deepEqual(body.addOns, [{ sku: "seats", quantity: 2, unitAmount: 400 }]);
  assert.equal(body.nextBillingDate, subscription.items.data[0].current_period_end * 1000);
  assert.ok(body.expiresAt > before && body.expiresAt <= Date.now() + 300_000);
  const when = server.previews[0].subscription_details.proration_date;
  assert.ok(when >= Math.floor(before / 1000));
  const items = [{ id: "si_base", price: "price_business_month", quantity: 1 }];
  assert.deepEqual(server.previews, [
    { subscription: subscription.id, subscription_details: { items, proration_behavior: "always_invoice", proration_date: when } },
    { subscription: subscription.id, preview_mode: "recurring", subscription_details: { items, proration_behavior: "none" } },
  ]);
  assert.equal((await apply(server, owner.cookie, body.quote)).status, 409);
  assert.equal(server.updates.length, 0);
  assert.equal((await server.api("/me", { cookie: owner.cookie })).body.workspace.plan, "pro");

  subscription.items.data[0].price = price("price_pro_year", 12000);
  seats.price = price("price_seat_year", 4000);
  const annual = await reviewPlan(server, owner, "year");
  assert.equal(annual.status, 200);
  assert.equal(annual.body.interval, "year");
  assert.deepEqual(annual.body.addOns, [{ sku: "seats", quantity: 2, unitAmount: 4000 }]);
  assert.deepEqual(server.previews.at(-1).subscription_details.items, [{ id: "si_base", price: "price_business_year", quantity: 1 }]);
  assert.equal(server.updates.length, 0);
});

test("plan estimates reject cross-workspace, unsupported, incomplete, and stale quotes", async t => {
  const server = await billingTest(t);
  const owner = await server.signIn("plan-review-protected@example.test");
  const subscription = server.subscribe(owner);
  const seats = addSeats(subscription, "month");
  const member = await server.signIn("plan-review-member@example.test");
  server.db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'member')").run(owner.workspace, member.user);
  server.db.prepare("UPDATE sessions SET workspace = ? WHERE user_id = ?").run(owner.workspace, member.user);
  assert.equal((await reviewPlan(server, owner, "month", { cookie: undefined })).status, 401);
  assert.equal((await reviewPlan(server, owner, "month", { origin: "https://untrusted.example" })).status, 403);
  assert.equal((await reviewPlan(server, { ...owner, cookie: member.cookie })).status, 403);
  assert.equal((await reviewPlan(server, { ...owner, workspace: member.workspace })).status, 409);
  assert.equal((await reviewPlan(server, owner, "year")).status, 409);
  subscription.pending_update = { expires_at: Date.now() / 1000 + 3600 };
  assert.equal((await reviewPlan(server, owner)).status, 409);
  subscription.pending_update = null;
  server.simulated.price = id => ({ ...price(id), active: false });
  assert.equal((await reviewPlan(server, owner)).status, 409);
  assert.equal(server.previews.length, 0);
  server.simulated.price = undefined;

  server.simulated.preview = (input, customer) => ({
    customer: input.preview_mode ? "cus_different" : customer, currency: "usd", total: 3750, lines: { data: [] },
  });
  assert.equal((await reviewPlan(server, owner)).status, 409);

  server.simulated.preview = (input, customer) => {
    if (input.preview_mode) {
      const invoice = recurringInvoice(input, subscription);
      invoice.lines.data.pop();
      return invoice;
    }
    return { customer, currency: "usd", total: 3750, lines: { data: [] } };
  };
  assert.equal((await reviewPlan(server, owner)).status, 502);

  server.simulated.preview = (input, customer) => {
    if (input.preview_mode) {
      const invoice = recurringInvoice(input, subscription);
      seats.quantity++;
      return invoice;
    }
    return { customer, currency: "usd", total: 3750, lines: { data: [] } };
  };
  const changed = await reviewPlan(server, owner);
  assert.equal(changed.status, 409);
  assert.match(changed.body.error, /subscription changed/i);
  assert.equal(server.updates.length, 0);
});

test("Agency confirmation preserves add-ons and resumes only the matching pending invoice", async t => {
  const server = await billingTest(t);
  const owner = await server.signIn("plan-confirm@example.test");
  const subscription = server.subscribe(owner);
  addSeats(subscription, "month");
  assert.deepEqual((await planChangeStatus(server, owner)).body, { state: "ready", interval: "month" });
  const { body: estimate } = await reviewPlan(server, owner);
  const target = agencyItems(subscription);
  const currentInvoice = subscription.latest_invoice;
  server.simulated.update = async () => {
    subscription.pending_update = { expires_at: Math.floor(Date.now() / 1000) + 3600, subscription_items: target };
    subscription.latest_invoice = upgradeInvoice(subscription, "open");
    return structuredClone(subscription);
  };

  // The quote predates a pending Stripe change that this confirmation did not start.
  await server.simulated.update();
  assert.equal((await confirmPlan(server, owner, estimate.quote)).status, 409);
  assert.equal(server.updates.length, 0);
  subscription.pending_update = null;
  subscription.latest_invoice = currentInvoice;

  const { status, body } = await confirmPlan(server, owner, estimate.quote);
  assert.equal(status, 200);
  assert.deepEqual(body, { status: "pending", invoiceUrl: "https://invoice.stripe.com/i/upgrade" });
  assert.deepEqual(server.updates[0].params.items, [{ id: "si_base", price: "price_business_month", quantity: 1 }]);
  assert.equal(server.updates[0].params.payment_behavior, "pending_if_incomplete");
  assert.equal(server.updates[0].params.proration_behavior, "always_invoice");
  assert.equal(server.updates[0].params.proration_date, server.previews[0].subscription_details.proration_date);
  assert.match(server.updates[0].options.idempotencyKey, /^forms4web-plan:/);
  assert.equal(server.previews.length, 4);
  assert.deepEqual((await confirmPlan(server, owner, estimate.quote)).body, body);
  assert.deepEqual((await planChangeStatus(server, owner)).body, { state: "pending", interval: "month", invoiceUrl: body.invoiceUrl });

  subscription.latest_invoice = upgradeInvoice(subscription, "open", { parent: { subscription_details: { subscription: "sub_somewhere_else" } } });
  assert.deepEqual((await planChangeStatus(server, owner)).body, { state: "pending", interval: "month", invoiceUrl: null });
  subscription.pending_update.subscription_items = [target[0]];
  assert.deepEqual((await planChangeStatus(server, owner)).body, { state: "unavailable" });
  assert.equal((await confirmPlan(server, owner, estimate.quote)).status, 409);
  assert.equal(server.updates.length, 1);

  subscription.pending_update = null;
  subscription.latest_invoice = upgradeInvoice(subscription, "paid");
  subscription.items.data = target;
  assert.deepEqual((await confirmPlan(server, owner, estimate.quote)).body, { status: "applied" });
  assert.deepEqual((await confirmPlan(server, owner, estimate.quote)).body, { status: "applied" });
  assert.equal((await server.api("/me", { cookie: owner.cookie })).body.workspace.plan, "pro");
  assert.equal((await server.event("customer.subscription.pending_update_applied", subscription)).status, 200);
  assert.equal((await server.api("/me", { cookie: owner.cookie })).body.workspace.plan, "business");
  assert.equal(server.updates.length, 1);
});

test("Agency confirmation rejects invalid scopes and stale or expired quotes", async t => {
  const server = await billingTest(t);
  const owner = await server.signIn("plan-confirm-protected@example.test");
  const other = await server.signIn("plan-confirm-other@example.test");
  server.subscribe(other);
  const subscription = server.subscribe(owner);
  const member = await server.signIn("plan-confirm-member@example.test");
  server.db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'member')").run(owner.workspace, member.user);
  server.db.prepare("UPDATE sessions SET workspace = ? WHERE user_id = ?").run(owner.workspace, member.user);
  const seats = addSeats(subscription, "month");
  const { body: estimate } = await reviewPlan(server, owner);
  assert.equal((await confirmPlan(server, owner, estimate.quote, { cookie: undefined })).status, 401);
  assert.equal((await confirmPlan(server, owner, estimate.quote, { origin: "https://untrusted.example" })).status, 403);
  assert.equal((await confirmPlan(server, other, estimate.quote)).status, 409);
  assert.equal((await confirmPlan(server, { ...owner, workspace: other.workspace }, estimate.quote)).status, 409);
  assert.equal((await planChangeStatus(server, { ...owner, workspace: other.workspace })).status, 409);
  assert.equal((await planChangeStatus(server, { ...owner, cookie: member.cookie })).status, 403);
  assert.equal((await confirmPlan(server, { ...owner, cookie: member.cookie }, estimate.quote)).status, 403);
  const addonQuote = await review(server, owner.cookie, { seats: 2, whiteLabel: 1 });
  assert.equal((await confirmPlan(server, owner, addonQuote.body.quote)).status, 409);

  seats.quantity++;
  assert.equal((await confirmPlan(server, owner, estimate.quote)).status, 409);
  seats.quantity--;
  subscription.status = "canceled";
  assert.equal((await confirmPlan(server, owner, estimate.quote)).status, 409);
  subscription.status = "active";
  subscription.items.has_more = true;
  assert.equal((await confirmPlan(server, owner, estimate.quote)).status, 409);
  subscription.items.has_more = false;
  server.db.prepare("UPDATE workspaces SET stripe_subscription = ? WHERE id = ?").run("sub_replacement", owner.workspace);
  assert.equal((await confirmPlan(server, owner, estimate.quote)).status, 409);
  server.db.prepare("UPDATE workspaces SET stripe_subscription = ? WHERE id = ?").run(subscription.id, owner.workspace);

  server.simulated.preview = (input, customer) => input.preview_mode ? recurringInvoice(input, subscription) : { customer, currency: "usd", lines: { data: [] } };
  const differentEstimate = await confirmPlan(server, owner, estimate.quote);
  assert.equal(differentEstimate.status, 409);
  assert.match(differentEstimate.body.error, /estimated price changed/i);
  const clock = t.mock.method(Date, "now", () => estimate.expiresAt);
  assert.equal((await confirmPlan(server, owner, estimate.quote)).status, 409);
  clock.mock.restore();
  assert.equal(server.updates.length, 0);
});

test("Agency confirmation shares the add-on lease and reuses its Stripe idempotency key after uncertainty", async t => {
  const server = await billingTest(t);
  const owner = await server.signIn("plan-confirm-retry@example.test");
  const subscription = server.subscribe(owner);
  addSeats(subscription, "month");
  const { body: estimate } = await reviewPlan(server, owner);
  const { body: competing } = await reviewPlan(server, owner);
  const { body: addon } = await review(server, owner.cookie, { seats: 3 });
  let entered;
  let finish;
  const updateEntered = new Promise(resolve => { entered = resolve; });
  const finishUpdate = new Promise(resolve => { finish = resolve; });
  server.simulated.update = async () => {
    entered();
    await finishUpdate;
    throw new Error("Simulated Stripe connection loss");
  };
  const first = confirmPlan(server, owner, estimate.quote);
  await updateEntered;
  try {
    assert.equal((await confirmPlan(server, owner, estimate.quote)).status, 409);
    assert.equal((await confirmPlan(server, owner, competing.quote)).status, 409);
    assert.equal((await apply(server, owner.cookie, addon.quote)).status, 409);
  } finally { finish(); }
  assert.equal((await first).status, 502);

  server.simulated.update = async () => structuredClone(subscription);
  assert.deepEqual((await confirmPlan(server, owner, estimate.quote)).body, { status: "processing" });
  assert.deepEqual(server.updates[0], server.updates[1]);
  assert.equal((await confirmPlan(server, owner, competing.quote)).status, 409);
  server.simulated.update = async () => {
    subscription.latest_invoice = upgradeInvoice(subscription, "paid");
    subscription.items.data = agencyItems(subscription);
    return structuredClone(subscription);
  };
  assert.deepEqual((await confirmPlan(server, owner, estimate.quote)).body, { status: "applied" });
  assert.deepEqual(server.updates[0], server.updates[2]);
  assert.equal(server.updates.length, 3);
});
