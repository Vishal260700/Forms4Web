import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { createMaintenance } from "../src/maintenance.js";
import { digest } from "../src/primitives.js";
import { createApp } from "../src/server.js";

const publicOrigin = "http://127.0.0.1:4173";

test("the homepage demo stores an encrypted browser-scoped receipt and expires it", async t => {
  const config = loadConfig({
    NODE_ENV: "test", PUBLIC_ORIGIN: publicOrigin, DATA_PATH: ":memory:",
    DATA_ENCRYPTION_KEY: Buffer.alloc(32, 42).toString("base64"),
  });
  const application = createApp(config);
  const server = application.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await application.stop();
  });
  const endpoint = `http://127.0.0.1:${server.address().port}/api/demo`;
  const { db, unpack } = application.store;
  const fields = { name: "  Ada Example  ", message: "  An example submission.  " };
  const post = (value = fields, headers = {}) => fetch(endpoint, {
    method: "POST",
    headers: { Origin: publicOrigin, "Content-Type": "application/json", ...headers },
    body: JSON.stringify(value),
  });
  const get = (headers = {}) => fetch(endpoint, { headers });
  const count = table => db.prepare(`SELECT count(*) AS count FROM ${table}`).get().count;

  assert.deepEqual(await (await get()).json(), { submission: null });
  assert.equal((await post(fields, { Origin: "https://elsewhere.example" })).status, 403);
  assert.equal((await fetch(endpoint, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields),
  })).status, 403);
  assert.equal((await post(fields, { "Content-Type": "text/plain" })).status, 415);
  assert.equal((await post({ ...fields, email: "extra@example.test" })).status, 400);
  assert.equal((await post({ ...fields, name: "x".repeat(81) })).status, 400);
  assert.equal((await post({ ...fields, message: "x".repeat(501) })).status, 400);
  assert.equal((await post({ ...fields, message: "x".repeat(4096) })).status, 413);
  assert.equal(count("demo_submissions"), 0);

  const accepted = await post();
  assert.equal(accepted.status, 201);
  assert.equal(accepted.headers.get("Cache-Control"), "no-store");
  assert.equal(accepted.headers.get("Cross-Origin-Resource-Policy"), "same-origin");
  const cookieHeader = accepted.headers.get("Set-Cookie");
  assert.match(cookieHeader, /Max-Age=900; Path=\/; .*HttpOnly; SameSite=Strict/i);
  assert.doesNotMatch(cookieHeader, /; Domain=/i);
  const Cookie = cookieHeader.split(";")[0];
  const token = Cookie.split("=")[1];
  const { submission } = await accepted.json();
  assert.match(submission.id, /^[0-9a-f-]{36}$/);
  assert.equal(submission.name, "Ada Example");
  assert.equal(submission.message, "An example submission.");
  assert.equal(new Date(submission.receivedAt).toISOString(), submission.receivedAt);
  const receipt = db.prepare("SELECT session_digest, payload, expires_at FROM demo_submissions").get();
  assert.equal(receipt.session_digest, digest(token));
  assert.match(receipt.payload, /^v1:/);
  assert.deepEqual(unpack(receipt.payload), submission);
  assert.equal(receipt.expires_at, Date.parse(submission.receivedAt) + 900_000);
  assert.deepEqual(await (await get({ Cookie })).json(), { submission });
  assert.deepEqual(await (await get()).json(), { submission: null });
  assert.deepEqual(await (await get({ Cookie: Cookie.replace(token, "a".repeat(43)) })).json(), { submission: null });
  assert.equal((await get({ Cookie, Origin: "https://elsewhere.example" })).status, 403);
  assert.equal((await get({ Cookie, "Sec-Fetch-Site": "same-site" })).status, 403);

  const latest = await post({ ...fields, message: "A replacement receipt." }, { Cookie });
  assert.equal(latest.status, 201);
  const replacement = await latest.json();
  assert.notEqual(replacement.submission.id, submission.id);
  assert.equal(count("demo_submissions"), 1);
  assert.deepEqual(await (await get({ Cookie })).json(), replacement);
  assert.equal(count("submissions"), 0);
  assert.equal(count("dispatch_jobs"), 0);

  db.prepare("UPDATE demo_submissions SET expires_at = ?").run(Date.now() - 1);
  assert.deepEqual(await (await get({ Cookie })).json(), { submission: null });
  const maintenance = createMaintenance(application.runtimeStore, { expire: async () => ({ more: false }) });
  await maintenance.run();
  assert.equal(count("demo_submissions"), 0);

  let limited;
  for (let request = 0; request < 25 && !limited; request++) {
    const response = await post(fields, { Cookie });
    await response.text();
    if (response.status === 429) limited = response;
  }
  assert.ok(limited, "The demo rejects a burst from one client");
  assert.ok(Number(limited.headers.get("Retry-After")) > 0);
});
