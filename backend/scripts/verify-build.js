import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFile, readdir } from "node:fs/promises";
import { relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";

const frontend = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL("../../frontend/dist/", import.meta.url));
const expectedOrigin = process.env.VITE_FORMS4WEB_PUBLIC_ORIGIN;
const routes = JSON.parse(await readFile(resolve(frontend, "routes.json"), "utf8"));
const providerRedirects = JSON.parse(await readFile(resolve(frontend, ".vite/provider-redirects.json"), "utf8").catch(error => {
  if (error.code === "ENOENT") return "{}";
  throw error;
}));
const pageFiles = new Set([...Object.values(routes), "app.html"]);
const config = loadConfig({
  NODE_ENV: "production",
  APP_ORIGIN: expectedOrigin || "https://forms.example.test",
  AUTH_SECRET: randomBytes(32).toString("hex"),
  DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
  DATA_PATH: ":memory:",
  FRONTEND_DIST: frontend,
  SMTP_HOST: "localhost",
  SMTP_FROM: "sender@example.test",
  SUPPORT_EMAIL: "support@example.test",
});
const application = createApp(config);
const server = application.app.listen(0, "127.0.0.1");
await once(server, "listening");

const origin = `http://127.0.0.1:${server.address().port}`;
const request = (path, options) => fetch(`${origin}${path}`, { ...options, redirect: "manual", signal: AbortSignal.timeout(5000) });

async function verifyFile(route, file, status) {
  const [response, bytes] = await Promise.all([request(route), readFile(resolve(frontend, file))]);
  assert.equal(response.status, status, route);
  const body = Buffer.from(await response.arrayBuffer());
  assert.equal(body.compare(bytes), 0, `${route} should serve ${file}`);
  return { response, body };
}

async function verifyProviderRedirect(route, target, options) {
  const response = await request(route, options);
  assert.equal(response.status, 302, route);
  assert.equal(response.headers.get("location"), target, route);
  assert.equal(response.headers.get("cache-control"), "no-store", route);
  assert.equal(response.headers.get("referrer-policy"), "no-referrer", route);
  await response.text();
}

try {
  const unindexed = new Set();
  for (const [route, file] of Object.entries(routes)) {
    const provider = Object.hasOwn(providerRedirects, route) ? providerRedirects[route] : null;
    let html;
    if (provider) {
      await verifyProviderRedirect(route, provider);
      html = await readFile(resolve(frontend, file), "utf8");
      assert.match(html, /<meta name="robots" content="noindex, follow"/, route);
    } else {
      const { response, body } = await verifyFile(route, file, route === "/404" ? 404 : 200);
      assert.match(response.headers.get("content-type"), /text\/html/, route);
      html = body.toString();
    }
    assert.match(html, /<title>[^<]+<\/title>/, route);
    assert.match(html, /<main id="main-content"/, route);
    assert.match(html, /<meta name="forms4web-surface" content="website"\s*\/>/, route);
    if (html.includes('<meta name="robots" content="noindex, follow"')) {
      unindexed.add(route);
      if (route !== '/404') {
        assert.match(route, /^\/(?:docs(?:\/[a-z0-9-]+)?|status)$/);
        const canonical = html.match(/<link rel="canonical" href="(https:[^"]+)"/)?.[1];
        assert.ok(canonical && html.includes(`<a class="button button-yellow" href="${canonical}"`), `${route} should link to its hosted page`);
      }
    } else if (expectedOrigin) {
      assert.ok(html.includes(`<link rel="canonical" href="${config.origin}${route}"`), `${route} should declare its canonical HTTPS URL`);
    }
  }
  for (const route of ["/docs/api-reference", "/status"]) {
    if (Object.hasOwn(providerRedirects, route)) {
      await verifyProviderRedirect(`${route}/?legacy=sample`, providerRedirects[route], { method: "HEAD" });
    }
  }

  const workspace = await verifyFile("/app/forms/example/inbox", "app.html", 200);
  assert.equal(workspace.response.headers.get("cache-control"), "no-store");
  assert.match(workspace.body.toString(), /<meta name="robots" content="noindex, follow"/);
  const login = await verifyFile("/app/login", "app.html", 200);
  assert.match(login.body.toString(), /<meta name="forms4web-surface" content="dashboard"\s*\/>/);
  const guest = await request("/api/me");
  assert.equal(guest.status, 401);
  assert.deepEqual(await guest.json(), { error: "Sign in to continue." });
  const invalidForm = { access_key: "forms4web-monitor", message: "Availability check" };
  const jsonSubmit = await request("/api/submit", {
    method: "POST", headers: { Accept: "application/json", "Content-Type": "application/json" }, body: JSON.stringify(invalidForm),
  });
  assert.equal(jsonSubmit.status, 404);
  assert.deepEqual(await jsonSubmit.json(), { success: false, error: "This form could not be found or is paused." });
  const htmlSubmit = await request("/api/submit", {
    method: "POST", headers: { Accept: "text/html" }, body: new URLSearchParams(invalidForm),
  });
  assert.equal(htmlSubmit.status, 404);
  assert.match(htmlSubmit.headers.get("content-type"), /text\/html/);
  assert.match(await htmlSubmit.text(), /<p>This form could not be found or is paused\.<\/p>/);
  const successPage = await request("/api/submit/success");
  assert.equal(successPage.status, 200);
  assert.match(successPage.headers.get("content-type"), /text\/html/);
  assert.match(await successPage.text(), /<p>Your message was received\.<\/p>/);
  const machineSubmit = await request("/api/v1/submissions", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  assert.equal(machineSubmit.status, 401);
  assert.equal(machineSubmit.headers.get("www-authenticate"), 'Bearer realm="Forms4Web"');
  assert.deepEqual(await machineSubmit.json(), { error: "Provide a valid API key." });
  await verifyFile("/missing-build-smoke-test", routes["/404"], 404);
  for (const [alias, destination, status] of [
    ["/login?next=test", "/app/login?next=test", 302],
    ["/upgrade", "/app/billing", 302],
    ["/pricing/?review=test", "/pricing?review=test", 308],
  ]) {
    const response = await request(alias);
    assert.equal(response.status, status, alias);
    assert.equal(response.headers.get("location"), destination, alias);
  }

  const ready = await request("/api/health");
  assert.equal(ready.status, 200);
  assert.equal(ready.headers.get("cache-control"), "no-store");
  assert.deepEqual(await ready.json(), { ok: true });

  const files = await readdir(frontend, { recursive: true, withFileTypes: true });
  let assets = 0;
  for (const entry of files) {
    if (!entry.isFile()) continue;
    const file = relative(frontend, resolve(entry.parentPath, entry.name)).split(sep).join("/");
    if (file.startsWith(".vite/") || pageFiles.has(file)) continue;
    const path = "/" + file.split("/").map(encodeURIComponent).join("/");
    await verifyFile(path, file, 200);
    assets += 1;
  }

  if (expectedOrigin) {
    const response = await request("/sitemap.xml");
    assert.equal(response.status, 200);
    const sitemap = await response.text();
    const urls = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, url]) => url);
    assert.deepEqual(urls, Object.keys(routes).filter(route => !unindexed.has(route)).map(route => config.origin + route));
  }

  console.log(`Verified ${Object.keys(routes).length} pre-rendered pages, ${assets} static assets, ${Object.keys(providerRedirects).length} provider redirects, the workspace shell, the 404 page, API readiness, and submission response contracts.`);
} finally {
  const closed = once(server, "close");
  server.close();
  server.closeAllConnections();
  await closed;
  await application.stop();
}
