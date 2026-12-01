import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";

const config = loadConfig({
  NODE_ENV: "test",
  DATA_PATH: ":memory:",
  AUTH_SECRET: "test-forms4web-checkout-recovery",
  STRIPE_SECRET_KEY: "sk_test_not_used",
  STRIPE_WEBHOOK_SECRET: "whsec_test_checkout_recovery",
  STRIPE_PRO_MONTH_PRICE_ID: "price_pro_month",
  STRIPE_PRO_YEAR_PRICE_ID: "price_pro_year",
  STRIPE_BUSINESS_MONTH_PRICE_ID: "price_business_month",
  STRIPE_BUSINESS_YEAR_PRICE_ID: "price_business_year",
  STRIPE_TEAM_SEAT_MONTH_PRICE_ID: "price_seat_month",
  STRIPE_TEAM_SEAT_YEAR_PRICE_ID: "price_seat_year",
});

async function checkoutTest(t) {
  const sessions = new Map();
  const subscriptions = new Map();
  const attempts = [];
  const subscriptionReads = [];
  const creates = [];
  const priceReads = [];
  const overrides = {};
  const stripe = {
    customers: { create: async ({ metadata }) => ({ id: "cus_" + metadata.workspaceId }) },
    prices: { retrieve: async id => {
      priceReads.push(id);
      if (overrides.priceErrors?.[id]) throw overrides.priceErrors[id];
      const year = id.endsWith("_year");
      const amount = id.includes("_seat_") ? 35000 : id.includes("_business_") ? 179900 : 69900;
      return {
        id, active: true, billing_scheme: "per_unit", currency: "inr", unit_amount: amount * (year ? 10 : 1),
        recurring: { interval: year ? "year" : "month", interval_count: 1, usage_type: "licensed" },
        ...overrides.prices?.[id],
      };
    } },
    checkout: { sessions: {
      create: async input => {
        creates.push(input);
        const { customer, mode, metadata, line_items } = input;
        const session = {
          id: "cs_fixture_" + (sessions.size + 1), customer, mode, metadata, line_items,
          status: "open", url: "https://checkout.stripe.com/fixture-" + (sessions.size + 1),
          payment_status: "unpaid", subscription: null,
        };
        sessions.set(session.id, session);
        return structuredClone(session);
      },
      retrieve: async id => {
        attempts.push({ operation: "retrieve", id });
        return structuredClone(sessions.get(id));
      },
      expire: async id => {
        attempts.push({ operation: "expire", id });
        const session = sessions.get(id);
        if (overrides.expire) return overrides.expire(session);
        session.status = "expired";
        session.url = null;
        return structuredClone(session);
      },
    } },
    subscriptions: { retrieve: async id => {
      subscriptionReads.push(id);
      await overrides.beforeSubscription?.(id);
      return structuredClone(subscriptions.get(id));
    } },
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
  const root = `http://127.0.0.1:${server.address().port}/api`;

  async function call(path, { cookie, body, origin = config.origin } = {}) {
    const response = await fetch(root + path, {
      method: body ? "POST" : "GET",
      headers: { origin, ...(cookie && { cookie }), ...(body && { "content-type": "application/json" }) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: response.status, body: await response.json(), cookie: response.headers.get("set-cookie")?.split(";")[0] };
  }

  async function signIn(email) {
    const challenge = await call("/auth/request", { body: { email } });
    const response = await call("/auth/verify", { body: { email, code: challenge.body.devCode } });
    assert.equal(response.status, 200);
    return { cookie: response.cookie, workspace: response.body.workspace.id, user: response.body.user.id };
  }

  const pending = owner => call("/billing/checkout/pending", { cookie: owner.cookie });
  const recover = (owner, reference, action = "discard", origin) => call("/billing/checkout/pending", {
    cookie: owner.cookie, body: { action, reference }, origin,
  });
  const start = (owner, plan = "pro", interval = "month") => call("/billing/checkout", {
    cookie: owner.cookie, body: { plan, interval },
  });
  return { sessions, subscriptions, subscriptionReads, attempts, creates, priceReads, overrides, db: app.store.db, call, signIn, pending, recover, start };
}

test("checkout previews configured recurring prices and validates the amount and currency before opening Stripe", async t => {
  const { call, signIn, pending, creates, priceReads, overrides, db } = await checkoutTest(t);
  const owner = await signIn("checkout-prices@example.test");
  const member = await signIn("checkout-prices-member@example.test");
  const path = "/billing/checkout/prices?workspace=" + owner.workspace;
  assert.equal((await call(path)).status, 401);
  assert.equal((await call(path, { cookie: member.cookie })).status, 409);
  db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'member')").run(owner.workspace, member.user);
  await call("/workspace/switch", { cookie: member.cookie, body: { id: owner.workspace } });
  assert.equal((await call(path, { cookie: member.cookie })).status, 403);
  assert.deepEqual(priceReads, []);

  const catalog = () => call(path, { cookie: owner.cookie });
  const prices = await catalog();
  assert.equal(prices.status, 200);
  assert.deepEqual(prices.body.prices.pro, {
    month: { amount: 69900, currency: "inr" }, year: { amount: 699000, currency: "inr" },
  });
  assert.deepEqual(prices.body.prices.seats.month, { amount: 35000, currency: "inr" });
  assert.equal(Object.hasOwn(prices.body.prices.pro.month, "id"), false);
  const readCount = priceReads.length;
  assert.deepEqual((await catalog()).body, prices.body);
  assert.equal(priceReads.length, readCount);

  const basket = { plan: "pro", interval: "month", workspace: owner.workspace, capacityPacks: { seats: 2 } };
  const checkout = (subtotal, currency = "inr") => call("/billing/checkout", {
    cookie: owner.cookie, body: { ...basket, expectedPrice: { subtotal, currency } },
  });
  assert.equal((await checkout(1200)).status, 409);
  assert.equal((await checkout(139900, "usd")).status, 409);
  overrides.prices = { price_seat_month: { currency: "usd" }, price_business_year: { active: false } };
  assert.equal((await checkout(139900)).status, 409);
  assert.equal((await catalog()).body.prices.business.year, undefined);
  assert.deepEqual(creates, []);
  assert.equal(db.prepare("SELECT checkout_key FROM workspaces WHERE id = ?").get(owner.workspace).checkout_key, null);

  delete overrides.prices.price_seat_month;
  const accepted = await checkout(139900);
  assert.equal(accepted.status, 200);
  assert.equal(creates.length, 1);
  assert.equal(creates[0].currency, "inr");
  assert.deepEqual(creates[0].adaptive_pricing, { enabled: false });
  assert.deepEqual(creates[0].line_items, [{ price: "price_pro_month", quantity: 1 }, { price: "price_seat_month", quantity: 2 }]);
  const returned = new URL(creates[0].success_url);
  assert.equal(returned.searchParams.get("workspace"), owner.workspace);
  assert.equal(returned.searchParams.get("session_id"), "{CHECKOUT_SESSION_ID}");
  assert.ok(creates[0].success_url.endsWith("&session_id={CHECKOUT_SESSION_ID}"));
  assert.equal(new URL(creates[0].cancel_url).searchParams.get("workspace"), owner.workspace);
  assert.deepEqual((await checkout(139900)).body, accepted.body);
  assert.equal(creates.length, 1);
  const beforeRecovery = priceReads.length;
  assert.deepEqual((await pending(owner)).body.selection, {
    plan: "pro", interval: "month", whiteLabel: false, capacityPacks: { seats: 2 },
    quote: { subtotal: 139900, currency: "inr" },
  });
  assert.equal(priceReads.length, beforeRecovery);
});

test("checkout return reconciles deferred paid subscriptions only for the initiating workspace", async t => {
  const { db, call, signIn, sessions, subscriptions, subscriptionReads, overrides, start, attempts } = await checkoutTest(t);
  const owner = await signIn("return-owner@example.test");
  const member = await signIn("return-member@example.test");
  const active = () => ({ ...db.prepare("SELECT plan, stripe_subscription, checkout_key FROM workspaces WHERE id = ?").get(owner.workspace) });
  const result = await call("/billing/checkout", { cookie: owner.cookie, body: {
    plan: "pro", interval: "month", capacityPacks: { seats: 2 }, workspace: owner.workspace,
  } });
  assert.equal(result.status, 200);
  const [session] = sessions.values();
  const check = ({ cookie = owner.cookie, sessionId = session.id, origin } = {}) => call("/billing/checkout/return", {
    cookie, origin, body: { workspace: owner.workspace, sessionId },
  });
  assert.equal((await check({ cookie: member.cookie })).status, 409);
  db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'member')").run(owner.workspace, member.user);
  await call("/workspace/switch", { cookie: member.cookie, body: { id: owner.workspace } });
  assert.equal((await check({ cookie: member.cookie })).status, 403);
  assert.equal((await check({ origin: "https://other.example.test" })).status, 403);
  assert.deepEqual((await check({ sessionId: "cs_wrong_session" })).body, { status: "unavailable" });
  assert.deepEqual(attempts, []);

  const switched = await call("/workspace", { cookie: owner.cookie, body: { name: "Other billing workspace" } });
  assert.equal(switched.status, 201);
  assert.equal((await check()).status, 409);
  for (const resource of ["invoices", "checkout/pending", "details", "details/tax-ids", "addons"]) {
    assert.equal((await call(`/billing/${resource}?workspace=${owner.workspace}`, { cookie: owner.cookie })).status, 409);
  }
  assert.equal((await call("/billing/portal", { cookie: owner.cookie, body: { workspace: owner.workspace } })).status, 409);
  assert.deepEqual(attempts, []);
  await call("/workspace/switch", { cookie: owner.cookie, body: { id: owner.workspace } });

  assert.deepEqual((await check()).body, { status: "pending" });
  Object.assign(session, { status: "complete", subscription: "sub_fixture", payment_status: "unpaid" });
  assert.deepEqual((await check()).body, { status: "pending" });
  assert.deepEqual(subscriptionReads, []);
  assert.equal(active().plan, "free");
  session.payment_status = "paid";
  const customer = session.customer;
  session.customer = "cus_mismatch";
  assert.equal((await check()).status, 502);
  assert.deepEqual(subscriptionReads, []);
  session.customer = customer;

  const subscription = {
    id: session.subscription, status: "incomplete", customer, metadata: { workspaceId: owner.workspace },
    items: { data: [{ price: { id: "price_pro_month" }, quantity: 1 }, { price: { id: "price_seat_month" }, quantity: 2 }] },
  };
  subscriptions.set(subscription.id, subscription);
  assert.deepEqual((await check()).body, { status: "pending" });
  assert.equal(active().plan, "free");
  subscription.status = "active";

  const stableKey = active().checkout_key;
  overrides.beforeSubscription = () => db.prepare("UPDATE workspaces SET checkout_key = 'a-replacement' WHERE id = ?").run(owner.workspace);
  assert.deepEqual((await check()).body, { status: "pending" });
  assert.deepEqual(active(), { plan: "free", stripe_subscription: null, checkout_key: "a-replacement" });
  delete overrides.beforeSubscription;
  db.prepare("UPDATE workspaces SET checkout_key = ? WHERE id = ?").run(stableKey, owner.workspace);

  assert.deepEqual((await check()).body, { status: "current" });
  assert.deepEqual(active(), { plan: "pro", stripe_subscription: subscription.id, checkout_key: null });
  assert.equal(db.prepare("SELECT quantity FROM workspace_capacity_addons WHERE workspace = ? AND sku = 'seats'").get(owner.workspace).quantity, 2);
  const lastRead = subscriptionReads.length;
  assert.deepEqual((await check()).body, { status: "current" });
  assert.equal(subscriptionReads.length, lastRead);
  assert.equal((await start(owner)).status, 409);
  assert.equal(attempts.some(item => item.operation === "expire"), false);
});

test("a missing add-on price keeps other checkout prices available", async t => {
  const { call, signIn, overrides, creates } = await checkoutTest(t);
  const owner = await signIn("checkout-missing-addon@example.test");
  overrides.priceErrors = { price_seat_month: { code: "resource_missing", statusCode: 404 } };

  const catalog = await call("/billing/checkout/prices?workspace=" + owner.workspace, { cookie: owner.cookie });
  assert.equal(catalog.status, 200);
  assert.deepEqual(catalog.body.prices.pro.month, { amount: 69900, currency: "inr" });
  assert.equal(catalog.body.prices.seats.month, undefined);
  assert.deepEqual(catalog.body.prices.seats.year, { amount: 350000, currency: "inr" });

  const selection = { plan: "pro", interval: "month", workspace: owner.workspace };
  const checkout = body => call("/billing/checkout", { cookie: owner.cookie, body: { ...selection, ...body } });
  assert.equal((await checkout({ capacityPacks: { seats: 1 }, expectedPrice: { subtotal: 104900, currency: "inr" } })).status, 409);
  assert.deepEqual(creates, []);
  assert.equal((await checkout({ expectedPrice: { subtotal: 69900, currency: "inr" } })).status, 200);
  assert.deepEqual(creates[0].line_items, [{ price: "price_pro_month", quantity: 1 }]);
});

test("owners can continue or discard a pending checkout and select a different plan", async t => {
  const fixture = await checkoutTest(t);
  const { call, signIn, pending, start, recover, sessions, attempts, db } = fixture;
  const owner = await signIn("owner@example.test");
  const member = await signIn("member@example.test");
  assert.equal((await call("/billing/checkout/pending")).status, 401);
  assert.deepEqual((await pending(owner)).body, { reference: null });
  const original = await start(owner);
  assert.equal(original.status, 200);
  assert.equal((await start(owner, "business", "year")).status, 409);
  const { reference, selection } = (await pending(owner)).body;
  assert.match(reference, /^[A-Za-z0-9_-]{43}$/);
  assert.deepEqual(selection, { plan: "pro", interval: "month", whiteLabel: false, capacityPacks: {} });
  assert.deepEqual((await pending(member)).body, { reference: null });
  assert.equal((await recover(member, reference)).status, 409);
  db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'member')").run(owner.workspace, member.user);
  await call("/workspace/switch", { cookie: member.cookie, body: { id: owner.workspace } });
  assert.equal((await pending(member)).status, 403);
  assert.equal((await recover(member, reference)).status, 403);
  assert.equal((await recover(owner, reference, "discard", "https://other.example.test")).status, 403);
  assert.deepEqual(attempts, []);

  assert.deepEqual((await recover(owner, reference, "resume")).body, original.body);
  assert.deepEqual((await recover(owner, reference)).body, { expired: true });
  const originalId = sessions.keys().next().value;
  assert.equal(sessions.get(originalId).status, "expired");
  assert.deepEqual(attempts.filter(call => call.operation === "expire"), [{ operation: "expire", id: originalId }]);
  assert.deepEqual((await pending(owner)).body, { reference: null });
  const replacement = await start(owner, "business", "year");
  assert.equal(replacement.status, 200);
  const current = [...sessions.values()].at(-1);
  assert.equal(current.line_items[0].price, "price_business_year");
  assert.equal((await recover(owner, reference)).status, 409);
  assert.equal(current.status, "open");
});

