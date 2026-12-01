import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import nodemailer from "nodemailer";
import { loadConfig, plans } from "../src/config.js";
import { createDispatch } from "../src/dispatch.js";
import { codeDigest, digest, month } from "../src/primitives.js";
import { createApp } from "../src/server.js";

const appOrigin = "http://127.0.0.1:4173";
const siteUrl = "https://site.example.test/contact";

async function setup(t, env = {}) {
  const application = createApp(loadConfig({
    NODE_ENV: "test", APP_ORIGIN: appOrigin, DATA_PATH: ":memory:", GLOBAL_ATTACHMENT_STORAGE_BYTES: "250000",
    DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64"), ...env,
  }), { webhookSend: async () => {} });
  const server = application.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closing = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closing;
    await application.stop();
  });
  const serverOrigin = `http://127.0.0.1:${server.address().port}`;
  const base = serverOrigin + "/api";

  async function call(path, { cookie, token, body, method, idempotencyKey, origin = appOrigin, root = false } = {}) {
    const headers = new Headers({ Origin: origin });
    if (cookie) headers.set("Cookie", cookie);
    if (token) headers.set("Authorization", `Bearer ${token}`);
    if (idempotencyKey) headers.set("Idempotency-Key", idempotencyKey);
    if (body !== undefined) headers.set("Content-Type", "application/json");
    const response = await fetch((root ? serverOrigin : base) + path, {
      method: method ?? (body === undefined ? "GET" : "POST"), headers, body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = response.headers.get("content-type")?.includes("application/json");
    return { status: response.status, headers: response.headers, data: json ? await response.json() : await response.arrayBuffer() };
  }

  async function signIn(email) {
    const request = await call("/auth/request", { body: { email } });
    const verify = await call("/auth/verify", { body: { email, code: request.data.devCode } });
    assert.equal(verify.status, 200);
    const cookie = verify.headers.get("set-cookie").split(";")[0];
    return { cookie, workspace: verify.data.workspace.id };
  }

  async function createForm(owner, body) {
    const form = await call("/forms", { cookie: owner.cookie, body });
    assert.equal(form.status, 201, JSON.stringify(form.data));
    return form.data.form;
  }

  async function createKey(owner, body) {
    const key = await call("/workspace/api-keys", { cookie: owner.cookie, body });
    assert.equal(key.status, 201, JSON.stringify(key.data));
    return key.data;
  }

  const { db, pack, unpack } = application.store;
  return { base, call, signIn, createForm, createKey, db, pack, unpack, runtimeStore: application.runtimeStore };
}

test("the root versioned API shares credentials and stored submissions while enforcing its read quota", async t => {
  const { call, signIn, createForm, createKey, db } = await setup(t);
  const owner = await signIn("root-api@example.test");
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(owner.workspace);
  const form = await createForm(owner, { name: "Versioned API fixture" });
  const elsewhere = await createForm(owner, { name: "Outside key scope" });
  const writer = await createKey(owner, { name: "Versioned API server", formId: form.id,
    scopes: ["forms:read", "submissions:read", "submissions:write"] });
  const request = (path, options) => call(path, { token: writer.token, root: true, ...options });
  const unauthorized = await request("/v1/forms", { token: undefined, cookie: owner.cookie });
  assert.equal(unauthorized.status, 401);
  assert.equal(unauthorized.headers.get("cache-control"), "no-store");
  assert.match(unauthorized.headers.get("www-authenticate"), /^Bearer /);
  assert.deepEqual(unauthorized.data.error, { code: "unauthorized", message: "Provide a valid API key." });
  const listing = await request("/v1/forms");
  assert.equal(listing.status, 200);
  assert.deepEqual(listing.data.data.map(item => item.form_id), [form.id]);
  const scoped = await request(`/v1/forms/${elsewhere.id}`);
  assert.equal(scoped.status, 404);
  assert.equal(scoped.data.error.code, "not_found");
  assert.equal((await request("/v1/submissions")).data.error.code, "bad_request");
  assert.equal((await request("/v1/unknown")).data.error.code, "not_found");

  const write = {
    idempotencyKey: "root-api-fixture",
    body: { form_id: form.id, fields: { message: "Synthetic API fixture" }, attachments: [
      { filename: "sample.txt", content: "dGVzdA==", content_type: "text/plain" },
    ] },
  };
  const posted = await request("/v1/submissions", write);
  assert.equal(posted.status, 201);
  const path = `/v1/submissions/${posted.data.data.id}`;
  assert.equal(posted.headers.get("location"), path);
  const replay = await request("/v1/submissions", { ...write, root: false });
  assert.equal(replay.status, 201);
  assert.equal(replay.headers.get("location"), "/api" + path);
  assert.equal(replay.data.data.id, posted.data.data.id);
  const detail = await request(path);
  const [{ id: fileId, downloadUrl }] = detail.data.data.attachments;
  assert.equal(downloadUrl, `${path}/attachments/${fileId}`);
  const file = await request(downloadUrl);
  assert.equal(file.status, 200);
  assert.equal(Buffer.from(file.data).toString(), "test");
  assert.equal((await request(path, { root: false })).data.data.attachments[0].downloadUrl, "/api" + downloadUrl);

  db.prepare("UPDATE usage SET count = ? WHERE workspace = ? AND period = ?").run(plans.pro.submissions, owner.workspace, month());
  const exhausted = await request("/v1/submissions", { body: { form_id: form.id, fields: { message: "Over quota" } } });
  assert.equal(exhausted.status, 400);
  assert.equal(exhausted.data.error.code, "submission_rejected");
  assert.ok(Number(exhausted.headers.get("retry-after")) > 0);
  const legacy = await request("/v1/submissions", { root: false, body: { form_id: form.id, fields: { message: "Over quota" } } });
  assert.equal(legacy.status, 429);
  assert.match(legacy.data.error, /monthly submission limit/);

  const minute = 60_000;
  const hour = 60 * minute;
  const now = Date.now();
  t.mock.method(Date, "now", () => now);
  const limited = db.prepare(`INSERT INTO rate_limits (bucket, starts_at, count) VALUES (?, ?, ?)
    ON CONFLICT (bucket, starts_at) DO UPDATE SET count = excluded.count`);
  const legacyBucket = digest("read-api-key:" + writer.key.id);
  const minuteStart = Math.floor(now / minute) * minute;
  limited.run(legacyBucket, minuteStart, 120);
  const legacyLimited = await request("/v1/forms", { root: false });
  assert.equal(legacyLimited.status, 429);
  assert.equal(typeof legacyLimited.data.error, "string");
  const legacyRetry = Number(legacyLimited.headers.get("retry-after"));
  assert.ok(Number.isInteger(legacyRetry) && legacyRetry >= 1 && legacyRetry <= 60);
  assert.equal((await request("/v1/forms")).status, 200);

  const readBucket = digest("versioned-read-api-key:" + writer.key.id);
  const hourStart = Math.floor(now / hour) * hour;
  limited.run(readBucket, hourStart, 999);
  assert.equal((await request("/v1/forms")).status, 200);
  const readLimited = await request(path);
  assert.equal(readLimited.status, 429);
  assert.equal(readLimited.data.error.code, "rate_limit_exceeded");
  const readRetry = Number(readLimited.headers.get("retry-after"));
  assert.ok(Number.isInteger(readRetry) && readRetry >= 1 && readRetry <= 3600);
  const otherReader = await createKey(owner, { name: "Unaffected reader" });
  assert.equal((await request("/v1/forms", { token: otherReader.token })).status, 200);
  const writeAfterReadLimit = await request("/v1/submissions", { body: { form_id: form.id, fields: { message: "Still at monthly quota" } } });
  assert.equal(writeAfterReadLimit.status, 400);
  assert.equal(writeAfterReadLimit.data.error.code, "submission_rejected");
});

test("key issuance counts active keys and revocation retains metadata without a usable secret", async t => {
  const { call, signIn, createKey, db } = await setup(t);
  const owner = await signIn("key-history-owner@example.test");
  const other = await signIn("key-history-other@example.test");
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id IN (?, ?)").run(owner.workspace, other.workspace);
  const route = "/workspace/api-keys";
  const create = name => call(route, { cookie: owner.cookie, body: { name } });
  const revoke = keyId => call(`${route}/${keyId}`, { cookie: owner.cookie, method: "DELETE" });
  const list = async () => (await call(route, { cookie: owner.cookie })).data;
  const original = await createKey(owner, { name: "First active key" });
  for (let index = 2; index <= 9; index++) assert.equal((await create(`Key ${index}`)).status, 201);
  const concurrent = await Promise.all([create("Last available slot A"), create("Last available slot B")]);
  assert.deepEqual(concurrent.map(response => response.status).sort(), [201, 403]);
  const maximum = await list();
  assert.equal(maximum.limit, 10);
  assert.equal(maximum.keys.length, 10);
  assert.deepEqual(maximum.revokedKeys, []);
  assert.equal((await call(`${route}/${original.key.id}`, { cookie: other.cookie, method: "DELETE" })).status, 404);

  const legacyToken = "f4w_" + randomBytes(32).toString("base64url");
  const legacyId = randomUUID();
  db.prepare(`INSERT INTO read_api_keys (id, workspace, name, secret_digest, prefix, scopes, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(legacyId, owner.workspace, "Above the new limit", digest(legacyToken), legacyToken.slice(0, 13),
    JSON.stringify(["forms:read"]), new Date().toISOString());
  assert.equal((await call("/v1/forms", { token: legacyToken })).status, 200);
  assert.equal((await revoke(original.key.id)).status, 200);
  assert.equal((await revoke(original.key.id)).status, 404);
  assert.equal((await call("/v1/forms", { token: original.token })).status, 401);
  assert.equal((await create("Still at capacity")).status, 403);
  assert.equal((await revoke(legacyId)).status, 200);
  assert.equal((await call("/v1/forms", { token: legacyToken, root: true })).status, 401);
  assert.equal((await create("Replacement key")).status, 201);

  const after = await list();
  assert.equal(after.keys.length, 10);
  assert.deepEqual(new Set(after.revokedKeys.map(key => key.id)), new Set([original.key.id, legacyId]));
  for (const key of after.revokedKeys) {
    assert.ok(Number.isFinite(Date.parse(key.revokedAt)));
    assert.equal(key.token, undefined);
    assert.equal(db.prepare("SELECT secret_digest FROM read_api_keys WHERE id = ?").get(key.id).secret_digest, "revoked:" + key.id);
  }
  assert.equal((await call(route, { cookie: other.cookie })).data.revokedKeys.length, 0);
});

test("flat machine reads page retained submissions and enforce query and key scope", async t => {
  const { call, signIn, createForm, createKey, db, pack } = await setup(t);
  const owner = await signIn("cursor-owner@example.test");
  const outsider = await signIn("cursor-outsider@example.test");
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id IN (?, ?)").run(owner.workspace, outsider.workspace);
  const form = await createForm(owner, { name: "Paged submissions" });
  const another = await createForm(owner, { name: "Another form" });
  const privateForm = await createForm(outsider, { name: "Other workspace" });
  const workspaceKey = await createKey(owner, { name: "Workspace key" });
  const formKey = await createKey(owner, { name: "Form key", formId: form.id });
  const otherKey = await createKey(outsider, { name: "Other workspace key" });
  const writer = await createKey(owner, { name: "Write only", scopes: ["submissions:write"] });

  const tieTime = "2023-01-03T00:00:00.000Z";
  const olderTime = "2023-01-01T00:00:00.000Z";
  const insert = db.prepare(`INSERT INTO submissions (id, form_id, fields, created_at, expires_at, spam_at)
    VALUES (?, ?, ?, ?, ?, ?)`);
  function seed(formId, createdAt, message, { id = randomUUID(), expiresAt = null, spamAt = null } = {}) {
    insert.run(id, formId, pack({ message }), createdAt, expiresAt, spamAt);
    return id;
  }
  const [firstId, secondId] = [randomUUID(), randomUUID()].sort().reverse();
  seed(form.id, tieTime, "First at the same timestamp", { id: firstId });
  seed(form.id, tieTime, "Second at the same timestamp", { id: secondId });
  const olderId = seed(form.id, olderTime, "Older entry retained separately from dashboard history");
  const expiredId = seed(form.id, tieTime, "Expired", { expiresAt: tieTime });
  const spamId = seed(form.id, tieTime, "In spam", { spamAt: tieTime });
  const anotherId = seed(another.id, tieTime, "Other form");
  const privateId = seed(privateForm.id, tieTime, "Other workspace");

  const attachmentId = randomUUID();
  db.prepare(`INSERT INTO attachments (id, submission_id, workspace, file_name, content_type, size, content)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(attachmentId, firstId, owner.workspace, "note.txt", "text/plain", 4, pack("bm90ZQ=="));
  const listUrl = (formId, options = {}) => "/v1/submissions?" + new URLSearchParams({ form_id: formId, ...options });
  const get = (path, key = workspaceKey) => call(path, { token: key.token });
  const getOne = (id, key) => get(`/v1/submissions/${id}`, key);

  const formPage = await get("/v1/forms?limit=1&offset=0", formKey);
  assert.equal(formPage.status, 200);
  assert.equal(formPage.data.total, 1);
  assert.deepEqual(formPage.data.forms.map(({ id }) => id), [form.id]);
  assert.deepEqual(formPage.data.data, [{
    form_id: form.id, form_name: form.name, created_at: form.createdAt, total_count: 3,
  }]);
  assert.deepEqual((await get("/v1/forms?limit=1&offset=1", formKey)).data.data, []);

  const first = await get(listUrl(form.id, { limit: "1" }));
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store");
  assert.equal(first.data.has_more, true);
  assert.equal(typeof first.data.next_cursor, "string");
  assert.deepEqual(first.data.data, [{
    id: firstId, form_id: form.id, submitted_at: tieTime,
    fields: { message: "First at the same timestamp" },
    attachments: [{ id: attachmentId, name: "note.txt", contentType: "text/plain", size: 4,
      downloadUrl: `/api/v1/submissions/${firstId}/attachments/${attachmentId}` }],
  }]);
  assert.deepEqual((await getOne(firstId, formKey)).data, { data: first.data.data[0] });

  const cursor = first.data.next_cursor;
  const tampered = (cursor.startsWith("A") ? "B" : "A") + cursor.slice(1);
  assert.equal((await get(listUrl(form.id, { cursor: tampered }))).status, 400);
  assert.equal((await get(listUrl(form.id, { cursor, from: olderTime }))).status, 400);
  assert.equal((await get(listUrl(another.id, { cursor }))).status, 400);
  assert.equal((await get(listUrl(form.id, { cursor }), formKey)).status, 400);
  const from = "2022-12-31T19:00:00-05:00";
  const bounded = await get(listUrl(form.id, { limit: "1", from, to: tieTime }));
  assert.equal(bounded.status, 200);
  assert.deepEqual(bounded.data.data, first.data.data);
  assert.equal((await get(listUrl(form.id, { from: tieTime, to: olderTime }))).status, 400);

  seed(form.id, "2023-01-04T00:00:00.000Z", "Newer entry added after the first page");
  db.prepare("DELETE FROM submissions WHERE id = ?").run(firstId);
  const rest = await get(listUrl(form.id, { cursor, limit: "100" }));
  assert.equal(rest.status, 200);
  assert.deepEqual(rest.data.data.map(row => row.id), [secondId, olderId]);
  assert.equal(rest.data.has_more, false);
  assert.equal(rest.data.next_cursor, null);
  const boundedRest = await get(listUrl(form.id, { from: olderTime, to: tieTime, cursor: bounded.data.next_cursor }));
  assert.equal(boundedRest.status, 200);
  assert.deepEqual(boundedRest.data, rest.data);

  assert.equal((await get("/v1/submissions")).status, 400);
  assert.equal((await get(listUrl(form.id, { limit: "101" }))).status, 400);
  assert.equal((await get(listUrl(form.id), {})).status, 401);
  assert.equal((await get(listUrl(form.id), writer)).status, 403);
  assert.equal((await get(listUrl(another.id), formKey)).status, 404);
  assert.equal((await get(listUrl(privateForm.id))).status, 404);
  assert.equal((await getOne(anotherId, formKey)).status, 404);
  assert.equal((await getOne(privateId)).status, 404);
  assert.equal((await getOne(secondId, otherKey)).status, 404);
  assert.equal((await getOne(expiredId)).status, 404);
  assert.equal((await getOne(spamId)).status, 404);
  assert.equal((await getOne(secondId, writer)).status, 403);
  assert.equal((await getOne(olderId)).data.data.id, olderId);
  assert.equal((await get(`/v1/forms/${form.id}/submissions/${olderId}`)).data.submission.id, olderId);
  assert.equal((await call(`/workspace/api-keys/${workspaceKey.key.id}`, { cookie: owner.cookie, method: "DELETE" })).status, 200);
  assert.equal((await getOne(olderId)).status, 401);
});

test("machine attachment downloads follow read permissions and retained inbox scope", async t => {
  const { call, signIn, createForm, createKey, db, pack } = await setup(t);
  const owner = await signIn("download-owner@example.test");
  const outsider = await signIn("download-outsider@example.test");
  const setPlan = db.prepare("UPDATE workspaces SET plan = ? WHERE id = ?");
  setPlan.run("pro", owner.workspace);
  setPlan.run("pro", outsider.workspace);
  const form = await createForm(owner, { name: "Attachment inbox" });
  const otherForm = await createForm(owner, { name: "Another inbox" });
  const privateForm = await createForm(outsider, { name: "Another workspace" });
  const workspaceKey = await createKey(owner, { name: "Workspace reports" });
  const formKey = await createKey(owner, { name: "Form reports", formId: form.id, scopes: ["submissions:read"] });
  const writer = await createKey(owner, { name: "Write only", scopes: ["submissions:write"] });
  const older = "2023-01-01T00:00:00.000Z";
  const contents = Buffer.from("<p>Synthetic attachment</p>");
  const seedSubmission = db.prepare(`INSERT INTO submissions (id, form_id, fields, created_at, expires_at, spam_at)
    VALUES (?, ?, ?, ?, ?, ?)`);
  const seedAttachment = db.prepare(`INSERT INTO attachments (id, submission_id, workspace, file_name, content_type, size, content)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);

  function seed(recordForm, options = {}) {
    const submissionId = randomUUID();
    const fileId = randomUUID();
    seedSubmission.run(submissionId, recordForm.id, pack({ message: "Test" }), older, options.expiresAt ?? null, options.spamAt ?? null);
    seedAttachment.run(fileId, submissionId, options.workspace ?? owner.workspace, "../folder\\notice\r\n.html",
      "text/html", contents.length, pack(contents.toString("base64")));
    return { submissionId, fileId, path: `/v1/submissions/${submissionId}/attachments/${fileId}` };
  }

  const retained = seed(form);
  const other = seed(otherForm);
  const expired = seed(form, { expiresAt: older });
  const spam = seed(form, { spamAt: older });
  const outside = seed(privateForm, { workspace: outsider.workspace });
  const inconsistent = seed(form, { workspace: outsider.workspace });
  const get = (path, key = workspaceKey) => call(path, { token: key.token });
  assert.equal((await call(retained.path, { cookie: owner.cookie })).status, 401);
  assert.equal((await get(retained.path, writer)).status, 403);
  assert.equal((await get(other.path, formKey)).status, 404);
  for (const hidden of [expired, spam, outside, inconsistent]) assert.equal((await get(hidden.path)).status, 404);
  assert.equal((await get(`/v1/submissions/${retained.submissionId}/attachments/${other.fileId}`)).status, 404);

  const list = await get(`/v1/forms/${form.id}/submissions`, formKey);
  const entry = list.data.submissions.find(row => row.id === retained.submissionId);
  assert.equal(entry.attachments[0].downloadUrl, "/api" + retained.path);
  const detail = await get(`/v1/forms/${form.id}/submissions/${retained.submissionId}`, formKey);
  assert.deepEqual(detail.data.submission.attachments, entry.attachments);
  const response = await get(entry.attachments[0].downloadUrl.slice("/api".length), formKey);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("content-type"), "application/octet-stream");
  assert.equal(response.headers.get("content-disposition"), 'attachment; filename=".._folder_notice  .html"');
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.equal(response.headers.get("x-content-type-options"), "nosniff");
  assert.equal(response.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.deepEqual(Buffer.from(response.data), contents);
  assert.equal((await get(retained.path)).status, 200);

  setPlan.run("free", owner.workspace);
  assert.equal((await get(retained.path, formKey)).status, 403);
  setPlan.run("pro", owner.workspace);
  assert.equal((await call(`/workspace/api-keys/${formKey.key.id}`, { cookie: owner.cookie, method: "DELETE" })).status, 200);
  assert.equal((await get(retained.path, formKey)).status, 401);
  db.prepare("DELETE FROM attachments WHERE id = ?").run(retained.fileId);
  assert.equal((await get(retained.path)).status, 404);
});

test("machine-only attribution is encrypted, form-scoped, sanitized and retained with the submission", async t => {
  const { call, signIn, createForm, createKey, db, unpack, runtimeStore } = await setup(t, { RUNTIME_ROLE: "api" });
  const owner = await signIn("attribution-owner@example.test");
  const outsider = await signIn("attribution-outsider@example.test");
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id IN (?, ?)").run(owner.workspace, outsider.workspace);
  const form = await createForm(owner, {
    name: "Attribution", domains: ["site.example.test"], notificationLayout: "summary", spamProtectionLevel: "strict",
  });
  const separateForm = await createForm(owner, { name: "Other form" });
  const key = await createKey(owner, { name: "Attribution key", formId: form.id, scopes: ["submissions:read", "submissions:write"] });
  const separateKey = await createKey(owner, { name: "Other form key", formId: separateForm.id });
  const outsiderKey = await createKey(outsider, { name: "Other workspace key" });
  const fields = { message: "Source metadata sample" };
  const metadata = { ip: " 2001:DB8::1 ", user_agent: "Browser <sample>\r\nClient", site_url: siteUrl + "?key=sample-secret#visitor" };
  const expected = { ip_address: "2001:db8::1", user_agent: "Browser <sample>  Client", site_url: siteUrl };
  const send = (body, idempotencyKey) => call("/v1/submissions", {
    token: key.token, idempotencyKey, body: { form_id: form.id, fields, ...body },
  });
  for (const invalid of [
    { ip: "203.0.113.42:443" }, { ip: "fe80::1%eth0" }, { user_agent: "x".repeat(513) },
    { site_url: "https://user:pass@site.example.test/contact" },
  ]) assert.equal((await send({ metadata: { ...metadata, ...invalid } })).status, 400);
  assert.equal((await send({ metadata: { ...metadata, site_url: "https://outside.example.test/contact" } })).status, 403);

  const accepted = await send({ metadata }, "visitor-receipt");
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  const { submissionId } = accepted.data;
  const location = `/api/v1/submissions/${submissionId}`;
  assert.equal(accepted.headers.get("location"), location);
  const encoded = db.prepare("SELECT attribution FROM submissions WHERE id = ?").get(submissionId).attribution;
  assert.match(encoded, /^v1:/);
  assert.deepEqual(unpack(encoded), expected);
  const replay = await send({ metadata: { ...metadata, site_url: siteUrl + "?changed=yes" } }, "visitor-receipt");
  assert.equal(replay.headers.get("location"), location);
  assert.deepEqual(replay.data, accepted.data);
  assert.equal((await send({ metadata: { ...metadata, ip: "203.0.113.42" } }, "visitor-receipt")).status, 409);
  assert.equal((await send({ metadata: { ...metadata, site_url: "https://site.example.test/other" } }, "visitor-receipt")).status, 409);

  const dashboardPath = `/forms/${form.id}/submissions`;
  const publicPath = location.slice("/api".length);
  const read = (path, credential = key) => call(path, { token: credential.token });
  const detail = (await read(publicPath)).data.data;
  assert.deepEqual(accepted.data.data, { id: submissionId, form_id: form.id, submitted_at: detail.submitted_at });
  assert.deepEqual(detail, { id: submissionId, form_id: form.id, submitted_at: detail.submitted_at, fields, attachments: [], ...expected });
  assert.deepEqual((await read(`/v1/submissions?form_id=${form.id}`)).data.data, [detail]);
  assert.deepEqual((await read(`/v1${dashboardPath}`)).data.submissions[0].metadata, expected);
  assert.equal((await read(publicPath, outsiderKey)).status, 404);
  assert.equal((await read(publicPath, separateKey)).status, 404);
  const open = id => call(`${dashboardPath}/${id}`, { cookie: owner.cookie });
  assert.deepEqual((await open(submissionId)).data.submission.metadata, expected);
  assert.equal((await call(`${dashboardPath}/${submissionId}`, { cookie: outsider.cookie })).status, 404);
  assert.equal((await call(dashboardPath, { cookie: owner.cookie })).data.submissions[0].metadata, undefined);
  const csv = await call(dashboardPath + ".csv", { cookie: owner.cookie });
  assert.equal(csv.status, 200);
  assert.doesNotMatch(Buffer.from(csv.data).toString("utf8"), /2001:db8|Browser <sample>|site\.example\.test\/contact/);

  const legacy = await send({ metadata: { site_url: siteUrl } }, "legacy-site-receipt");
  assert.equal(legacy.status, 201);
  const legacyDigest = codeDigest("forms4web-local-receipts", form.id,
    "request:" + JSON.stringify([[['message', fields.message]], [], undefined, false]));
  db.prepare("UPDATE submission_receipts SET request_digest = ? WHERE submission_id = ?").run(legacyDigest, legacy.data.submissionId);
  db.prepare("UPDATE submissions SET attribution = NULL WHERE id = ?").run(legacy.data.submissionId);
  assert.deepEqual((await send({ metadata: { site_url: siteUrl } }, "legacy-site-receipt")).data, legacy.data);
  assert.equal((await open(legacy.data.submissionId)).data.submission.metadata, undefined);

  const browser = await call("/submit", { origin: "https://site.example.test", body: { access_key: form.accessKey, message: "From a browser" } });
  assert.equal(browser.status, 200);
  assert.equal(db.prepare("SELECT attribution FROM submissions WHERE id = ?").get(browser.data.submissionId).attribution, null);
  const spam = await send({ fields: { message: "https://example.test/a ".repeat(5) }, metadata });
  assert.equal(spam.status, 202);
  const spamId = db.prepare("SELECT id FROM submissions WHERE form_id = ? AND spam_at IS NOT NULL").get(form.id).id;
  assert.deepEqual((await open(spamId)).data.submission.metadata, expected);
  assert.equal((await read(`/v1/submissions/${spamId}`)).status, 404);

  const notification = db.prepare("SELECT payload FROM dispatch_jobs WHERE submission_id = ? AND kind = 'submission-email'").get(submissionId);
  assert.equal(unpack(notification.payload).notification.metadata, undefined);
  const sent = [];
  t.mock.method(nodemailer, "createTransport", () => ({ sendMail: async message => { sent.push(message); }, close: () => {} }));
  const worker = createDispatch(loadConfig({ NODE_ENV: "test", APP_ORIGIN: appOrigin, RUNTIME_ROLE: "delivery",
    SMTP_HOST: "mock-smtp.example.test", SMTP_FROM: "service@example.test", DELIVERY_LANES: "email",
  }), runtimeStore);
  try {
    worker.kick();
    for (let attempt = 0; sent.length < 3 && attempt < 100; attempt++) await delay(10);
    assert.equal(sent.length, 3);
    const message = sent.find(email => email.text.includes("Submission source"));
    assert.deepEqual(message.to, ["attribution-owner@example.test"]);
    assert.match(message.text, /IP address: 2001:db8::1/);
    assert.match(message.html, /Browser &lt;sample&gt;  Client/);
    assert.doesNotMatch(message.html, /sample-secret|#visitor/);
    assert.equal(sent.filter(email => email.text.includes("Submission source")).length, 1);
  } finally {
    await worker.stop();
  }
  assert.equal((await call(`${dashboardPath}/${submissionId}`, { method: "DELETE", cookie: owner.cookie })).status, 200);
  assert.equal(db.prepare("SELECT attribution FROM submissions WHERE id = ?").get(submissionId), undefined);
  const deletedReplay = await send({ metadata }, "visitor-receipt");
  assert.equal(deletedReplay.status, 202);
  assert.equal(deletedReplay.headers.get("location"), null);
  assert.equal(deletedReplay.data.submissionId, null);
  assert.equal(deletedReplay.data.data, undefined);
});

test("machine notification overrides remain separate from submitted fields and recheck recipient eligibility at delivery", async t => {
  const { call, signIn, createForm, createKey, db, unpack, runtimeStore } = await setup(t, { RUNTIME_ROLE: "api" });
  const ownerEmail = "notification-owner@example.test";
  const savedCc = "configured-cc@example.test";
  const requestCc = "request-cc@example.test";
  const requestBcc = "request-bcc@example.test";
  const revoked = "later-revoked@example.test";
  const owner = await signIn(ownerEmail);
  const downgraded = await signIn("notification-other@example.test");
  const setPlan = db.prepare("UPDATE workspaces SET plan = ? WHERE id = ?");
  const paths = "/workspace/notification-addresses";

  async function verifyAddress(workspace, email) {
    const { cookie } = workspace;
    const challenge = await call(paths + "/request", { cookie, body: { email } });
    assert.equal(challenge.status, 200, JSON.stringify(challenge.data));
    const verified = await call(paths + "/verify", { cookie, body: { email, code: challenge.data.devCode } });
    assert.equal(verified.status, 200, JSON.stringify(verified.data));
  }
  setPlan.run("pro", owner.workspace);
  setPlan.run("pro", downgraded.workspace);
  for (const address of [savedCc, requestCc, requestBcc, revoked]) await verifyAddress(owner, address);
  for (const address of [savedCc, requestCc, requestBcc]) {
    await verifyAddress(downgraded, address.replace("@", "-downgrade@"));
  }

  const form = await createForm(owner, {
    name: "Notification data", notificationSubject: "Saved subject", notificationSenderName: "Saved sender",
    notificationLayout: "summary", ccEmails: [savedCc],
  });
  const key = await createKey(owner, { name: "Notification sender", scopes: ["submissions:read", "submissions:write"] });
  function submit(options, idempotencyKey, record = form, credential = key) {
    return call("/v1/submissions", {
      token: credential.token, idempotencyKey,
      body: { form_id: record.id, fields: { message: "Normal fields" }, ...options },
    });
  }
  const fields = { subject: "Customer subject", from_name: "Customer name", message: "Original request" };
  const overrides = {
    fields, subject: "Automation subject\r\nNext line", from_name: "Automation sender", preheader: "Preview <new> & ready",
    cc: requestCc.toUpperCase(), bcc: requestBcc, replyto: "visitor@example.test",
  };

  const denied = await submit({ bcc: "unverified@example.test" }, "denied-copy");
  assert.equal(denied.status, 400);
  assert.match(denied.data.error, /verified workspace member or linked address/);
  assert.equal((await submit({ bcc: savedCc })).status, 400);
  assert.equal((await submit({ bcc: "request-bcc-downgrade@example.test" })).status, 400);
  assert.equal((await submit({ from_name: "x".repeat(101) })).status, 400);
  const full = await createForm(owner, { name: "Full notification", recipientEmails: [ownerEmail, savedCc, requestCc, requestBcc], ccEmails: [revoked] });
  const deniedBudget = await submit({ bcc: savedCc }, null, full);
  assert.equal(deniedBudget.status, 400);
  await verifyAddress(owner, "extra-copy@example.test");
  assert.equal((await submit({ bcc: "extra-copy@example.test" }, null, full)).status, 403);
  assert.equal(db.prepare("SELECT count(*) AS total FROM submissions").get().total, 0);

  const accepted = await submit(overrides, "override-email");
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  assert.deepEqual((await submit(overrides, "override-email")).data, accepted.data);
  assert.equal((await submit({ ...overrides, preheader: "Edited" }, "override-email")).status, 409);
  const detail = await call(`/v1/submissions/${accepted.data.submissionId}`, { token: key.token });
  assert.deepEqual(detail.data.data.fields, fields);
  const unchanged = (await call(`/forms/${form.id}`, { cookie: owner.cookie })).data.form;
  assert.equal(unchanged.notificationSubject, "Saved subject");
  assert.equal(unchanged.notificationSenderName, "Saved sender");
  assert.deepEqual(unchanged.ccEmails, [savedCc]);
  assert.deepEqual(unchanged.bccEmails, []);

  const queuedNotification = db.prepare("SELECT payload FROM dispatch_jobs WHERE submission_id = ? AND kind = 'submission-email'");
  const queued = unpack(queuedNotification.get(accepted.data.submissionId).payload);
  assert.deepEqual(queued.submissionCopies, { cc: requestCc, bcc: requestBcc });
  assert.equal(queued.notification.preheader, overrides.preheader);
  assert.deepEqual(queued.notification.fields, fields);

  const oldReceipt = await submit({}, "legacy-receipt");
  assert.equal(oldReceipt.status, 201);
  const legacyDigest = codeDigest("forms4web-local-receipts", form.id,
    "request:" + JSON.stringify([[["message", "Normal fields"]], [], undefined, false]));
  assert.equal(db.prepare("SELECT request_digest FROM submission_receipts WHERE submission_id = ?").get(oldReceipt.data.submissionId).request_digest, legacyDigest);
  assert.deepEqual((await submit({}, "legacy-receipt")).data, oldReceipt.data);
  assert.equal((await submit({ subject: "Revoked copy", bcc: revoked }, "denied-copy")).status, 201);
  assert.equal((await call(paths, { cookie: owner.cookie, method: "DELETE", body: { email: revoked } })).status, 200);

  const downgradedForm = await createForm(downgraded, { name: "Downgraded delivery", ccEmails: ["configured-cc-downgrade@example.test"] });
  const otherKey = await createKey(downgraded, { name: "Downgrade sender", scopes: ["submissions:write"] });
  const downgradeSend = await submit({
    subject: "Downgraded copy", preheader: "Plain text preview",
    cc: "request-cc-downgrade@example.test", bcc: "request-bcc-downgrade@example.test",
  }, null, downgradedForm, otherKey);
  assert.equal(downgradeSend.status, 201);
  setPlan.run("starter", downgraded.workspace);

  const sent = [];
  t.mock.method(nodemailer, "createTransport", () => ({
    sendMail: async message => { sent.push(message); }, close: () => {},
  }));
  const worker = createDispatch(loadConfig({ NODE_ENV: "test", APP_ORIGIN: appOrigin, RUNTIME_ROLE: "delivery",
    SMTP_HOST: "mock-smtp.example.test", SMTP_FROM: "service@example.test", DELIVERY_LANES: "email",
  }), runtimeStore);
  try {
    worker.kick();
    for (let attempt = 0; sent.length < 4 && attempt < 100; attempt++) await delay(10);
    assert.equal(sent.length, 4);
    const message = sent.find(email => email.subject === "Automation subject  Next line");
    assert.ok(message);
    assert.deepEqual(message.from, { name: "Automation sender", address: "service@example.test" });
    assert.deepEqual(message.to, [ownerEmail]);
    assert.deepEqual(message.cc, [savedCc, requestCc]);
    assert.deepEqual(message.bcc, [requestBcc]);
    assert.equal(message.replyTo, "visitor@example.test");
    assert.match(message.text, /^Preview <new> & ready\n\n/);
    assert.match(message.html, /aria-hidden="true"[^>]*>Preview &lt;new&gt; &amp; ready<\/div>/);
    assert.match(message.text, /subject: Customer subject/);
    assert.equal(Object.hasOwn(message, "submissionCopies"), false);
    assert.deepEqual(sent.find(email => email.subject === "Revoked copy").bcc, []);
    assert.deepEqual(sent.find(email => email.subject === "Saved subject").cc, [savedCc]);
    const downgrade = sent.find(email => email.subject === "Downgraded copy");
    assert.deepEqual(downgrade.cc, ["configured-cc-downgrade@example.test", "request-cc-downgrade@example.test"]);
    assert.deepEqual(downgrade.bcc, []);
    assert.match(downgrade.text, /^Plain text preview\n\n/);
  } finally {
    await worker.stop();
  }
});

test("machine writes preserve read defaults, scopes, form policy, dispatch, and quotas", async t => {
  const { call, signIn, createForm, createKey, db } = await setup(t);
  const owner = await signIn("writer@example.test");
  const other = await signIn("other-writer@example.test");
  const setPlan = db.prepare("UPDATE workspaces SET plan = ? WHERE id = ?");
  const paid = setPlan.run("pro", owner.workspace);
  assert.equal(paid.changes, 1);
  const form = await createForm(owner, { name: "Upload intake", domains: ["site.example.test"], spamProtectionLevel: "strict" });
  const sameWorkspace = await createForm(owner, { name: "Separate form" });
  const outside = await createForm(other, { name: "Other workspace" });
  const readKey = await createKey(owner, { name: "Read by default" });
  const writer = await createKey(owner, { name: "One form writer", formId: form.id, scopes: ["submissions:write"] });
  const workspaceWriter = await createKey(owner, { name: "Workspace writer", scopes: ["submissions:write"] });
  assert.deepEqual(readKey.key.scopes, ["forms:read", "submissions:read"]);
  assert.deepEqual(writer.key.scopes, ["submissions:write"]);
  const submit = (body = {}, key = writer) => call("/v1/submissions", {
    token: key.token, body: { form_id: form.id, fields: { message: "A registration" }, metadata: { site_url: siteUrl }, ...body },
  });

  assert.equal((await submit({}, readKey)).status, 403);
  assert.equal((await submit({}, {})).status, 401);
  assert.equal((await call("/v1/forms", { token: writer.token })).status, 403);
  assert.equal((await submit({ form_id: sameWorkspace.id })).status, 404);
  assert.equal((await submit({ form_id: outside.id }, workspaceWriter)).status, 404);
  assert.equal((await submit({ metadata: {} })).status, 403);
  assert.equal((await submit({ metadata: { site_url: "https://another.example.test" } })).status, 403);
  assert.equal((await submit({ fields: { access_key: "unused", message: "Reserved" } })).status, 400);
  assert.equal((await submit({ attachments: [{ filename: "notes.txt", content: ";;;;" }] })).status, 400);

  const setupIntegration = await call(`/forms/${form.id}/integrations`, { cookie: owner.cookie, body: {
    name: "Delivery test", format: "json", url: "https://delivery.example.test/webhook",
  } });
  assert.equal(setupIntegration.status, 201);
  const contents = Buffer.alloc(144_000, "a");
  const added = await submit({ attachments: [{ filename: "notes.txt", content_type: "text/plain", content: contents.toString("base64") }] });
  assert.equal(added.status, 201, JSON.stringify(added.data));
  const path = `/forms/${form.id}/submissions/${added.data.submissionId}`;
  const detail = await call(`/v1${path}`, { token: readKey.token });
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.data.submission.fields, { message: "A registration" });
  const listings = await call(`/v1/forms/${form.id}/submissions?from=2020-01-01T00:00:00Z`, { token: readKey.token });
  assert.equal(listings.status, 200);
  assert.deepEqual(listings.data.submissions.map(({ id, fields }) => [id, fields]), [
    [added.data.submissionId, { message: "A registration" }],
  ]);
  const [attachment] = detail.data.submission.attachments;
  const downloaded = await call(`${path}/attachments/${attachment.id}`, { cookie: owner.cookie });
  assert.equal(downloaded.status, 200);
  assert.deepEqual(Buffer.from(downloaded.data), contents);
  assert.equal(db.prepare("SELECT fields FROM submissions WHERE id = ?").get(added.data.submissionId).fields.startsWith("v1:"), true);
  assert.deepEqual(db.prepare("SELECT kind FROM dispatch_jobs WHERE submission_id = ? ORDER BY kind").all(added.data.submissionId)
    .map(row => row.kind), ["submission-email", "webhook"]);
  assert.equal((await submit({ attachments: [{ filename: "second.txt", content: contents.toString("base64") }] })).status, 503);

  const spam = await submit({ fields: { message: Array(5).fill("https://link.example.test").join(" ") } });
  assert.equal(spam.status, 202);
  assert.equal(spam.data.submissionId, null);
  assert.equal(spam.headers.get("location"), null);
  assert.equal(spam.data.data, undefined);
  assert.equal((await call(`/forms/${form.id}/submissions?folder=spam`, { cookie: owner.cookie })).data.total, 1);
  assert.equal((await call("/me", { cookie: owner.cookie })).data.workspace.submissionsUsed, 1);
  assert.equal((await call("/submit", { origin: "https://site.example.test", body: { access_key: form.accessKey, message: "Browser request" } })).status, 200);

  db.prepare("UPDATE usage SET count = ? WHERE workspace = ? AND period = ?").run(plans.pro.submissions, owner.workspace, month());
  assert.equal((await submit()).status, 429);
  setPlan.run("free", owner.workspace);
  assert.equal((await submit()).status, 403);
  setPlan.run("pro", owner.workspace);
  assert.equal((await call(`/workspace/api-keys/${writer.key.id}`, { cookie: owner.cookie, method: "DELETE" })).status, 200);
  assert.equal((await submit()).status, 401);
});

test("machine notifications link each stored file and still attach files within the SMTP limit", async t => {
  const { call, signIn, createForm, createKey, db, runtimeStore } = await setup(t, { RUNTIME_ROLE: "api" });
  const owner = await signIn("attachment-mail-owner@example.test");
  const outsider = await signIn("attachment-mail-outsider@example.test");
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(owner.workspace);
  const preset = await createForm(owner, { name: "Styled file mail", notificationLayout: "modern" });
  const plain = await createForm(owner, { name: "Plain file mail", notificationLayout: "plain" });
  const key = await createKey(owner, { name: "File mail writer", scopes: ["submissions:write"] });

  async function submit(form, files) {
    const result = await call("/v1/submissions", { token: key.token, body: {
      form_id: form.id, fields: { message: "Files from an integration" },
      attachments: Object.entries(files).map(([filename, bytes]) => ({ filename, content: bytes.toString("base64") })),
    } });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    const path = `/forms/${form.id}/submissions/${result.data.submissionId}`;
    const detail = await call(path, { cookie: owner.cookie });
    assert.equal(detail.status, 200);
    return {
      id: result.data.submissionId,
      files: Object.fromEntries(detail.data.submission.attachments.map(file => [file.name, {
        id: file.id, inboxPath: `${path}/attachments/${file.id}`,
        managerPath: `/workspace/files/${file.id}`,
        emailUrl: `${appOrigin}/app/files/${file.id}?${new URLSearchParams({ workspace: owner.workspace })}`,
      }])),
    };
  }

  const smallFiles = { "report <sample> & notes.txt": Buffer.from("First file"), "checklist.txt": Buffer.from("Second file") };
  const largeFile = Buffer.alloc(50_000, "a");
  const small = await submit(preset, smallFiles);
  const large = await submit(plain, { "large.txt": largeFile });
  const sent = [];
  t.mock.method(nodemailer, "createTransport", () => ({ sendMail: async message => { sent.push(message); }, close: () => {} }));
  const worker = createDispatch(loadConfig({ NODE_ENV: "test", APP_ORIGIN: appOrigin, RUNTIME_ROLE: "delivery",
    SMTP_HOST: "mock-smtp.example.test", SMTP_FROM: "service@example.test", DELIVERY_LANES: "email", SMTP_MESSAGE_MAX_BYTES: "60000",
  }), runtimeStore);
  try {
    worker.kick();
    for (let attempt = 0; sent.length < 2 && attempt < 100; attempt++) await delay(10);
    assert.equal(sent.length, 2);
    const styled = sent.find(email => email.text.includes("Styled file mail"));
    assert.match(styled.html, /Attachments<\/h2>/);
    assert.deepEqual(Object.fromEntries(styled.attachments.map(file => [file.filename, file.content])), smallFiles);
    for (const [name, { emailUrl, managerPath }] of Object.entries(small.files)) {
      const title = name === "checklist.txt" ? name : "report &lt;sample&gt; &amp; notes.txt";
      assert.ok(styled.text.includes(name + "\n" + emailUrl));
      assert.ok(styled.html.includes(`href="${emailUrl}">${title}</a>`));
      assert.equal((await call(managerPath)).status, 401);
      assert.equal((await call(managerPath, { cookie: outsider.cookie })).status, 404);
      assert.deepEqual(Buffer.from((await call(`${managerPath}/download`, { cookie: owner.cookie })).data), smallFiles[name]);
    }

    const fallback = sent.find(email => email.text.includes("Plain file mail"));
    const largeFileRecord = large.files["large.txt"];
    const download = `${largeFileRecord.managerPath}/download`;
    assert.ok(fallback.text.includes(`large.txt\n${largeFileRecord.emailUrl}`));
    assert.equal(fallback.html, undefined);
    assert.deepEqual(fallback.attachments, []);
    db.prepare("UPDATE submissions SET created_at = ? WHERE id = ?").run("2000-01-01T00:00:00.000Z", large.id);
    assert.equal((await call(largeFileRecord.inboxPath, { cookie: owner.cookie })).status, 404);
    const metadata = await call(largeFileRecord.managerPath, { cookie: owner.cookie });
    assert.equal(metadata.data.file.id, largeFileRecord.id);
    assert.equal(metadata.data.file.canOpenSubmission, false);
    assert.deepEqual(Buffer.from((await call(download, { cookie: owner.cookie })).data), largeFile);
    db.prepare("UPDATE submissions SET expires_at = ? WHERE id = ?").run("2000-01-01T00:00:00.000Z", large.id);
    assert.equal((await call(largeFileRecord.managerPath, { cookie: owner.cookie })).status, 404);
    assert.equal((await call(download, { cookie: owner.cookie })).status, 404);
  } finally {
    await worker.stop();
  }
});

test("machine attachments allow ten files within the decoded size and storage limits", async t => {
  const { base, call, signIn, createForm, createKey, db } = await setup(t, { GLOBAL_ATTACHMENT_STORAGE_BYTES: "5100000" });
  const owner = await signIn("machine-file-limits@example.test");
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(owner.workspace);
  const form = await createForm(owner, { name: "Machine and browser files" });
  const { token } = await createKey(owner, { name: "File submission key", formId: form.id, scopes: ["submissions:read", "submissions:write"] });
  const submit = attachments => call("/v1/submissions", {
    token, body: { form_id: form.id, fields: { message: "File limits" }, attachments },
  });
  const attachments = Array.from({ length: 10 }, (_, index) => ({
    filename: `file-${index}.txt`, content_type: "text/plain", content: Buffer.alloc(500_000, 97 + index).toString("base64"),
  }));
  const accepted = await submit(attachments);
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  const detail = await call(`/v1/submissions/${accepted.data.submissionId}`, { token });
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.data.data.attachments.map(({ name, contentType, size }) => ({ name, contentType, size })),
    attachments.map(({ filename, content_type }) => ({ name: filename, contentType: content_type, size: 500_000 })));
  assert.equal((await submit(Array.from({ length: 11 }, (_, index) => ({ filename: `extra-${index}.txt`, content: "eA==" })))).status, 400);
  assert.equal((await submit([{ ...attachments[0], content: Buffer.alloc(500_001).toString("base64") }, ...attachments.slice(1)])).status, 413);
  assert.equal((await submit([{ filename: "remaining-quota.txt", content: Buffer.alloc(100_001).toString("base64") }])).status, 503);

  async function browserSubmit(count) {
    const body = new FormData();
    body.set("access_key", form.accessKey);
    body.set("message", "Browser file limits");
    for (let index = 0; index < count; index++) body.append("attachment", new Blob(["a"]), `browser-${index}.txt`);
    const response = await fetch(base + "/submit", { method: "POST", body });
    return { status: response.status, data: await response.json() };
  }
  const browserRejected = await browserSubmit(3);
  assert.equal(browserRejected.status, 413);
  assert.match(browserRejected.data.error, /attachment limits/);
  assert.equal((await browserSubmit(2)).status, 200);
  assert.equal((await call("/me", { cookie: owner.cookie })).data.workspace.submissionsUsed, 2);
});

test("machine writes verify the configured CAPTCHA and respect revocation during verification", async t => {
  const { base, call, signIn, createForm, createKey, db } = await setup(t);
  const owner = await signIn("challenge-writer@example.test");
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(owner.workspace);
  const form = await createForm(owner, { name: "Challenged form", domains: ["site.example.test"],
    captchaProvider: "hcaptcha", captchaSecret: "test-secret", captchaSiteKey: "test-public-key" });
  const writer = await createKey(owner, { name: "Writer with verification", scopes: ["submissions:write"] });
  let verification = 0;
  const network = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (url.startsWith(base + "/")) return network(url, options);
    assert.equal(url, "https://api.hcaptcha.com/siteverify");
    assert.equal(options.body.get("response"), "mock-challenge");
    verification++;
    if (verification === 2) db.prepare("DELETE FROM read_api_keys WHERE id = ?").run(writer.key.id);
    return Response.json({ success: true, hostname: "site.example.test" });
  });
  const submit = captcha_token => call("/v1/submissions", { token: writer.token, body: {
    form_id: form.id, fields: { message: "New enquiry" }, metadata: { site_url: siteUrl }, captcha_token,
  } });
  assert.equal((await submit()).status, 400);
  assert.equal(verification, 0);
  assert.equal((await submit("mock-challenge")).status, 201);
  assert.equal((await submit("mock-challenge")).status, 401);
  assert.equal((await call(`/forms/${form.id}/submissions`, { cookie: owner.cookie })).data.total, 1);
});

test("an explicitly scoped server key can submit to a protected form while public and regular writes keep browser checks", async t => {
  const { base, call, signIn, createForm, createKey, db } = await setup(t);
  const network = globalThis.fetch;
  t.mock.method(globalThis, "fetch", (url, options) => {
    assert.ok(url.startsWith(base + "/"), "This test should never contact a CAPTCHA provider");
    return network(url, options);
  });
  const owner = await signIn("trusted-server@example.test");
  const setPlan = db.prepare("UPDATE workspaces SET plan = ? WHERE id = ?");
  setPlan.run("pro", owner.workspace);
  const form = await createForm(owner, { name: "Server integration", domains: ["site.example.test"], spamProtectionLevel: "strict",
    captchaProvider: "hcaptcha", captchaSecret: "test-secret", captchaSiteKey: "test-public-key" });
  const other = await createForm(owner, { name: "Unrelated form" });
  const create = body => call("/workspace/api-keys", { cookie: owner.cookie, body });
  assert.equal((await create({ name: "Workspace server", scopes: ["submissions:write", "submissions:server"] })).status, 400);
  assert.equal((await create({ name: "Read server", formId: form.id, scopes: ["submissions:read", "submissions:server"] })).status, 400);
  const writer = await createKey(owner, { name: "Regular key", formId: form.id, scopes: ["submissions:write"] });
  const server = await createKey(owner, { name: "Server key", formId: form.id, scopes: ["submissions:write", "submissions:server"] });
  const submit = (key, changes, idempotencyKey) => call("/v1/submissions", { token: key.token, idempotencyKey,
    body: { form_id: form.id, fields: { message: "Submitted from our server" }, ...changes } });

  assert.equal((await submit(writer)).status, 403);
  assert.equal((await submit(writer, { metadata: { site_url: siteUrl } })).status, 400);
  const fromBrowser = (origin) => call("/submit", { token: server.token, origin, body: { access_key: form.accessKey, message: "Public request" } });
  assert.equal((await fromBrowser("https://different.example.test")).status, 403);
  assert.equal((await fromBrowser("https://site.example.test")).status, 400);
  assert.equal((await submit(server, { form_id: other.id })).status, 404);

  const accepted = await submit(server, {}, "trusted-retry");
  assert.equal(accepted.status, 201, JSON.stringify(accepted.data));
  assert.equal((await submit(server, {}, "trusted-retry")).data.submissionId, accepted.data.submissionId);
  const spam = await submit(server, { fields: { message: Array.from({ length: 5 }, (_, index) => `https://example.test/${index}`).join(" ") } });
  assert.equal(spam.status, 202);
  assert.equal(spam.data.submissionId, null);
  assert.equal((await call(`/forms/${form.id}/submissions?folder=spam`, { cookie: owner.cookie })).data.total, 1);
  assert.equal((await call("/me", { cookie: owner.cookie })).data.workspace.submissionsUsed, 1);

  assert.equal((await call(`/forms/${form.id}`, { cookie: owner.cookie, method: "PATCH", body: { active: false } })).status, 200);
  assert.equal((await submit(server)).status, 404);
  assert.equal((await call(`/forms/${form.id}`, { cookie: owner.cookie, method: "PATCH", body: { active: true } })).status, 200);
  db.prepare("UPDATE usage SET count = ? WHERE workspace = ? AND period = ?").run(plans.pro.submissions, owner.workspace, month());
  assert.equal((await submit(server)).status, 429);
  setPlan.run("starter", owner.workspace);
  assert.equal((await submit(server)).status, 403);
  setPlan.run("pro", owner.workspace);
  assert.equal((await call(`/workspace/api-keys/${server.key.id}`, { method: "DELETE", cookie: owner.cookie })).status, 200);
  assert.equal((await submit(server)).status, 401);
});
