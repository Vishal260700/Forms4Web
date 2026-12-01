import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";

const exec = promisify(execFile);
const cli = fileURLToPath(new URL("../src/abuse-review.js", import.meta.url));

test("abuse reports have private, persistent triage keyed by the public receipt", async t => {
  const directory = await mkdtemp(join(tmpdir(), "forms4web-abuse-"));
  const env = {
    NODE_ENV: "test",
    DATA_PATH: join(directory, "reports.sqlite"),
    DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    FRONTEND_DIST: join(directory, "frontend"),
  };
  const config = loadConfig(env);
  const application = createApp(config);
  const server = application.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await application.stop();
    await rm(directory, { recursive: true, force: true });
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const report = {
    name: "Private Reporter",
    email: "reporter@example.test",
    subject: "Reported activity",
    message: "Private evidence\u009b2J\u202e",
    type: "abuse",
  };
  async function send(patch) {
    const response = await fetch(`${base}/support`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: config.origin },
      body: JSON.stringify({ ...report, ...patch }),
    });
    return { status: response.status, data: await response.json() };
  }
  const review = async (...args) => JSON.parse((await exec(process.execPath, [cli, ...args], { env })).stdout);

  assert.match((await exec(process.execPath, [cli, "--help"], { env: {} })).stdout, /^Usage\n/);
  await assert.rejects(review("unknown"), error => error.code === 1 && /Usage/.test(error.stderr));
  assert.deepEqual(await send({}), { status: 400, data: { error: "Enter the form or site URL." } });
  assert.equal((await send({ website: "javascript:void(0)" })).status, 400);
  assert.deepEqual(await send({ botcheck: "filled" }), { status: 202, data: { ok: true } });
  assert.deepEqual(await review("list"), { reports: [], nextOffset: null });

  const { status: received, data: { requestId } } = await send({ website: "https://EXAMPLE.TEST/contact" });
  assert.equal(received, 202);
  assert.match(requestId, /^[0-9a-f-]{36}$/);
  const { status: supportStatus, data: { requestId: supportId } } = await send({ type: "support" });
  assert.equal(supportStatus, 202);
  const legacyId = randomUUID();
  const { db, pack } = application.store;
  const legacy = { name: "Private Legacy Reporter", email: "legacy@example.test", subject: "Old report", message: "Legacy evidence", website: "" };
  db.prepare("INSERT INTO support_requests (id, kind, details, created_at) VALUES (?, 'abuse', ?, ?)")
    .run(legacyId, pack(legacy), "2026-01-01T12:00:00.000Z");
  assert.doesNotMatch(db.prepare("SELECT details FROM support_requests WHERE id = ?").get(requestId).details, /Private/);

  const pending = await review("list");
  assert.deepEqual(pending.reports.map(item => item.id), [requestId, legacyId]);
  assert.equal(pending.nextOffset, null);
  assert.ok(pending.reports.every(item => item.status === "pending" && item.updatedAt === null));
  assert.doesNotMatch(JSON.stringify(pending), /Private|example|details/);
  assert.deepEqual((await review("show", legacyId)).details, legacy);
  const { stdout } = await exec(process.execPath, [cli, "show", requestId], { env });
  assert.doesNotMatch(stdout, /[\u009b\u202e]/);
  const reviewed = JSON.parse(stdout);
  assert.equal(reviewed.details.website, "https://example.test/contact");
  assert.equal(reviewed.details.message, report.message);
  assert.equal((await fetch(`${base}/support/${requestId}`)).status, 404);

  const inReview = await review("status", requestId, "in_review");
  assert.equal(inReview.status, "in_review");
  assert.ok(Number.isFinite(Date.parse(inReview.updatedAt)));
  assert.deepEqual(await review("status", requestId, "in_review"), inReview);
  assert.equal((await review("status", requestId, "resolved")).status, "resolved");
  assert.deepEqual((await review("list", "pending")).reports.map(item => item.id), [legacyId]);
  assert.equal((await review("list", "resolved")).reports[0].id, requestId);
  assert.equal((await review("list", "all", "1")).reports[0].id, legacyId);
  await assert.rejects(review("status", supportId, "resolved"), error => error.code === 1 && /No abuse report matches/.test(error.stderr));
  await assert.rejects(review("status", requestId, "blocked"), error => error.code === 1);

  db.prepare("DELETE FROM support_requests WHERE id = ?").run(requestId);
  assert.equal(db.prepare("SELECT 1 FROM abuse_report_reviews WHERE report_id = ?").get(requestId), undefined);
  assert.deepEqual(await review("list", "resolved"), { reports: [], nextOffset: null });

  const previousIds = Array.from({ length: 50 }, () => randomUUID());
  application.store.transaction(() => {
    const insert = db.prepare("INSERT INTO support_requests (id, kind, details, created_at) VALUES (?, 'abuse', ?, ?)");
    for (const id of previousIds) insert.run(id, pack(legacy), "2026-01-01T11:00:00.000Z");
  });
  const firstPage = await review("list");
  assert.equal(firstPage.reports[0].id, legacyId);
  assert.equal(firstPage.reports.length, 50);
  assert.equal(firstPage.nextOffset, 50);
  const secondPage = await review("list", "pending", String(firstPage.nextOffset));
  assert.equal(secondPage.reports.length, 1);
  assert.equal(secondPage.nextOffset, null);
  assert.deepEqual(new Set([...firstPage.reports, ...secondPage.reports].map(item => item.id)), new Set([legacyId, ...previousIds]));
});
