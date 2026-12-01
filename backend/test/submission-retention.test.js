import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { day, loadConfig } from "../src/config.js";
import { createMaintenance } from "../src/maintenance.js";
import { createApp } from "../src/server.js";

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

  const base = `http://127.0.0.1:${server.address().port}/api`;
  let cookie;
  async function call(path, { json, method = json ? "POST" : "GET", key } = {}) {
    const headers = new Headers();
    if (cookie && !path.startsWith("/submit")) headers.set("Cookie", cookie);
    if (json) headers.set("Content-Type", "application/json");
    if (key) headers.set("Idempotency-Key", key);
    const response = await fetch(base + path, { method, headers, body: json ? JSON.stringify(json) : undefined });
    const isJson = response.headers.get("Content-Type")?.includes("application/json");
    return { response, status: response.status, data: isJson ? await response.json() : await response.text() };
  }

  const email = "retention@example.test";
  const challenge = await call("/auth/request", { json: { email } });
  const verified = await call("/auth/verify", { json: { email, code: challenge.data.devCode } });
  assert.equal(verified.status, 200);
  cookie = verified.response.headers.get("Set-Cookie").split(";")[0];

  const { db } = application.store;
  const workspaceId = verified.data.workspace.id;
  const setPlan = plan => db.prepare("UPDATE workspaces SET plan = ? WHERE id = ?").run(plan, workspaceId);
  const row = id => db.prepare("SELECT * FROM submissions WHERE id = ?").get(id);
  const createForm = async (settings = {}) => {
    const result = await call("/forms", { json: { name: "Retention form", ...settings } });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    return result.data.form;
  };
  const submit = (form, message, key) => call(`/submit/${form.accessKey}`, { json: { message }, key });
  return { call, createForm, db, row, pack: application.store.pack, runtimeStore: application.runtimeStore, setPlan, submit, workspaceId };
}

function storedDays(row) {
  return (Date.parse(row.expires_at) - Date.parse(row.created_at)) / day;
}

test("all plans default to three years of storage for new forms and support matching plan history", async t => {
  const { call, createForm, row, setPlan, submit } = await setup(t);
  for (const [plan, history, indefinite] of [
    ["free", 30, false], ["starter", 90, false], ["pro", 365, true], ["business", 365, true],
  ]) {
    setPlan(plan);
    const { workspace } = (await call("/me")).data;
    assert.equal(workspace.retentionDays, history);
    assert.equal(workspace.submissionHistoryDays, history);
    assert.equal(workspace.retentionMaxDays, 1095);
    assert.equal(workspace.canRetainIndefinitely, indefinite);

    const form = await createForm();
    const path = `/forms/${form.id}`;
    assert.equal(form.retentionDays, 1095);
    const accepted = await submit(form, `${plan} default`);
    assert.equal(accepted.status, 200);
    const previous = row(accepted.data.submissionId);
    assert.equal(storedDays(previous), 1095);

    const changed = await call(path, { method: "PATCH", json: { retentionDays: null } });
    assert.equal(changed.status, 200);
    assert.equal(changed.data.form.retentionDays, null);
    const matched = await submit(form, `${plan} matches history`);
    assert.equal(matched.status, 200);
    assert.equal(storedDays(row(matched.data.submissionId)), history);
    assert.equal(row(previous.id).expires_at, previous.expires_at);
    for (const retentionDays of [0, 1.5, 1096, "365"]) {
      assert.equal((await call(path, { method: "PATCH", json: { retentionDays } })).status, 400);
    }
  }
});

test("a free submission outside dashboard history stays stored and becomes visible after upgrading", async t => {
  const { call, createForm, db, row, runtimeStore, setPlan, submit } = await setup(t);
  const olderForm = await createForm({ retentionDays: null });
  const legacy = await submit(olderForm, "Matches plan history");
  assert.equal(legacy.status, 200);
  assert.equal(storedDays(row(legacy.data.submissionId)), 30);

  const form = await createForm();
  const accepted = await submit(form, "Older retained inquiry");
  assert.equal(accepted.status, 200);
  const { submissionId } = accepted.data;
  const path = `/forms/${form.id}/submissions`;
  const entry = row(submissionId);
  const offset = 45 * day;
  const createdAt = new Date(Date.parse(entry.created_at) - offset).toISOString();
  const expiresAt = new Date(Date.parse(entry.expires_at) - offset).toISOString();
  db.prepare("UPDATE submissions SET created_at = ?, expires_at = ? WHERE id = ?").run(createdAt, expiresAt, submissionId);

  const maintenance = createMaintenance(runtimeStore, { enabled: false, expire: () => ({ more: false }) });
  await maintenance.run();
  assert.equal(row(submissionId).expires_at, expiresAt);
  assert.equal((await call(`${path}/${submissionId}`)).status, 404);
  assert.deepEqual((await call(path)).data.submissions, []);
  assert.doesNotMatch((await call(path + ".csv")).data, /Older retained inquiry/);

  setPlan("pro");
  assert.equal((await call(`${path}/${submissionId}`)).status, 200);
  assert.deepEqual((await call(path)).data.submissions.map(entry => entry.id), [submissionId]);
  assert.match((await call(path + ".csv")).data, /Older retained inquiry/);
  assert.equal(row(submissionId).expires_at, expiresAt);
});

