import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";

const config = loadConfig({
  NODE_ENV: "test",
  DATA_PATH: ":memory:",
  STRIPE_SECRET_KEY: "sk_test_not_used",
  STRIPE_WEBHOOK_SECRET: "whsec_test_billing_details",
  STRIPE_PRO_MONTH_PRICE_ID: "price_pro_month",
  STRIPE_PRO_YEAR_PRICE_ID: "price_pro_year",
  STRIPE_BUSINESS_MONTH_PRICE_ID: "price_business_month",
  STRIPE_BUSINESS_YEAR_PRICE_ID: "price_business_year",
});
const route = "/billing/details";
const registration = "Company registration number";

async function setup(t) {
  const customers = new Map();
  const invoices = new Map();
  const taxIds = new Map();
  const customerUpdates = [];
  const invoiceUpdates = [];
  const flags = {};
  const stripe = {
    customers: {
      retrieve: async id => structuredClone(customers.get(id)),
      update: async (id, changes) => {
        customerUpdates.push({ id, changes });
        const current = customers.get(id);
        const next = { ...current, ...changes, invoice_settings: { ...current.invoice_settings, ...changes.invoice_settings } };
        customers.set(id, next);
        return structuredClone(next);
      },
      listTaxIds: async (id, params) => {
        assert.ok(params.limit <= 5);
        return { data: structuredClone(taxIds.get(id)) };
      },
      createTaxId: async (id, details) => {
        if (flags.invalidTax) throw Object.assign(new Error("Parameter included private tax ID"), { statusCode: 400, type: "StripeInvalidRequestError" });
        const item = { id: "txi_new", customer: id, ...details, verification: { status: "pending", verified_name: "private" } };
        taxIds.get(id).push(item);
        return item;
      },
      deleteTaxId: async (id, taxId) => {
        const list = taxIds.get(id);
        const index = list.findIndex(item => item.id === taxId);
        if (index === -1) throw Object.assign(new Error("Not found"), { code: "resource_missing" });
        list.splice(index, 1);
        return { id: taxId, deleted: true };
      },
    },
    invoices: {
      list: async ({ customer, limit }) => ({ data: structuredClone(invoices.get(customer).slice(0, limit).map(invoice => {
        if (invoice.status !== "draft" || invoice.customer !== customer) return invoice;
        const { name, email, address } = customers.get(customer);
        return { ...invoice, customer_name: name, customer_email: email, customer_address: address,
          customer_tax_ids: taxIds.get(customer).map(({ type, value }) => ({ type, value })) };
      })) }),
      update: async (id, details) => {
        invoiceUpdates.push({ id, details });
        const invoice = [...invoices.values()].flat().find(item => item.id === id);
        assert.equal(invoice.status, "draft");
        Object.assign(invoice, details);
        return structuredClone(invoice);
      },
    },
  };
  const application = createApp(config, { stripeClient: stripe });
  const server = application.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closing = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closing;
    await application.stop();
  });
  const api = "http://127.0.0.1:" + server.address().port + "/api";

  async function call(path, { cookie, body, method = body ? "POST" : "GET", origin = config.origin } = {}) {
    const response = await fetch(api + path, {
      method,
      headers: { origin, ...(cookie ? { cookie } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return {
      status: response.status, data: response.status === 204 ? null : await response.json(),
      cookie: response.headers.get("set-cookie")?.split(";")[0], cache: response.headers.get("cache-control"),
    };
  }

  async function signIn(email, bill = true) {
    const challenge = await call("/auth/request", { body: { email } });
    const verified = await call("/auth/verify", { body: { email, code: challenge.data.devCode } });
    assert.equal(verified.status, 200);
    const workspace = verified.data.workspace.id;
    const customer = "cus_" + workspace;
    if (bill) {
      application.store.db.prepare("UPDATE workspaces SET stripe_customer = ?, plan = 'pro' WHERE id = ?").run(customer, workspace);
      customers.set(customer, {
        id: customer, metadata: { workspaceId: workspace }, name: "Original name", email,
        invoice_settings: { footer: "Keep this footer", custom_fields: [{ name: "Purchase order", value: "PO-1" }] },
      });
      invoices.set(customer, []);
      taxIds.set(customer, []);
    }
    return { workspace, customer, cookie: verified.cookie, user: verified.data.user.id };
  }

  return { call, signIn, customers, invoices, taxIds, flags, customerUpdates, invoiceUpdates, db: application.store.db };
}

test("Stripe billing information is editable by the linked workspace owner without changing the account email", async t => {
  const server = await setup(t);
  const owner = await server.signIn("billing-owner@example.test");
  const read = await server.call(route, { cookie: owner.cookie });
  assert.equal(read.status, 200);
  assert.equal(read.cache, "no-store");
  assert.deepEqual(Object.keys(read.data).sort(), ["address", "email", "name", "registrationNumber"]);
  const addressee = { line1: "17 Example Street", line2: "", city: "Pune", state: "Maharashtra", postal_code: "411001", country: "in" };
  const body = { name: "Example Studio", email: "accounts@example.test", registrationNumber: "123ABC", address: addressee };
  const patch = (actor, data, options) => server.call(route, { cookie: actor.cookie, method: "PATCH", body: data, ...options });

  assert.equal((await server.call(route)).status, 401);
  assert.equal((await patch(owner, body, { origin: "https://untrusted.example" })).status, 403);
  assert.equal((await patch(owner, { ...body, customerId: "cus_foreign" })).status, 400);
  assert.equal((await patch(owner, { address: { ...addressee, country: "" } })).status, 400);
  assert.equal(server.customerUpdates.length, 0);

  const updated = await patch(owner, body);
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.data, { ...body, address: { ...addressee, country: "IN" } });
  assert.deepEqual(server.customerUpdates, [{ id: owner.customer, changes: {
    name: body.name, email: body.email, address: { ...addressee, country: "IN" },
    invoice_settings: { custom_fields: [{ name: "Purchase order", value: "PO-1" }, { name: registration, value: "123ABC" }] },
  } }]);
  assert.equal(server.customers.get(owner.customer).invoice_settings.footer, "Keep this footer");
  assert.equal((await server.call("/me", { cookie: owner.cookie })).data.user.email, "billing-owner@example.test");
  assert.equal((await patch(owner, body)).status, 200);
  assert.equal(server.customerUpdates.length, 1);
  await patch(owner, { registrationNumber: "", address: { line1: "", line2: "", city: "", state: "", postal_code: "", country: "" } });
  assert.deepEqual(server.customerUpdates.at(-1).changes, { address: "", invoice_settings: { custom_fields: [{ name: "Purchase order", value: "PO-1" }] } });

  const reader = await server.signIn("billing-reader@example.test", false);
  assert.equal((await server.call(route, { cookie: reader.cookie })).status, 404);
  server.db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'member')").run(owner.workspace, reader.user);
  await server.call("/workspace/switch", { cookie: reader.cookie, body: { id: owner.workspace } });
  assert.equal((await server.call(route, { cookie: reader.cookie })).status, 403);
  assert.equal(server.customerUpdates.length, 2);
});

test("tax IDs use the customer-specific Stripe endpoints and provider rejections keep billing details intact", async t => {
  const server = await setup(t);
  const owner = await server.signIn("tax-owner@example.test");
  const other = await server.signIn("other-tax@example.test");
  const own = { id: "txi_own", customer: owner.customer, type: "gb_vat", value: "GB123456789" };
  const foreign = { id: "txi_foreign", customer: other.customer, type: "us_ein", value: "123456789" };
  server.taxIds.get(owner.customer).push(own, foreign);
  server.taxIds.get(other.customer).push(foreign);
  const taxPath = route + "/tax-ids";
  const post = body => server.call(taxPath, { cookie: owner.cookie, body });
  const list = await server.call(taxPath, { cookie: owner.cookie });
  assert.deepEqual(list.data, { taxIds: [{ id: own.id, type: own.type, value: own.value, verification: null }], limit: 5 });
  assert.equal((await post({ type: "gb_vat", value: "gb123456789" })).status, 200);
  assert.equal(server.taxIds.get(owner.customer).length, 2);
  server.taxIds.get(owner.customer).pop();

  await server.call(route, { cookie: owner.cookie, method: "PATCH", body: { name: "Updated company" } });
  server.flags.invalidTax = true;
  const invalid = await post({ type: "in_gst", value: "invalid" });
  assert.equal(invalid.status, 400);
  assert.match(invalid.data.error, /Check the country/);
  assert.equal((await server.call(route, { cookie: owner.cookie })).data.name, "Updated company");
  server.flags.invalidTax = false;
  const added = await post({ type: "us_ein", value: "987654321" });
  assert.equal(added.status, 201);
  assert.deepEqual(added.data, { taxId: { id: "txi_new", type: "us_ein", value: "987654321", verification: "pending" } });
  assert.equal((await server.call(taxPath + "/txi_foreign", { cookie: owner.cookie, method: "DELETE" })).status, 404);
  assert.deepEqual(server.taxIds.get(other.customer), [foreign]);
  assert.equal((await server.call(taxPath + "/txi_new", { cookie: owner.cookie, method: "DELETE" })).status, 204);
  assert.deepEqual(server.taxIds.get(owner.customer), [own]);
});

test("only the latest still-draft invoice can receive the saved company registration number", async t => {
  const server = await setup(t);
  const owner = await server.signIn("draft-owner@example.test");
  const other = await server.signIn("other-draft@example.test");
  const draft = { id: "in_draft", status: "draft", number: null, customer: owner.customer, created: 1_749_000_000,
    custom_fields: [{ name: "Department", value: "Operations" }] };
  const address = { line1: "17 Example Street", line2: "", city: "Pune", state: "Maharashtra", postal_code: "411001", country: "IN" };
  const draftTaxes = [{ type: "in_gst", value: "EXAMPLE-TAX-ID" }];
  const latest = route + "/latest-draft";
  const getLatest = () => server.call(latest, { cookie: owner.cookie });
  assert.deepEqual((await getLatest()).data, { draft: null });
  server.invoices.get(owner.customer).push(draft);
  server.invoices.get(other.customer).push({ ...draft, id: "in_foreign", customer: other.customer });
  server.taxIds.get(owner.customer).push({ ...draftTaxes[0], id: "txi_current", customer: owner.customer });
  const billingSnapshot = { name: "Example Studio", email: "accounts@example.test", address, taxIds: draftTaxes };
  await server.call(route, { cookie: owner.cookie, method: "PATCH", body: {
    name: billingSnapshot.name, email: billingSnapshot.email, address, registrationNumber: "123ABC",
  } });
  assert.deepEqual((await getLatest()).data, { draft: {
    id: draft.id, created: 1_749_000_000_000, registrationNumber: "", savedRegistrationNumber: "123ABC",
    billing: { ...billingSnapshot, registrationNumber: "" },
  } });
  const sync = (invoiceId, expected) => server.call(latest, { cookie: owner.cookie, body: { invoiceId, ...expected } });
  assert.equal((await sync("in_foreign")).status, 409);
  assert.equal((await sync(draft.id, { savedRegistrationNumber: "STALE", draftRegistrationNumber: "" })).status, 409);
  assert.equal((await sync(draft.id, { savedRegistrationNumber: "123ABC", draftRegistrationNumber: "STALE" })).status, 409);
  assert.equal(server.invoiceUpdates.length, 0);
  const expected = { savedRegistrationNumber: "123ABC", draftRegistrationNumber: "" };
  assert.equal((await sync(draft.id, expected)).status, 200);
  assert.deepEqual(server.invoiceUpdates, [{ id: draft.id, details: {
    custom_fields: [{ name: "Department", value: "Operations" }, { name: registration, value: "123ABC" }],
  } }]);
  assert.equal((await sync(draft.id, expected)).status, 200);
  assert.equal((await getLatest()).data.draft.registrationNumber, "123ABC");
  assert.equal(server.invoiceUpdates.length, 1);

  Object.assign(draft, { status: "paid", number: "F4W-1", customer_name: billingSnapshot.name,
    customer_email: billingSnapshot.email, customer_address: address, customer_tax_ids: draftTaxes,
    hosted_invoice_url: "https://invoice.stripe.com/i/fixture", invoice_pdf: "https://pay.stripe.com/invoice/fixture/pdf" });
  await server.call(route, { cookie: owner.cookie, method: "PATCH", body: { name: "Updated Studio", registrationNumber: "123NEW" } });
  server.taxIds.get(owner.customer).length = 0;
  assert.deepEqual((await getLatest()).data, { draft: null, issued: {
    number: "F4W-1", created: 1_749_000_000_000, billing: { ...billingSnapshot, registrationNumber: "123ABC" },
    hostedUrl: "https://invoice.stripe.com/i/fixture", pdfUrl: "https://pay.stripe.com/invoice/fixture/pdf",
  } });
  draft.hosted_invoice_url = "https://invalid.example.test/invoice";
  draft.invoice_pdf = "https://user@pay.stripe.com/invoice/fixture/pdf";
  const unsafe = (await getLatest()).data.issued;
  assert.equal(unsafe.hostedUrl, null);
  assert.equal(unsafe.pdfUrl, null);
  assert.equal((await sync(draft.id)).status, 409);
  assert.equal(server.invoiceUpdates.length, 1);
  assert.equal(draft.custom_fields.at(-1).value, "123ABC");
  server.invoices.get(owner.customer).unshift(server.invoices.get(other.customer)[0]);
  assert.deepEqual((await getLatest()).data, { draft: null });
});
