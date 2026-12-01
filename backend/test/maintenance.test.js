import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import express from "express";
import { purgeAccountDeletions } from "../src/account-security.js";
import { expiredInvitationRetention } from "../src/config.js";
import { createMaintenance } from "../src/maintenance.js";
import { createOperations } from "../src/operations.js";
import { runtimeSqliteStore } from "../src/runtime-store.js";
import { openStore } from "../src/store.js";

const idleDispatch = { enabled: false, expire: () => ({ more: false }) };
const fixedTime = Date.parse("2026-10-01T00:00:00.000Z");

test("cleanup bounds independent expiry batches and reports progress", async t => {
  const store = openStore(":memory:");
  const { db } = store;
  t.after(() => db.close());
  db.exec(`
    INSERT INTO workspaces (id, name, created_at) VALUES ('workspace', 'Forms', '2026-01-01');
    INSERT INTO forms (id, workspace, access_key, name, recipient_email, settings, created_at)
      VALUES ('form', 'workspace', 'key', 'Form', 'owner@example.test', '{}', '2026-01-01');
    INSERT INTO submissions (id, form_id, fields, created_at, expires_at)
      VALUES ('live', 'form', '{}', '2026-09-30', '2026-10-30T00:00:00.000Z');
  `);
  const insertCode = db.prepare("INSERT INTO codes (email, digest, expires_at) VALUES (?, 'digest', ?)");
  const insertReceipt = db.prepare(`
    INSERT INTO submission_receipts (form_id, key_digest, request_digest, expires_at)
      VALUES ('form', ?, 'digest', ?)
  `);
  const insertSubmission = db.prepare(`
    INSERT INTO submissions (id, form_id, fields, created_at, expires_at)
      VALUES (?, 'form', '{}', '2026-09-01', ?)
  `);
  const expires = new Date(fixedTime).toISOString();
  for (let index = 0; index < 251; index++) insertCode.run(`expired-${index}@example.test`, fixedTime);
  for (let index = 0; index < 17; index++) insertSubmission.run(`expired-${index}`, expires);
  insertCode.run("live@example.test", fixedTime + 1);
  insertReceipt.run("expired", fixedTime);
  insertReceipt.run("live", fixedTime + 1);
  const invite = db.prepare("INSERT INTO invitations (id, workspace, email, expires_at) VALUES (?, 'workspace', ?, ?)");
  invite.run("past-retention", "past@example.test", fixedTime - expiredInvitationRetention);
  invite.run("recently-expired", "recent@example.test", fixedTime - expiredInvitationRetention + 1);

  const worker = createMaintenance(runtimeSqliteStore(store), idleDispatch, { clock: () => fixedTime });
  assert.equal(await worker.run(), true);
  assert.equal(db.prepare("SELECT count(*) AS count FROM codes").get().count, 2);
  assert.equal(db.prepare("SELECT count(*) AS count FROM submissions").get().count, 2);
  assert.equal(db.prepare("SELECT key_digest FROM submission_receipts").get().key_digest, "live");
  assert.deepEqual(db.prepare("SELECT id FROM invitations").all().map(row => row.id), ["recently-expired"]);
  assert.equal(await worker.run(), false);
  assert.equal(db.prepare("SELECT email FROM codes").get().email, "live@example.test");
  assert.equal(db.prepare("SELECT id FROM submissions").get().id, "live");
  const progress = db.prepare("SELECT * FROM worker_progress WHERE role = 'cleanup'").get();
  assert.equal(progress.last_succeeded_at, fixedTime);
  assert.equal(progress.last_failed_at, null);
  await worker.stop();
  assert.equal(await worker.run(), false);
});

test("the account purge cursor advances past an account blocked by billing", async t => {
  const store = openStore(":memory:");
  const { db } = store;
  t.after(() => db.close());
  db.exec(`
    INSERT INTO users (id, email, created_at) VALUES
      ('blocked', 'a@example.test', '2026-01-01'), ('due', 'b@example.test', '2026-01-01');
    INSERT INTO workspaces (id, name, stripe_subscription, created_at)
      VALUES ('workspace', 'Blocked workspace', 'sub_active', '2026-01-01');
    INSERT INTO memberships (workspace, user_id, role) VALUES ('workspace', 'blocked', 'owner');
    INSERT INTO account_deletions (user_id, purge_after) VALUES ('blocked', 1), ('due', 1);
  `);
  const runtime = runtimeSqliteStore(store);
  const cursor = await purgeAccountDeletions(runtime, fixedTime, null, 1);
  assert.equal(cursor.id, "blocked");
  const last = await purgeAccountDeletions(runtime, fixedTime, cursor, 1);
  assert.equal(last.id, "due");
  assert.equal(await purgeAccountDeletions(runtime, fixedTime, last, 1), null);
  assert.equal(db.prepare("SELECT id FROM users").get().id, "blocked");
});

test("a separate API process reads health observations published after it starts", async t => {
  const folder = await mkdtemp(join(tmpdir(), "forms4web-maintenance-"));
  const path = join(folder, "shared.sqlite");
  const apiStore = openStore(path);
  const workerStore = openStore(path);
  const config = { DATA_PATH: path, MIN_FREE_STORAGE_BYTES: 0 };
  const allow = (_req, _res, next) => next();
  const api = createOperations({ ...config, RUNTIME_ROLE: "api" }, runtimeSqliteStore(apiStore), idleDispatch, allow);
  const cleanup = createOperations({ ...config, RUNTIME_ROLE: "cleanup" }, runtimeSqliteStore(workerStore), idleDispatch, allow);
  const app = express();
  app.use("/api", api.router);
  const server = await new Promise(resolve => {
    const listener = app.listen(0, "127.0.0.1", () => resolve(listener));
  });
  t.after(async () => {
    await Promise.all([api.stop(), cleanup.stop()]);
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    apiStore.db.close();
    workerStore.db.close();
    await rm(folder, { force: true, recursive: true });
  });
  const status = async () => (await fetch(`http://127.0.0.1:${server.address().port}/api/status`)).json();

  api.launch();
  assert.equal((await status()).status, "unknown");
  cleanup.launch();
  let measured = await status();
  for (let attempt = 0; measured.status === "unknown" && attempt < 20; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 10));
    measured = await status();
  }
  assert.equal(measured.status, "operational");
  assert.ok(measured.checkedAt);
  assert.equal(measured.history[0].observedChecks, 1);
});
