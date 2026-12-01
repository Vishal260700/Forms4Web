import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";

const appOrigin = "http://127.0.0.1:4173";
const siteOrigin = "https://contact.example.test";

async function setup(t) {
  const application = createApp(loadConfig({ NODE_ENV: "test", DATA_PATH: ":memory:" }));
  const server = application.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await application.stop();
  });
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  let cookie;
  async function call(path, { json, body, method = json || body ? "POST" : "GET", origin = appOrigin, token, key } = {}) {
    const headers = new Headers({ Origin: origin });
    if (cookie && !path.startsWith("/submit")) headers.set("Cookie", cookie);
    if (json) headers.set("Content-Type", "application/json");
    if (token) headers.set("Authorization", "Bearer " + token);
    if (key !== undefined) headers.set("Idempotency-Key", key);
    const response = await fetch(base + path, { method, headers, body: json ? JSON.stringify(json) : body });
    const data = response.headers.get("Content-Type")?.startsWith("application/json") ? await response.json() : await response.text();
    return { response, status: response.status, data };
  }
  const email = "receipts@example.test";
  const challenge = await call("/auth/request", { json: { email } });
  const verified = await call("/auth/verify", { json: { email, code: challenge.data.devCode } });
  assert.equal(verified.status, 200);
  cookie = verified.response.headers.get("Set-Cookie").split(";")[0];
  return { base, call, db: application.store.db, workspaceId: verified.data.workspace.id };
}

test("submission receipts fence concurrent CAPTCHA verification, replay settled work and release a failed claim", { timeout: 5000 }, async t => {
  const { base, call, db } = await setup(t);
  const created = await call("/forms", { json: {
    name: "Protected form", domains: ["contact.example.test"],
    captchaProvider: "hcaptcha", captchaSecret: "mock-secret", captchaSiteKey: "mock-site-key",
  } });
  assert.equal(created.status, 201);
  const path = "/submit/" + created.data.form.accessKey;
  const network = globalThis.fetch;
  const requestStarted = Promise.withResolvers();
  const releaseProvider = Promise.withResolvers();
  const providerTokens = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.startsWith(base)) return network(url, options);
    assert.equal(url, "https://api.hcaptcha.com/siteverify");
    const token = options.body.get("response");
    providerTokens.push(token);
    if (token === "single-use-token") {
      requestStarted.resolve();
      await releaseProvider.promise;
    }
    return Response.json({ success: token !== "invalid-token", hostname: "contact.example.test" });
  });

  const submit = (json, key = "request-123") => call(path, { json, key, origin: siteOrigin });
  const preflight = await call(path, { method: "OPTIONS", origin: siteOrigin });
  assert.match(preflight.response.headers.get("access-control-allow-headers"), /Idempotency-Key/);
  const first = submit({ email: "sender@example.test", message: "Record only once", "h-captcha-response": "single-use-token" });
  const retry = { message: "Record only once", email: "sender@example.test" };
  await Promise.race([requestStarted.promise, first.then(() => assert.fail("Expected the first request to verify CAPTCHA"))]);
  try {
    const pending = await submit(retry);
    assert.equal(pending.status, 409);
    assert.equal(pending.response.headers.get("Retry-After"), "1");
    assert.equal((await submit({ ...retry, message: "A different request" })).status, 409);
  } finally {
    releaseProvider.resolve();
  }
  const accepted = await first;
  assert.equal(accepted.status, 200, JSON.stringify(accepted.data));
  assert.equal((await submit(retry)).data.submissionId, accepted.data.submissionId);
  assert.equal((await submit({ ...retry, "h-captcha-response": "single-use-token" })).data.submissionId, accepted.data.submissionId);
  assert.equal((await submit(retry, "contains space")).status, 400);
  assert.deepEqual(providerTokens, ["single-use-token"]);
  assert.equal(db.prepare("SELECT count FROM usage").get().count, 1);
  assert.equal(db.prepare("SELECT count(*) AS count FROM dispatch_jobs").get().count, 1);
  const receipt = db.prepare("SELECT * FROM submission_receipts").get();
  assert.equal(receipt.claim_token, null);
  assert.notEqual(receipt.key_digest, "request-123");
  assert.doesNotMatch(receipt.request_digest, /sender|Record only once/);

  assert.equal((await submit({ ...retry, "h-captcha-response": "invalid-token" }, "new-request")).status, 400);
  assert.equal((await submit({ ...retry, "h-captcha-response": "valid-token" }, "new-request")).status, 200);
  assert.deepEqual(providerTokens, ["single-use-token", "invalid-token", "valid-token"]);
});

