import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { enqueueAccountUsageEmails } from "../src/account-usage-email.js";
import { loadConfig } from "../src/config.js";
import { digest } from "../src/primitives.js";
import { runtimeSqliteStore } from "../src/runtime-store.js";
import { createApp } from "../src/server.js";
import { openStore } from "../src/store.js";

const currentEmail = "owner@example.test";
const nextEmail = "next@example.test";
const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2XcAAAAASUVORK5CYII=", "base64");

async function startProfile(t, options = {}, appOptions = {}) {
  const app = createApp(loadConfig({ NODE_ENV: "test", DATA_PATH: ":memory:", ...options }), appOptions);
  const server = app.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await app.stop();
  });

  let sessionCookie;
  async function request(path, { method = "GET", session = sessionCookie, body, expected = 200 } = {}) {
    const headers = new Headers();
    if (session) headers.set("cookie", session);
    if (body && !(body instanceof FormData)) {
      headers.set("content-type", "application/json");
      body = JSON.stringify(body);
    }
    const response = await fetch("http://127.0.0.1:" + server.address().port + "/api" + path, { method, headers, body });
    assert.equal(response.status, expected, path);
    return response;
  }
  async function signIn(email) {
    const challenge = await request("/auth/request", { method: "POST", session: null, body: { email } });
    return request("/auth/verify", { method: "POST", session: null, body: { email, code: (await challenge.json()).devCode } });
  }
  const cookieFrom = response => response.headers.get("set-cookie").split(";")[0];
  return { store: app.store, request, signIn, cookieFrom, useSession: cookie => { sessionCookie = cookie; } };
}

function validPhoto() {
  const upload = new FormData();
  upload.set("image", new Blob([image], { type: "image/png" }), "avatar.png");
  return upload;
}

