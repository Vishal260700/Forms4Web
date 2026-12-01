import assert from "node:assert/strict";
import { once } from "node:events";
import { request } from "node:http";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";

const appOrigin = "https://app.example.test";
const publicOrigin = "https://example.test";
const apiOrigin = "https://api.example.test";

test("split origins validate as bare origins and default to the app", () => {
  const config = loadConfig({ APP_ORIGIN: appOrigin });
  assert.equal(config.publicOrigin, appOrigin);
  assert.equal(config.publicApiOrigin, appOrigin);
  assert.throws(
    () => loadConfig({ APP_ORIGIN: appOrigin, PUBLIC_ORIGIN: publicOrigin + "/contact" }),
    /PUBLIC_ORIGIN must be a bare HTTP or HTTPS origin/,
  );
  assert.throws(
    () => loadConfig({ NODE_ENV: "production", APP_ORIGIN: appOrigin, PUBLIC_API_ORIGIN: "http://api.example.test" }),
    /Production PUBLIC_API_ORIGIN must use HTTPS/,
  );
});

test("the public origin can submit support requests while account and feedback changes stay on the app origin", async t => {
  const config = loadConfig({
    NODE_ENV: "test",
    DATA_PATH: ":memory:",
    APP_ORIGIN: appOrigin,
    PUBLIC_ORIGIN: publicOrigin,
    PUBLIC_API_ORIGIN: apiOrigin,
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
  const base = `http://127.0.0.1:${server.address().port}`;
  const email = "visitor@example.test";
  const support = { name: "Site visitor", email, subject: "Contact question", message: "Please help me with my form." };

  function send(path, { origin, body, cookie, host = "app.example.test", method = "POST", site = "same-origin", prefix = "/api" }) {
    const headers = { Host: host, Origin: origin, "Content-Type": "application/json", "Sec-Fetch-Site": site };
    if (cookie) headers.Cookie = cookie;
    return new Promise((resolve, reject) => {
      const outgoing = request(base + prefix + path, { headers, method }, response => {
        let raw = "";
        response.setEncoding("utf8");
        response.on("data", chunk => { raw += chunk; });
        response.once("error", reject);
        response.once("end", () => resolve({
          status: response.statusCode,
          headers: new Headers(response.headers),
          json: () => JSON.parse(raw),
        }));
      });
      outgoing.once("error", reject);
      outgoing.end(body === undefined ? undefined : JSON.stringify(body));
    });
  }

  const contact = await send("/support", { origin: publicOrigin, host: "example.test", body: support });
  assert.equal(contact.status, 202);
  assert.equal(contact.headers.has("Access-Control-Allow-Origin"), false);
  assert.equal((await send("/support", { origin: appOrigin, body: support })).status, 202);
  assert.equal((await send("/support", { origin: apiOrigin, body: support })).status, 403);
  assert.equal((await send("/support", { origin: publicOrigin, body: support, site: "cross-site" })).status, 403);

  assert.equal((await send("/auth/request", { origin: publicOrigin, body: { email } })).status, 403);
  const challenge = await send("/auth/request", { origin: appOrigin, body: { email } });
  assert.equal(challenge.status, 200);
  const { devCode } = await challenge.json();
  const verified = await send("/auth/verify", { origin: appOrigin, body: { email, code: devCode } });
  assert.equal(verified.status, 200);
  const session = verified.headers.get("Set-Cookie");
  assert.ok(session);
  assert.match(session, /SameSite=Lax/i);
  assert.doesNotMatch(session, /\bDomain=/i);

  const cookie = session.split(";")[0];
  const form = { name: "Contact form" };
  assert.equal((await send("/forms", { origin: publicOrigin, cookie, body: form })).status, 403);
  assert.equal((await send("/forms", { origin: appOrigin, cookie, body: form })).status, 201);
  assert.equal((await send("/forms", { origin: appOrigin, host: "api.example.test:443", cookie, body: form })).status, 404);
  assert.equal((await send("/forms", { origin: appOrigin, host: "api.example.test:8443", cookie, body: form })).status, 404);
  assert.equal((await send("/forms", { prefix: "/API", origin: appOrigin, host: "example.test", cookie, body: form })).status, 404);
  const vote = "/feedback/ideas/00000000-0000-4000-8000-000000000000/vote";
  assert.equal((await send(vote, { origin: publicOrigin, cookie, body: { voted: true }, method: "PUT" })).status, 403);

  assert.equal((await send("/health", { origin: apiOrigin, host: "api.example.test", method: "GET" })).status, 200);
  const preflight = await send("/submit", { origin: "https://customer.example.test", host: "api.example.test", method: "OPTIONS" });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("Access-Control-Allow-Origin"), "*");
});
