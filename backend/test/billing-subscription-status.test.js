import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import Stripe from "stripe";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";

const config = loadConfig({
  NODE_ENV: "test",
  DATA_PATH: ":memory:",
  STRIPE_SECRET_KEY: "sk_test_not_used",
  STRIPE_WEBHOOK_SECRET: "whsec_test_billing_status",
  STRIPE_PRO_MONTH_PRICE_ID: "price_pro_month",
  STRIPE_PRO_YEAR_PRICE_ID: "price_pro_year",
  STRIPE_BUSINESS_MONTH_PRICE_ID: "price_business_month",
  STRIPE_BUSINESS_YEAR_PRICE_ID: "price_business_year",
  STRIPE_WHITE_LABEL_MONTH_PRICE_ID: "price_white_label_month",
  STRIPE_WHITE_LABEL_YEAR_PRICE_ID: "price_white_label_year",
  STRIPE_TEAM_SEAT_MONTH_PRICE_ID: "price_seat_month",
  STRIPE_TEAM_SEAT_YEAR_PRICE_ID: "price_seat_year",
  STRIPE_PORTAL_CONFIGURATION_ID: "bpc_forms4web",
});
const route = "/billing/subscription";

async function setup(t) {
  let subscription;
  const reads = [];
  const portalSessions = [];
  const stripe = {
    subscriptions: { retrieve: async id => {
      reads.push(id);
      return structuredClone(subscription);
    } },
    billingPortal: { sessions: { create: async input => {
      portalSessions.push(input);
      return { url: "https://billing.stripe.com/test" };
    } } },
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

  async function call(path, { cookie, json, event } = {}) {
    const body = event ? JSON.stringify(event) : json === undefined ? undefined : JSON.stringify(json);
    const response = await fetch(root + path, {
      method: body ? "POST" : "GET",
      headers: {
        origin: config.origin,
        ...(cookie ? { cookie } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
        ...(event ? { "stripe-signature": Stripe.webhooks.generateTestHeaderString({
          payload: body, secret: config.STRIPE_WEBHOOK_SECRET,
        }) } : {}),
      },
      body,
    });
    return { status: response.status, body: await response.json(), headers: response.headers };
  }

  async function signIn(email) {
    const challenge = await call("/auth/request", { json: { email } });
    const signIn = await call("/auth/verify", { json: { email, code: challenge.body.devCode } });
    assert.equal(signIn.status, 200);
    return {
      workspace: signIn.body.workspace.id, user: signIn.body.user.id,
      cookie: signIn.headers.get("set-cookie").split(";")[0],
    };
  }

  function subscribe(owner) {
    subscription = {
      id: "sub_owner", customer: "cus_owner", status: "active", metadata: { workspaceId: owner.workspace },
      cancel_at: null, cancel_at_period_end: false,
      items: { data: [
        { price: { id: "price_pro_month", product: "prod_pro" }, current_period_end: 2_000_000_000 },
      ] },
    };
    app.store.db.prepare("UPDATE workspaces SET stripe_customer = ?, stripe_subscription = ?, plan = 'pro' WHERE id = ?")
      .run(subscription.customer, subscription.id, owner.workspace);
    return subscription;
  }

  function webhook(type, object = subscription) {
    return call("/billing/webhook", { event: {
      id: "evt_" + crypto.randomUUID(), type, data: { object },
    } });
  }

  return { call, signIn, subscribe, webhook, reads, portalSessions, db: app.store.db };
}

test("billing returns from Stripe and reports current cancellation dates without changing access", async t => {
  const server = await setup(t);
  const owner = await server.signIn("billing-status-owner@example.test");
  const scope = { cookie: owner.cookie };
  const status = () => server.call(route + "?workspace=" + owner.workspace, scope);
  assert.deepEqual((await status()).body, { subscription: null });
  assert.deepEqual(server.reads, []);
  const subscription = server.subscribe(owner);

  assert.equal((await server.call("/billing/portal", { ...scope, json: {} })).status, 200);
  assert.deepEqual(server.portalSessions, [{
    customer: subscription.customer, configuration: config.STRIPE_PORTAL_CONFIGURATION_ID,
    return_url: config.origin + "/app/billing?portal=return&workspace=" + owner.workspace,
  }]);
  let response = await status();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(response.body, { subscription: {
    status: "active", plan: "pro", interval: "month", currentPeriodEnd: 2_000_000_000_000,
    portalPlanChangesRestricted: false, cancellationScheduled: false, cancelAt: null,
  } });
  subscription.cancel_at_period_end = true;
  response = await status();
  assert.equal(response.body.subscription.cancellationScheduled, true);
  assert.equal(response.body.subscription.cancelAt, 2_000_000_000_000);
  subscription.items.data.push({ price: { id: "price_addon" }, current_period_end: 2_100_000_000 });
  response = await status();
  assert.equal(response.body.subscription.cancelAt, null);
  assert.equal(response.body.subscription.currentPeriodEnd, null);
  subscription.cancel_at = 1_990_000_000;
  assert.equal((await status()).body.subscription.cancelAt, 1_990_000_000_000);
  assert.equal((await server.call("/me", scope)).body.workspace.plan, "pro");

  subscription.cancel_at = null;
  subscription.cancel_at_period_end = false;
  assert.equal((await status()).body.subscription.cancellationScheduled, false);
  subscription.items.data.pop();
  subscription.status = "past_due";
  assert.equal((await server.webhook("customer.subscription.updated")).status, 200);
  let session = (await server.call("/me", scope)).body.workspace;
  assert.equal(session.plan, "free");
  assert.equal(session.hasSubscription, true);
  response = await status();
  assert.equal(response.body.subscription.status, "past_due");
  assert.equal(response.body.subscription.currentPeriodEnd, null);

  subscription.status = "active";
  assert.equal((await status()).body.subscription.status, "active");
  assert.equal((await server.call("/me", scope)).body.workspace.plan, "free");
  assert.equal((await server.webhook("customer.subscription.updated")).status, 200);
  assert.equal((await server.call("/me", scope)).body.workspace.plan, "pro");

  subscription.status = "canceled";
  subscription.cancel_at_period_end = true;
  response = await status();
  assert.equal(response.body.subscription.cancellationScheduled, false);
  assert.equal(response.body.subscription.currentPeriodEnd, null);
  assert.equal((await server.webhook("customer.subscription.deleted")).status, 200);
  assert.deepEqual((await status()).body, { subscription: null });
  session = (await server.call("/me", scope)).body.workspace;
  assert.equal(session.plan, "free");
  assert.equal(session.hasSubscription, false);
});

test("only the active workspace owner can read its scoped and verified subscription", async t => {
  const server = await setup(t);
  const owner = await server.signIn("billing-status-owner@example.test");
  const another = await server.signIn("billing-status-member@example.test");
  const subscription = server.subscribe(owner);
  const status = route + "?workspace=" + owner.workspace;
  assert.equal((await server.call(status)).status, 401);
  assert.equal((await server.call(status, { cookie: another.cookie })).status, 409);
  server.db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'member')").run(owner.workspace, another.user);
  assert.equal((await server.call("/workspace/switch", { cookie: another.cookie, json: { id: owner.workspace } })).status, 200);
  assert.equal((await server.call(status, { cookie: another.cookie })).status, 403);
  assert.deepEqual(server.reads, []);

  subscription.metadata.workspaceId = another.workspace;
  assert.equal((await server.call(status, { cookie: owner.cookie })).status, 502);
  subscription.metadata.workspaceId = owner.workspace;
  subscription.customer = { id: "cus_other" };
  assert.equal((await server.call(status, { cookie: owner.cookie })).status, 502);
  subscription.customer = { id: "cus_owner" };
  assert.equal((await server.call(status, { cookie: owner.cookie })).status, 200);
  assert.deepEqual(server.reads, ["sub_owner", "sub_owner", "sub_owner"]);
});

test("billing detects distinct Stripe products for plan changes while leaving the portal available", async t => {
  const server = await setup(t);
  const owner = await server.signIn("billing-plan-support@example.test");
  const scope = { cookie: owner.cookie };
  const subscription = server.subscribe(owner);
  const status = async () => (await server.call(route, scope)).body.subscription;
  assert.equal((await status()).portalPlanChangesRestricted, false);

  const secondItem = { price: { id: "price_addon", product: { id: "prod_pro" } }, current_period_end: 2_000_000_000 };
  subscription.items.data.push(secondItem);
  assert.equal((await status()).portalPlanChangesRestricted, false);
  assert.equal((await status()).currentPeriodEnd, 2_000_000_000_000);
  delete secondItem.price.product;
  subscription.items.has_more = true;
  assert.equal((await status()).portalPlanChangesRestricted, false);
  assert.equal((await status()).currentPeriodEnd, null);

  secondItem.price.product = { id: "prod_addon" };
  assert.equal((await status()).portalPlanChangesRestricted, true);
  assert.equal((await server.call("/billing/portal", { ...scope, json: {} })).status, 200);
  assert.equal(server.portalSessions.length, 1);

  subscription.status = "canceled";
  assert.equal((await status()).portalPlanChangesRestricted, false);
});

for (const interval of ["month", "year"]) {
  test(`signed ${interval}ly Stripe plan updates preserve Pro and add-ons until the upgrade applies`, async t => {
    const server = await setup(t);
    const owner = await server.signIn("billing-upgrade@example.test");
    const scope = { cookie: owner.cookie };
    const subscription = server.subscribe(owner);
    const subscribed = (id, price, product, quantity = 1) => ({
      id, price: { id: price, product }, quantity, current_period_end: 2_000_000_000,
    });
    const pro = subscribed("si_base", `price_pro_${interval}`, "prod_pro");
    const agency = subscribed("si_base", `price_business_${interval}`, "prod_business");
    const addOns = [
      subscribed("si_seats", `price_seat_${interval}`, "prod_seats", 2),
      subscribed("si_branding", `price_white_label_${interval}`, "prod_branding"),
    ];
    const invoice = {
      id: "in_upgrade", customer: subscription.customer, status: "open",
      parent: { type: "subscription_details", subscription_details: { subscription: subscription.id } },
    };
    const workspace = async () => (await server.call("/me", scope)).body.workspace;
    const assertAccess = async (plan, seats) => {
      const account = await workspace();
      assert.equal(account.plan, plan);
      assert.equal(account.memberLimit, seats);
      assert.deepEqual(account.capacityPacks, { seats: 2 });
      assert.equal(account.whiteLabel, true);
    };

    subscription.items.data = [pro, ...addOns];
    assert.equal((await server.webhook("customer.subscription.updated")).status, 200);
    await assertAccess("pro", 6);

    subscription.pending_update = { subscription_items: [agency], expires_at: 2_000_000_000 };
    subscription.latest_invoice = invoice;
    const staleEvent = structuredClone(subscription);
    staleEvent.items.data = [agency, ...addOns];
    staleEvent.pending_update = null;
    assert.equal((await server.webhook("customer.subscription.pending_update_applied", staleEvent)).status, 200);
    assert.equal((await server.webhook("customer.subscription.updated")).status, 200);
    await assertAccess("pro", 6);
    const status = (await server.call(route, scope)).body.subscription;
    assert.equal(status.plan, "pro");
    assert.equal(status.interval, interval);

    subscription.pending_update = null;
    invoice.status = "void";
    assert.equal((await server.webhook("customer.subscription.pending_update_expired")).status, 200);
    await assertAccess("pro", 6);

    const nextInvoice = { ...invoice, id: "in_next_upgrade", status: "open" };
    subscription.latest_invoice = nextInvoice;
    subscription.items.data = [agency, ...addOns];
    await assertAccess("pro", 6);
    // Stripe can expose the new items after resumption with an open invoice.
    assert.equal((await server.webhook("customer.subscription.pending_update_applied")).status, 200);
    await assertAccess("pro", 6);

    nextInvoice.status = "paid";
    nextInvoice.customer = "cus_other";
    assert.equal((await server.webhook("customer.subscription.updated")).status, 200);
    await assertAccess("pro", 6);
    nextInvoice.customer = subscription.customer;
    nextInvoice.parent = { type: "subscription_details", subscription_details: { subscription: "sub_other" } };
    assert.equal((await server.webhook("customer.subscription.updated")).status, 200);
    await assertAccess("pro", 6);
    nextInvoice.parent = invoice.parent;

    assert.equal((await server.webhook("invoice.paid", { ...nextInvoice, id: "in_older_invoice" })).status, 200);
    await assertAccess("pro", 6);
    subscription.pending_update = { subscription_items: [agency], expires_at: 2_000_000_000 };
    assert.equal((await server.webhook("invoice.paid", nextInvoice)).status, 200);
    await assertAccess("pro", 6);
    subscription.pending_update = null;
    const paidWebhook = interval === "year" ? server.webhook("invoice.paid", nextInvoice)
      : server.webhook("customer.subscription.pending_update_applied");
    assert.equal((await paidWebhook).status, 200);
    await assertAccess("business", 13);
    assert.equal((await server.webhook("customer.subscription.pending_update_expired", staleEvent)).status, 200);
    await assertAccess("business", 13);
  });
}
