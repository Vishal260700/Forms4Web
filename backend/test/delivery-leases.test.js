import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { day, loadConfig } from "../src/config.js";
import { createDispatch } from "../src/dispatch.js";
import { runtimeSqliteStore } from "../src/runtime-store.js";
import { openStore } from "../src/store.js";

const config = loadConfig({ NODE_ENV: "test" });
const future = () => new Date(Date.now() + day).toISOString();

function prepareSubmission(store, expiresAt) {
  const { db, pack } = store;
  const now = new Date().toISOString();
  db.prepare("INSERT INTO workspaces (id, name, created_at) VALUES ('wk', 'Workspace', ?)").run(now);
  db.prepare(`
    INSERT INTO forms (id, workspace, access_key, name, recipient_email, settings, created_at)
    VALUES ('form', 'wk', 'key', 'Contact', 'owner@example.test', ?, ?)
  `).run(pack({}), now);
  db.prepare(`
    INSERT INTO submissions (id, form_id, fields, created_at, expires_at) VALUES ('submission', 'form', ?, ?, ?)
  `).run(pack({ message: "Private message" }), now, expiresAt);
}

test("a reclaimed delivery fences the stale worker's acknowledgement across database connections", async t => {
  const directory = mkdtempSync(join(tmpdir(), "forms4web-lease-test-"));
  const path = join(directory, "queue.sqlite");
  const key = randomBytes(32).toString("base64");
  const firstStore = openStore(path, key);
  const secondStore = openStore(path, key);
  prepareSubmission(firstStore, future());
  const firstRuntime = runtimeSqliteStore(firstStore);
  const inactive = createDispatch({ ...config, RUNTIME_ROLE: "api" }, firstRuntime);
  const firstSend = Promise.withResolvers();
  const secondSend = Promise.withResolvers();
  const firstStarted = Promise.withResolvers();
  const secondStarted = Promise.withResolvers();
  const integration = { delivery: (_payload, id) => ({ eventId: id }) };
  const first = createDispatch(config, firstRuntime, null, integration, job => {
    firstStarted.resolve(job);
    return firstSend.promise;
  });
  const second = createDispatch(config, runtimeSqliteStore(secondStore), null, integration, job => {
    secondStarted.resolve(job);
    return secondSend.promise;
  });
  t.after(async () => {
    firstSend.resolve();
    secondSend.resolve();
    await Promise.all([first.stop(), second.stop(), inactive.stop()]);
    secondStore.db.close();
    firstStore.db.close();
    rmSync(directory, { recursive: true, force: true });
  });

  await inactive.enqueue("webhook", { label: "First service", secret: "private-credential" }, { submissionId: "submission" });
  inactive.kick();
  const state = () => firstStore.db.prepare("SELECT * FROM dispatch_jobs").get();
  assert.equal(state().attempts, 0);

  first.kick();
  assert.equal((await firstStarted.promise).eventId, "submission");
  const previous = state();
  firstStore.db.prepare("UPDATE dispatch_jobs SET available_at = 0").run();
  second.kick();
  assert.equal((await secondStarted.promise).eventId, "submission");
  const current = state();
  assert.equal(current.attempts, 2);
  assert.notEqual(current.lease_token, previous.lease_token);

  firstSend.resolve();
  await first.stop();
  assert.equal(state().status, "queued");
  assert.equal(state().lease_token, current.lease_token);
  secondSend.resolve();
  await second.stop();
  assert.equal(state().status, "delivered");
  assert.equal(state().lease_token, null);
  assert.deepEqual(firstStore.unpack(state().payload), { label: "First service" });
});

test("expired records are never delivered and cleanup retires only a bounded batch", async t => {
  const store = openStore(":memory:");
  const { db, unpack } = store;
  const dispatch = createDispatch(config, runtimeSqliteStore(store), null, { delivery: () => assert.fail("Expired record processed") });
  t.after(async () => {
    await dispatch.stop();
    db.close();
  });
  prepareSubmission(store, new Date(Date.now() - 1000).toISOString());
  await dispatch.enqueue("webhook", { label: "Private API", fields: { secret: "private submission data" } }, { submissionId: "submission" });
  dispatch.kick();
  await dispatch.stop();
  const skipped = db.prepare("SELECT payload, status FROM dispatch_jobs WHERE kind = 'webhook'").get();
  assert.equal(skipped.status, "canceled");
  assert.deepEqual(unpack(skipped.payload), { label: "Private API" });

  for (let index = 0; index < 3; index++) await dispatch.enqueue("support-email", { to: "sensitive@example.test" });
  db.prepare("UPDATE dispatch_jobs SET expires_at = 0 WHERE finished_at IS NULL").run();
  assert.deepEqual(await dispatch.expire(2), { failed: 2, deleted: 0, more: true });
  assert.deepEqual(await dispatch.expire(2), { failed: 1, deleted: 0, more: false });
  const scrubbed = db.prepare("SELECT payload FROM dispatch_jobs WHERE status = 'failed'").all();
  assert.equal(scrubbed.length, 3);
  assert.ok(scrubbed.every(job => job.payload === "{}"));

  db.prepare("UPDATE dispatch_jobs SET finished_at = 0").run();
  assert.deepEqual(await dispatch.expire(3), { failed: 0, deleted: 3, more: true });
  assert.deepEqual(await dispatch.expire(3), { failed: 0, deleted: 1, more: false });
});