test("indefinite storage resumes after upgrading and submission receipts still expire", async t => {
  const { call, createForm, db, row, runtimeStore, setPlan, submit } = await setup(t);
  for (const plan of ["free", "starter"]) {
    setPlan(plan);
    const denied = await call("/forms", { json: { name: "Retention form", retentionDays: "forever" } });
    assert.equal(denied.status, 403);
  }
  setPlan("pro");
  const form = await createForm({ retentionDays: "forever" });
  const path = `/forms/${form.id}`;
  const first = await submit(form, "Persistent reception", "forever-request");
  assert.equal(first.status, 200, JSON.stringify(first.data));
  const original = row(first.data.submissionId);
  assert.equal(original.expires_at, null);
  const retry = await submit(form, "Persistent reception", "forever-request");
  assert.equal(retry.data.submissionId, original.id);
  const receipt = db.prepare("SELECT expires_at FROM submission_receipts WHERE submission_id = ?").get(original.id);
  assert.ok(Number.isFinite(receipt.expires_at));
  assert.ok(receipt.expires_at >= Date.parse(original.created_at) + day);
  assert.ok(receipt.expires_at <= Date.now() + day);

  setPlan("free");
  const renamed = await call(path, { method: "PATCH", json: { name: "Renamed form" } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.form.retentionDays, "forever");
  const fallback = await submit(form, "Finite reception");
  const finite = row(fallback.data.submissionId);
  assert.equal(storedDays(finite), 30);

  setPlan("business");
  const resumed = await submit(form, "Persistent again");
  assert.equal(row(resumed.data.submissionId).expires_at, null);
  assert.equal(row(finite.id).expires_at, finite.expires_at);

  const dispatch = { enabled: false, expire: () => ({ more: false }) };
  const cleanup = createMaintenance(runtimeStore, dispatch, { clock: () => Date.parse(finite.expires_at) });
  await cleanup.run();
  assert.equal(db.prepare("SELECT count(*) AS count FROM submission_receipts").get().count, 0);
  assert.equal(row(original.id).expires_at, null);
  assert.equal(row(resumed.data.submissionId).expires_at, null);
  assert.equal(row(finite.id), undefined);
});

test("form managers can review and apply a saved retention policy to live submissions", async t => {
  const { call, createForm, db, row, pack, runtimeStore, setPlan, submit, workspaceId } = await setup(t);
  setPlan("pro");
  const form = await createForm({ retentionDays: 90 });
  const other = await createForm({ retentionDays: 90 });
  const formPath = `/forms/${form.id}`;
  const path = formPath + "/retention";
  const asOf = Date.now();
  const date = relative => new Date(asOf + relative * day).toISOString();
  const recent = (await submit(form, "Recent")).data.submissionId;
  const older = (await submit(form, "Older")).data.submissionId;
  const expired = (await submit(form, "Already expired")).data.submissionId;
  const elsewhere = (await submit(other, "Other form")).data.submissionId;
  await call(`/submit/${form.accessKey}`, { json: { message: "Bot", botcheck: "yes" } });
  const quarantined = db.prepare("SELECT id, expires_at FROM submissions WHERE form_id = ? AND delivery_status = 'quarantined'").get(form.id);
  const setAge = db.prepare("UPDATE submissions SET created_at = ?, expires_at = ? WHERE id = ?");
  setAge.run(date(-12), date(78), older);
  setAge.run(date(-100), date(-10), expired);
  const addAttachment = submissionId => {
    const attachmentId = randomUUID();
    db.prepare(`INSERT INTO attachments (id, submission_id, workspace, file_name, content_type, size, content)
      VALUES (?, ?, ?, 'test.txt', 'text/plain', 4, ?)`)
      .run(attachmentId, submissionId, workspaceId, pack(Buffer.from("test").toString("base64")));
    return attachmentId;
  };
  const attachmentId = addAttachment(older);
  addAttachment(recent);

  const update = await call(formPath, { method: "PATCH", json: { retentionDays: 7 } });
  assert.equal(update.status, 200);
  assert.equal(row(older).expires_at, date(78));
  const previous = await call(formPath + "/submissions/" + older);
  assert.equal(previous.status, 200);
  assert.equal(previous.data.submission.availableUntil, date(78));
  const preview = await call(path);
  assert.deepEqual(preview.data, { days: 7, affected: 2, expiring: 1, expiringAttachments: 1 });
  assert.equal((await call(path, { json: { days: 30, expiring: 1 } })).status, 409);
  assert.equal((await call(path, { json: { days: 7, expiring: 0 } })).status, 409);
  const addedLater = addAttachment(older);
  const stalePreview = await call(path, { json: { days: 7, expiring: 1, expiringAttachments: 1 } });
  assert.equal(stalePreview.status, 409);
  assert.match(stalePreview.data.error, /More attachments would expire/);
  assert.equal((await call(path)).data.expiringAttachments, 2);
  assert.equal(row(older).expires_at, date(78));

  const applied = await call(path, { json: { days: 7, expiring: 1, expiringAttachments: 2 } });
  assert.deepEqual(applied.data, { updated: 2, expiring: 1 });
  assert.equal(storedDays(row(recent)), 7);
  assert.equal(row(older).expires_at, date(-5));
  assert.equal(row(quarantined.id).expires_at, quarantined.expires_at);
  assert.equal(storedDays(row(elsewhere)), 90);
  assert.equal((await call(formPath + "/submissions/" + older)).status, 404);
  assert.equal((await call(`/workspace/files/${attachmentId}/preview`)).status, 404);
  assert.deepEqual((await call(path, { json: { days: 7, expiring: 1 } })).data, { updated: 0, expiring: 0 });

  assert.equal((await call(formPath, { method: "PATCH", json: { retentionDays: "forever" } })).status, 200);
  assert.deepEqual((await call(path)).data, { days: null, affected: 1, expiring: 0, expiringAttachments: 0 });
  assert.deepEqual((await call(path, { json: { days: null, expiring: 0 } })).data, { updated: 1, expiring: 0 });
  assert.equal(row(recent).expires_at, null);
  assert.equal((await call(formPath + "/submissions/" + recent)).data.submission.availableUntil, null);
  assert.equal(row(older).expires_at, date(-5));
  assert.equal(row(expired).expires_at, date(-10));
  const cleanup = createMaintenance(runtimeStore, { enabled: false, expire: () => ({ more: false }) });
  await cleanup.run();
  assert.equal(row(older), undefined);
  assert.equal(row(expired), undefined);
  assert.equal(db.prepare("SELECT id FROM attachments WHERE id = ?").get(attachmentId), undefined);
  assert.equal(db.prepare("SELECT id FROM attachments WHERE id = ?").get(addedLater), undefined);
});

test("quarantine holds submissions for 30 days and restore applies current inbox retention", async t => {
  const { call, createForm, db, row, setPlan } = await setup(t);
  setPlan("pro");
  const form = await createForm({ retentionDays: "forever" });
  const path = `/forms/${form.id}/submissions`;
  const move = (id, folder) => call(`${path}/${id}`, { method: "PATCH", json: { folder } });
  const quarantined = async () => {
    const result = await call(`/submit/${form.accessKey}`, { json: { message: "Flagged entry", botcheck: "filled" } });
    assert.equal(result.status, 200);
    assert.equal(result.data.submissionId, null);
    const submission = db.prepare("SELECT * FROM submissions WHERE form_id = ? AND delivery_status = 'quarantined'").get(form.id);
    assert.equal(storedDays(submission), 30);
    return submission.id;
  };
  const indefinite = await quarantined();
  assert.equal((await call(`${path}/${indefinite}`)).data.submission.availableUntil, row(indefinite).expires_at);
  const restored = await move(indefinite, "inbox");
  assert.equal(restored.data.submission.deliveryStatus, "restored");
  assert.equal(restored.data.submission.availableUntil, null);
  assert.equal(row(indefinite).expires_at, null);

  const fallback = await quarantined();
  setPlan("starter");
  assert.equal((await move(fallback, "inbox")).status, 200);
  assert.equal(storedDays(row(fallback)), 90);

  const finite = await quarantined();
  assert.equal((await call(`/forms/${form.id}`, { method: "PATCH", json: { retentionDays: 1095 } })).status, 200);
  assert.equal((await move(finite, "inbox")).status, 200);
  assert.equal(storedDays(row(finite)), 1095);
  setPlan("free");
  const marked = await move(indefinite, "spam");
  assert.equal(marked.status, 200);
  assert.equal(marked.data.submission.availableUntil, new Date(Date.parse(row(indefinite).spam_at) + 7 * day).toISOString());
  assert.equal((await move(indefinite, "inbox")).status, 200);
  assert.equal(row(indefinite).expires_at, null);
});