test("account settings are private and changing email preserves form routing and account identity", async t => {
  const { store, request, signIn, cookieFrom, useSession } = await startProfile(t);
  await request("/me/photo", { expected: 401 });
  const login = await signIn(currentEmail);
  useSession(cookieFrom(login));
  const account = await login.json();
  const otherSession = cookieFrom(await signIn(currentEmail));

  await request("/me", { method: "PATCH", body: { timezone: "Invalid/Time" }, expected: 400 });
  await request("/me", { method: "PATCH", body: { name: "  Casey Example  ", timezone: "Asia/Kolkata" } });
  await request("/me", { method: "PATCH", body: { monthlyEmail: true } });
  const { user } = await (await request("/me")).json();
  assert.equal(user.name, "Casey Example");
  assert.equal(user.timezone, "Asia/Kolkata");
  assert.equal(user.monthlyEmail, true);

  const saved = await request("/me/photo", { method: "PUT", body: validPhoto() });
  assert.match((await saved.json()).user.avatarUrl, /^\/api\/me\/photo\?v=/);
  const photo = await request("/me/photo");
  assert.equal(photo.headers.get("content-type"), "image/png");
  assert.deepEqual(Buffer.from(await photo.arrayBuffer()), image);
  const invalid = new FormData();
  invalid.set("image", new Blob(["<svg/>"], { type: "image/png" }), "fake.png");
  await request("/me/photo", { method: "PUT", body: invalid, expected: 415 });
  await request("/me/photo", { method: "DELETE" });
  await request("/me/photo", { expected: 404 });

  const { form } = await (await request("/forms", { method: "POST", body: { name: "Contact" }, expected: 201 })).json();
  const { submissionId } = await (await request("/submit", { method: "POST", session: null, body: { access_key: form.accessKey, message: "Preserve routed notifications" } })).json();
  const startedAt = Date.now();
  const queued = store.db.prepare(`
    INSERT INTO dispatch_jobs (id, kind, payload, submission_id, available_at, expires_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const sentPayload = id => store.unpack(store.db.prepare("SELECT payload FROM dispatch_jobs WHERE id = ?").get(id).payload);
  queued.run("queued-notification", "submission-email", store.pack({
    to: currentEmail, cc: [nextEmail, "copy@example.test"], bcc: [], replyTo: currentEmail,
  }), submissionId, startedAt + 60_000, startedAt + 120_000);
  queued.run("queued-reply", "autoresponse", store.pack({
    to: "visitor@example.test", replyTo: currentEmail,
  }), submissionId, startedAt + 60_000, startedAt + 120_000);
  const challenge = await request("/me/email/request", { method: "POST", body: { email: nextEmail } });
  const { devCurrentCode: currentCode, devNewCode: newCode } = await challenge.json();
  const badCode = String((Number(newCode) + 1) % 1000000).padStart(6, "0");
  const body = { email: nextEmail, currentCode, newCode };
  await request("/me/email/verify", { method: "POST", body: { ...body, newCode: badCode }, expected: 401 });
  await request("/me/email/verify", { method: "POST", session: otherSession, body, expected: 401 });
  const changed = await (await request("/me/email/verify", { method: "POST", body })).json();
  assert.equal(changed.user.id, account.user.id);
  assert.equal(changed.user.email, nextEmail);
  assert.equal(changed.workspace.id, account.workspace.id);
  await request("/me", { session: otherSession, expected: 401 });
  assert.equal((await (await request("/forms/" + form.id)).json()).form.recipientEmail, nextEmail);
  assert.deepEqual(sentPayload("queued-notification"), {
    to: [nextEmail], cc: ["copy@example.test"], bcc: [], replyTo: currentEmail,
  });
  assert.deepEqual(sentPayload("queued-reply"), { to: "visitor@example.test", replyTo: nextEmail });
  assert.equal((await (await signIn(nextEmail)).json()).user.id, account.user.id);
});

test("an overlapping email request cannot verify a previous sign-in address", { timeout: 5000 }, async t => {
  const secondEmail = "second-change@example.test";
  const bucket = digest("account-email-change-target:" + secondEmail);
  const entered = Promise.withResolvers();
  const resume = Promise.withResolvers();
  const store = runtimeSqliteStore(openStore(":memory:"));
  const prepare = store.db.prepare;
  let pause = true;
  store.db.prepare = sql => {
    const statement = prepare(sql);
    if (!sql.includes("INSERT INTO rate_limits")) return statement;
    return { ...statement, async get(...args) {
      if (pause && args[0] === bucket) {
        pause = false;
        entered.resolve();
        await resume.promise;
      }
      return statement.get(...args);
    } };
  };
  const { request, signIn, cookieFrom, useSession } = await startProfile(t, {}, { store });
  useSession(cookieFrom(await signIn(currentEmail)));
  const challenge = await request("/me/email/request", { method: "POST", body: { email: nextEmail } });
  const { devCurrentCode: currentCode, devNewCode: newCode } = await challenge.json();

  const staleRequest = request("/me/email/request", { method: "POST", body: { email: secondEmail }, expected: 409 });
  await entered.promise;
  try {
    await request("/me/email/verify", { method: "POST", body: { email: nextEmail, currentCode, newCode } });
  } finally {
    resume.resolve();
  }
  await staleRequest;
  assert.equal(await store.db.prepare("SELECT email FROM account_email_changes").get(), undefined);

  const freshChallenge = await request("/me/email/request", { method: "POST", body: { email: secondEmail } });
  const freshCodes = await freshChallenge.json();
  const verified = await request("/me/email/verify", { method: "POST", body: {
    email: secondEmail, currentCode: freshCodes.devCurrentCode, newCode: freshCodes.devNewCode,
  } });
  assert.equal((await verified.json()).user.email, secondEmail);
});

test("profile uploads honor the submission volume's free disk reserve", async t => {
  const folder = await mkdtemp(join(tmpdir(), "forms4web-photo-reserve-"));
  const { request, signIn, cookieFrom, useSession } = await startProfile(t, {
    DATA_PATH: join(folder, "store.sqlite"), MIN_FREE_STORAGE_BYTES: String(Number.MAX_SAFE_INTEGER),
  });
  t.after(() => rm(folder, { recursive: true, force: true }));
  useSession(cookieFrom(await signIn("photo-reserve@example.test")));
  await request("/me/photo", { method: "PUT", body: validPhoto(), expected: 503 });
  await request("/me/photo", { expected: 404 });
});

test("usage email scheduling honors preferences and sends each threshold once", async t => {
  const store = openStore(":memory:");
  const { db } = store;
  t.after(() => db.close());
  db.exec(`
    INSERT INTO users (id, email, created_at) VALUES ('account', 'owner@example.test', '2025-10-01');
    INSERT INTO workspaces (id, name, created_at) VALUES ('workspace', 'Site forms', '2025-10-01');
    INSERT INTO memberships (workspace, user_id, role) VALUES ('workspace', 'account', 'owner');
    INSERT INTO user_preferences (user_id, monthly_email, monthly_email_since)
      VALUES ('account', 1, '2025-10-10T12:00:00.000Z');
    INSERT INTO usage (workspace, period, count) VALUES ('workspace', '2025-11', 73), ('workspace', '2025-12', 232);
  `);
  const queued = [];
  const dispatch = { enabled: true, kick() {}, enqueue(kind, payload) { queued.push([kind, payload]); } };
  const now = new Date("2025-12-01T00:00:00.000Z");
  const runtime = runtimeSqliteStore(store);
  await enqueueAccountUsageEmails(runtime, dispatch, now);
  await enqueueAccountUsageEmails(runtime, dispatch, now);
  assert.equal(queued.length, 2);
  assert.match(queued[0][1].text, /73 submissions/);
  assert.equal(queued[1][1].quota, 0.9);
  db.exec("UPDATE usage SET count = 250 WHERE workspace = 'workspace' AND period = '2025-12'");
  await enqueueAccountUsageEmails(runtime, dispatch, now);
  assert.equal(queued[2][1].quota, 1);
  db.exec("UPDATE user_preferences SET monthly_email = 0 WHERE user_id = 'account'");
  await enqueueAccountUsageEmails(runtime, dispatch, new Date("2026-01-01T00:00:00.000Z"));
  assert.equal(queued.length, 3);
});
