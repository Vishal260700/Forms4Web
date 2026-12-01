import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";

const origins = {
  marketing: "https://forms.example.test",
  dashboard: "https://app.forms.example.test",
  api: "https://api.forms.example.test",
  docs: "https://docs.forms.example.test",
};

test("separate hosts preserve public submissions, host-only workspace access, and marketing contact", async t => {
  const directory = await mkdtemp(join(tmpdir(), "forms4web-split-hosts-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const docs = await mkdtemp(join(tmpdir(), "forms4web-docs-host-"));
  t.after(() => rm(docs, { recursive: true, force: true }));
  await mkdir(join(directory, "client"));
  await Promise.all([
    writeFile(join(directory, "index.html"), "Marketing home"),
    writeFile(join(directory, "app.html"), "Workspace shell"),
    writeFile(join(directory, "routes.json"), JSON.stringify({ "/": "index.html", "/pricing": "pricing.html", "/feedback/board": "board.html" })),
    writeFile(join(directory, "pricing.html"), "Marketing pricing"),
    writeFile(join(directory, "board.html"), "Feedback board"),
    writeFile(join(directory, "client/upload.js"), "/* public upload helper */"),
    writeFile(join(docs, "index.html"), "Documentation home"),
    writeFile(join(docs, "installation.html"), "Quickstart"),
    writeFile(join(docs, "404.html"), "Missing guide"),
  ]);
  const app = createApp(loadConfig({
    NODE_ENV: "test",
    APP_ORIGIN: origins.dashboard,
    PUBLIC_ORIGIN: origins.marketing,
    PUBLIC_API_ORIGIN: origins.api,
    FRONTEND_DIST: directory,
    DOCS_DIST: docs,
    DATA_PATH: ":memory:",
    STRIPE_SECRET_KEY: "sk_test_forms4web_fixture",
    STRIPE_WEBHOOK_SECRET: "whsec_forms4web_fixture",
    STRIPE_PRO_MONTH_PRICE_ID: "price_test_pro_month",
    STRIPE_PRO_YEAR_PRICE_ID: "price_test_pro_year",
    STRIPE_BUSINESS_MONTH_PRICE_ID: "price_test_business_month",
    STRIPE_BUSINESS_YEAR_PRICE_ID: "price_test_business_year",
    TELEGRAM_BOT_TOKEN: "123:fixture",
    TELEGRAM_BOT_USERNAME: "example_forms_bot",
    TELEGRAM_WEBHOOK_SECRET: "isolated-forms4web-webhook-secret",
  }));
  const server = app.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await app.stop();
  });

  function request(surface, path, { json, headers, ...options } = {}) {
    const requestHeaders = new Headers(headers);
    requestHeaders.set("Host", new URL(origins[surface]).host);
    if (json) requestHeaders.set("Content-Type", "application/json");
    if (options.body instanceof URLSearchParams) requestHeaders.set("Content-Type", "application/x-www-form-urlencoded");
    return new Promise((resolve, reject) => {
      const request = httpRequest({
        hostname: "127.0.0.1", port: server.address().port, path, method: options.method ?? (json ? "POST" : "GET"),
        headers: Object.fromEntries(requestHeaders),
      }, response => {
        const chunks = [];
        response.on("data", chunk => chunks.push(chunk));
        response.on("error", reject);
        response.on("end", () => resolve(new Response(chunks.length ? Buffer.concat(chunks) : null, {
          status: response.statusCode, headers: response.headers,
        })));
      });
      request.on("error", reject);
      request.end(json ? JSON.stringify(json) : options.body?.toString());
    });
  }

  const landing = await request("marketing", "/");
  assert.equal(await landing.text(), "Marketing home");
  const legacy = await request("marketing", "/app/new?template=contact");
  assert.equal(legacy.status, 302);
  assert.equal(legacy.headers.get("location"), origins.dashboard + "/app/new?template=contact");
  assert.equal((await request("dashboard", "/")).headers.get("location"), "/app");
  assert.equal((await request("dashboard", "/pricing")).headers.get("location"), origins.marketing + "/pricing");
  assert.equal(await (await request("dashboard", "/app/new")).text(), "Workspace shell");
  assert.equal(await (await request("dashboard", "/feedback/board")).text(), "Feedback board");
  assert.equal((await request("api", "/")).status, 404);
  assert.equal((await request("api", "/app")).status, 404);
  assert.equal((await request("api", "/api/health")).status, 200);
  assert.equal(await (await request("api", "/client/upload.js")).text(), "/* public upload helper */");

  for (const surface of ["api", "dashboard"]) {
    assert.equal((await request(surface, "/api/demo")).status, 404);
    assert.equal((await request(surface, "/API/demo//")).status, 404);
  }
  assert.deepEqual(await (await request("marketing", "/api/demo")).json(), { submission: null });
  const demo = await request("marketing", "/api/demo", {
    json: { name: "Visitor", message: "Demo fixture" }, headers: { Origin: origins.marketing },
  });
  assert.equal(demo.status, 201);
  assert.match(demo.headers.get("set-cookie"), /^__Host-forms4web_demo=.+; Secure; SameSite=Strict$/);

  assert.equal(await (await request("docs", "/")).text(), "Documentation home");
  assert.equal(await (await request("docs", "/installation")).text(), "Quickstart");
  const trailing = await request("docs", "/installation/?ref=example");
  assert.equal(trailing.status, 308);
  assert.equal(trailing.headers.get("location"), origins.docs + "/installation?ref=example");
  const missingGuide = await request("docs", "/api/health");
  assert.equal(missingGuide.status, 404);
  assert.equal(await missingGuide.text(), "Missing guide");
  assert.equal((await request("docs", "/api/submit", { json: {} })).status, 405);
  assert.equal((await request("marketing", "/installation")).status, 404);

  for (const surface of ["api", "marketing"]) {
    assert.equal((await request(surface, "/api/auth/request", { json: { email: "owner@example.test" } })).status, 404);
    assert.equal((await request(surface, "/api/me")).status, 404);
  }
  for (const surface of ["api", "dashboard"]) {
    const stripe = await request(surface, "/api/billing/webhook", { json: {} });
    assert.equal(stripe.status, 400);
    assert.deepEqual(await stripe.json(), { error: "The webhook signature is invalid." });
    const telegram = await request(surface, "/api/telegram/webhook", { json: {} });
    assert.equal(telegram.status, 403);
    assert.deepEqual(await telegram.json(), { error: "Invalid Telegram webhook secret." });
  }
  assert.equal((await request("api", "/api/billing/webhook")).status, 404);
  assert.equal((await request("api", "/api/telegram/webhook/extra", { json: {} })).status, 404);
  assert.equal((await request("marketing", "/api/billing/webhook", { json: {} })).status, 404);
  const email = "owner@example.test";
  const account = await request("dashboard", "/api/auth/request", {
    json: { email }, headers: { Origin: origins.dashboard },
  });
  const { devCode } = await account.json();
  assert.match(devCode, /^\d{6}$/);
  const signedIn = await request("dashboard", "/api/auth/verify", {
    json: { email, code: devCode }, headers: { Origin: origins.dashboard },
  });
  assert.equal(signedIn.status, 200);
  const sessionCookie = signedIn.headers.get("set-cookie");
  assert.doesNotMatch(sessionCookie, /;\s*Domain=/i);
  const cookie = sessionCookie.split(";")[0];
  const formRequest = { json: { name: "Contact fixture" }, headers: { Cookie: cookie, Origin: origins.dashboard } };
  const created = await request("dashboard", "/api/forms", formRequest);
  assert.equal(created.status, 201);
  const { form } = await created.json();
  assert.equal((await request("dashboard", "/api/forms", {
    ...formRequest, headers: { Cookie: cookie, Origin: origins.marketing },
  })).status, 403);
  const ideas = await request("dashboard", "/api/feedback/ideas", { headers: { Cookie: cookie } });
  assert.equal((await ideas.json()).canVote, true);

  const fromSite = "https://customer.example.test";
  const preflight = await request("api", "/api/submit", {
    method: "OPTIONS", headers: { Origin: fromSite, "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "Content-Type" },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), "*");
  assert.equal(preflight.headers.get("access-control-allow-credentials"), null);
  const submission = await request("api", "/api/submit", {
    json: { access_key: form.accessKey, message: "A test submission" }, headers: { Origin: fromSite },
  });
  assert.equal(submission.status, 200);
  assert.equal(submission.headers.get("access-control-allow-origin"), "*");
  assert.equal((await submission.json()).success, true);
  const native = await request("api", "/api/submit/" + form.accessKey, {
    method: "POST", headers: { Origin: fromSite, Accept: "text/html" }, body: new URLSearchParams({ message: "Native form" }),
  });
  assert.equal(native.status, 303);
  const success = await request("api", native.headers.get("location"));
  assert.match(await success.text(), /href="https:\/\/forms\.example\.test"/);
  const machine = await request("api", "/api/v1/submissions", { json: {} });
  assert.equal(machine.status, 401);
  assert.match(machine.headers.get("www-authenticate"), /^Bearer /);
  const versioned = await request("api", "/v1/submissions", { json: {} });
  assert.equal(versioned.status, 401);
  assert.equal(versioned.headers.get("cache-control"), "no-store");
  assert.equal((await versioned.json()).error.code, "unauthorized");
  assert.equal((await request("api", "/v1/workspace/api-keys", { headers: { Cookie: cookie } })).status, 404);

  const contact = await request("marketing", "/api/support", {
    json: { type: "support", name: "Test visitor", email: "visitor@example.test", message: "A support request" },
    headers: { Origin: origins.marketing },
  });
  assert.equal(contact.status, 202);
  assert.equal((await contact.json()).ok, true);
});
