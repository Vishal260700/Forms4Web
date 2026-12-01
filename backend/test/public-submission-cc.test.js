import assert from "node:assert/strict";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import nodemailer from "nodemailer";
import { loadConfig } from "../src/config.js";
import { createDispatch } from "../src/dispatch.js";
import { createApp } from "../src/server.js";

test("paid forms opt in to verified public CC and recheck copies before sending", async t => {
  const origin = "http://127.0.0.1:4173";
  const application = createApp(loadConfig({ NODE_ENV: "test", APP_ORIGIN: origin, DATA_PATH: ":memory:", RUNTIME_ROLE: "api" }));
  const server = application.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closing = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closing;
    await application.stop();
  });

  let cookie;
  async function call(path, { body, method = body ? "POST" : "GET", idempotencyKey } = {}) {
    const headers = new Headers({ Origin: origin });
    const encodedForm = body instanceof URLSearchParams;
    if (body && !encodedForm) headers.set("Content-Type", "application/json");
    if (cookie && path !== "/submit") headers.set("Cookie", cookie);
    if (idempotencyKey) headers.set("Idempotency-Key", idempotencyKey);
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, headers, body: encodedForm ? body : JSON.stringify(body),
    });
    return { status: response.status, headers: response.headers, data: await response.json() };
  }

  const owner = "public-cc-owner@example.test";
  const savedCc = "saved-copy@example.test";
  const eligible = "eligible-copy@example.test";
  const overflow = "overflow-copy@example.test";
  const revoke = "revoked-copy@example.test";
  const pending = "pending-copy@example.test";
  const challenge = await call("/auth/request", { body: { email: owner } });
  const login = await call("/auth/verify", { body: { email: owner, code: challenge.data.devCode } });
  assert.equal(login.status, 200);
  cookie = login.headers.get("set-cookie").split(";")[0];
  const workspace = login.data.workspace.id;
  assert.equal((await call("/forms", { body: { name: "Free form", allowSubmittedCc: true } })).status, 403);

  const { db, unpack } = application.store;
  db.prepare("UPDATE workspaces SET plan = 'starter' WHERE id = ?").run(workspace);
  const link = db.prepare("INSERT INTO notification_addresses (workspace, email, verified_at) VALUES (?, ?, ?)");
  for (const email of [savedCc, eligible, overflow, revoke]) link.run(workspace, email, Date.now());
  link.run(workspace, pending, null);
  async function createForm(name, allowSubmittedCc) {
    const response = await call("/forms", { body: { name, ccEmails: [savedCc], allowSubmittedCc } });
    assert.equal(response.status, 201);
    return response.data.form;
  }
  async function submit(form, subject, ccemail, idempotencyKey) {
    const response = await call("/submit", { body: { access_key: form.accessKey, subject, message: "Example enquiry", ccemail }, idempotencyKey });
    assert.equal(response.status, 200, JSON.stringify(response.data));
    assert.ok(response.data.submissionId);
    return response.data.submissionId;
  }
  const change = (form, allowSubmittedCc) => call(`/forms/${form.id}`, { method: "PATCH", body: { allowSubmittedCc } });
  const form = await createForm("Public form");
  assert.equal(form.allowSubmittedCc, false);
  const defaultId = await submit(form, "Default routing", eligible, "existing-receipt");
  assert.equal((await change(form, true)).data.form.allowSubmittedCc, true);
  assert.equal(await submit(form, "Default routing", eligible, "existing-receipt"), defaultId);

  const mixed = [pending, "malformed", owner, savedCc, eligible.toUpperCase(), eligible, overflow].join("; ");
  const posted = await call("/submit", { idempotencyKey: "same-request", body: new URLSearchParams({
    access_key: form.accessKey, subject: "Requested copies", message: "Example enquiry", ccemail: mixed,
  }) });
  assert.equal(posted.status, 200);
  const requestedId = posted.data.submissionId;
  assert.equal(await submit(form, "Requested copies", mixed, "same-request"), requestedId);
  await submit(form, "Malformed request", { address: eligible });
  await submit(form, "Unverified at submission", pending);
  await submit(form, "Revoked before delivery", revoke);
  const switchedOff = await createForm("Switch off before delivery", true);
  await submit(switchedOff, "Disabled before delivery", eligible);
  assert.equal((await change(switchedOff, false)).data.form.allowSubmittedCc, false);

  const detail = await call(`/forms/${form.id}/submissions/${requestedId}`);
  assert.deepEqual(detail.data.submission.fields, { subject: "Requested copies", message: "Example enquiry" });
  const columns = await call(`/forms/${form.id}/submissions/export-fields`);
  assert.equal(columns.data.columns.some(column => column.id === "field:ccemail"), false);
  const payload = unpack(db.prepare("SELECT payload FROM dispatch_jobs WHERE submission_id = ? AND kind = 'submission-email'").get(requestedId).payload);
  assert.deepEqual(payload.cc, [savedCc, eligible]);
  assert.deepEqual(payload.submissionCopies, { source: "public", cc: [savedCc, eligible] });
  db.prepare("DELETE FROM notification_addresses WHERE workspace = ? AND email = ?").run(workspace, revoke);
  db.prepare("UPDATE notification_addresses SET verified_at = ? WHERE workspace = ? AND email = ?").run(Date.now(), workspace, pending);

  const sent = [];
  t.mock.method(nodemailer, "createTransport", () => ({ sendMail: async message => { sent.push(message); }, close: () => {} }));
  const worker = createDispatch(loadConfig({
    NODE_ENV: "test", APP_ORIGIN: origin, RUNTIME_ROLE: "delivery", SMTP_HOST: "mock-smtp.example.test",
    SMTP_FROM: "service@example.test", DELIVERY_LANES: "email",
  }), application.runtimeStore);
  try {
    worker.kick();
    for (let attempt = 0; sent.length < 6 && attempt < 100; attempt++) await delay(10);
    assert.equal(sent.length, 6);
    const copiesBySubject = Object.fromEntries(sent.map(message => [message.subject, message.cc]));
    assert.deepEqual(copiesBySubject, {
      "Default routing": [savedCc],
      "Requested copies": [savedCc, eligible],
      "Malformed request": [savedCc],
      "Unverified at submission": [savedCc],
      "Revoked before delivery": [savedCc],
      "Disabled before delivery": [savedCc],
    });
  } finally {
    await worker.stop();
  }
});