test("checkout recovery describes historical add-on selections and tolerates unmapped price IDs", async t => {
  const { signIn, pending, start, recover, db, attempts } = await checkoutTest(t);
  const owner = await signIn("older-selection@example.test");
  assert.equal((await start(owner, "business", "year")).status, 200);
  const { reference } = (await pending(owner)).body;
  const save = lines => db.prepare("UPDATE workspaces SET checkout_price = ? WHERE id = ?").run(JSON.stringify(lines), owner.workspace);
  save(["price_business_year", "price_seat_year"]);
  assert.deepEqual((await pending(owner)).body, {
    reference, selection: { plan: "business", interval: "year", whiteLabel: false, capacityPacks: { seats: 1 } },
  });
  save([{ price: "price_business_year", quantity: 1 }, { price: "price_seat_year", quantity: 3 }]);
  assert.deepEqual((await pending(owner)).body.selection.capacityPacks, { seats: 3 });
  save([{ price: "price_business_year", quantity: 1 }, { price: "price_seat_month", quantity: 2 }]);
  assert.deepEqual((await pending(owner)).body, { reference });
  save(["price_unconfigured_year"]);
  assert.deepEqual((await pending(owner)).body, { reference });
  assert.deepEqual(attempts, []);
  assert.equal((await recover(owner, reference, "resume")).status, 200);
});