test("receipts bind multipart contents and prevent replay from recreating a manually deleted submission", async t => {
  const { call, db, workspaceId } = await setup(t);
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(workspaceId);
  const created = await call("/forms", { json: { name: "Receipts" } });
  assert.equal(created.status, 201);
  const form = created.data.form;
  const submit = content => {
    const body = new FormData();
    body.append("message", "Attachment receipt");
    body.append("upload", new Blob([content], { type: "text/plain" }), "file.txt");
    return call("/submit/" + form.accessKey, { body, key: "multipart-receipt" });
  };
  const first = await submit("file body");
  assert.equal(first.status, 200, JSON.stringify(first.data));
  assert.equal((await submit("file body")).data.submissionId, first.data.submissionId);
  assert.equal((await submit("other file body")).status, 409);
  const path = `/forms/${form.id}/submissions/${first.data.submissionId}`;
  assert.equal((await call(path, { method: "DELETE" })).status, 200);
  const replay = await submit("file body");
  assert.equal(replay.status, 200);
  assert.equal(replay.data.submissionId, null);
  assert.equal(db.prepare("SELECT count(*) AS count FROM submissions").get().count, 0);
  assert.equal(db.prepare("SELECT count FROM usage").get().count, 1);

  const spam = () => call("/submit/" + form.accessKey, { key: "spam-receipt", json: { message: "Spam", botcheck: "filled" } });
  assert.equal((await spam()).data.submissionId, null);
  assert.equal((await spam()).data.submissionId, null);
  assert.equal(db.prepare("SELECT count FROM spam_usage").get().count, 1);
  assert.equal(db.prepare("SELECT count(*) AS count FROM submissions").get().count, 1);
});

test("expired records stop appearing in dashboard inbox, export, attachment and scoped API reads before cleanup", async t => {
  const { call, db, workspaceId } = await setup(t);
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(workspaceId);
  const created = await call("/forms", { json: { name: "Retention" } });
  assert.equal(created.status, 201);
  const form = created.data.form;
  const body = new FormData();
  body.append("message", "Expired form text");
  body.append("upload", new Blob(["Expired attachment data"], { type: "text/plain" }), "file.txt");
  const submitted = await call("/submit/" + form.accessKey, { body });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
  const id = submitted.data.submissionId;
  const file = db.prepare("SELECT id FROM attachments WHERE submission_id = ?").get(id);
  const key = await call("/workspace/api-keys", { json: { name: "Reader", formId: form.id } });
  assert.equal(key.status, 201);
  const token = key.data.token;
  const formPath = "/forms/" + form.id;
  const submissions = formPath + "/submissions";
  const direct = submissions + "/" + id;
  const attachment = direct + "/attachments/" + file.id;
  assert.equal((await call(attachment)).status, 200);
  assert.equal((await call("/v1" + direct, { token })).status, 200);

  db.prepare("UPDATE submissions SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 5000).toISOString(), id);
  assert.equal((await call("/forms")).data.forms[0].submissionCount, 0);
  assert.equal((await call(formPath)).data.form.submissionCount, 0);
  assert.equal((await call(submissions)).data.total, 0);
  assert.doesNotMatch((await call(submissions + ".csv")).data, /Expired form text/);
  assert.equal((await call(direct)).status, 404);
  assert.equal((await call(attachment)).status, 404);
  assert.equal((await call("/v1/forms", { token })).data.forms[0].submissionCount, 0);
  assert.equal((await call("/v1" + submissions, { token })).data.total, 0);
  assert.equal((await call("/v1" + direct, { token })).status, 404);
  assert.ok(db.prepare("SELECT 1 FROM submissions WHERE id = ?").get(id));
  assert.equal((await call("/dashboard")).data.totalSubmissions, 1);
});