test("discard verifies the provider session and keeps a payment that wins the expiry race", async t => {
  const { signIn, pending, start, recover, sessions, attempts, overrides, db } = await checkoutTest(t);
  const owner = await signIn("payment-race@example.test");
  assert.equal((await start(owner)).status, 200);
  const { reference } = (await pending(owner)).body;
  const [session] = sessions.values();
  const metadata = session.metadata;
  session.metadata = { ...metadata, checkoutKey: "other-generation" };
  assert.equal((await recover(owner, reference)).status, 502);
  assert.deepEqual(attempts.map(call => call.operation), ["retrieve"]);
  session.metadata = metadata;
  overrides.expire = target => {
    target.status = "complete";
    target.payment_status = "paid";
    target.subscription = "sub_completed";
    throw new Error("Checkout completed before expiration");
  };
  const completed = await recover(owner, reference);
  assert.equal(completed.status, 409);
  assert.match(completed.body.error, /payment is processing/);
  assert.equal((await recover(owner, reference, "resume")).status, 409);
  const row = db.prepare("SELECT checkout_session, plan FROM workspaces WHERE id = ?").get(owner.workspace);
  assert.equal(row.checkout_session, session.id);
  assert.equal(row.plan, "free");
  assert.equal((await start(owner, "business", "year")).status, 409);
});

test("discard recovers expiration without clearing a newer reservation", async t => {
  const { signIn, pending, start, recover, overrides, db } = await checkoutTest(t);
  const owner = await signIn("expired@example.test");
  assert.equal((await start(owner)).status, 200);
  const { reference } = (await pending(owner)).body;
  overrides.expire = session => {
    session.status = "expired";
    throw new Error("Provider response was lost");
  };
  assert.deepEqual((await recover(owner, reference)).body, { expired: true });
  assert.equal((await pending(owner)).body.reference, null);
  assert.equal((await start(owner)).status, 200);
  const next = (await pending(owner)).body.reference;
  const newGeneration = "next-checkout-generation";
  overrides.expire = session => {
    session.status = "expired";
    db.prepare("UPDATE workspaces SET checkout_key = ?, checkout_session = 'cs_newer' WHERE id = ?")
      .run(newGeneration, owner.workspace);
    return structuredClone(session);
  };
  assert.equal((await recover(owner, next)).status, 409);
  const row = db.prepare("SELECT checkout_key, checkout_session FROM workspaces WHERE id = ?").get(owner.workspace);
  assert.deepEqual({ ...row }, { checkout_key: newGeneration, checkout_session: "cs_newer" });
});
