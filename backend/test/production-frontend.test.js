import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";

test("production requires complete pre-rendered HTML and frontend assets", async t => {
  const directory = await mkdtemp(join(tmpdir(), "forms4web-production-"));
  let application;
  let server;
  t.after(async () => {
    try {
      if (server) {
        const closed = once(server, "close");
        server.close();
        server.closeAllConnections();
        await closed;
      }
      await application?.stop();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  const config = loadConfig({
    NODE_ENV: "production",
    APP_ORIGIN: "https://forms.example.test",
    AUTH_SECRET: "an-auth-secret-used-only-in-tests",
    DATA_ENCRYPTION_KEY: Buffer.alloc(32).toString("base64"),
    DATA_PATH: join(directory, "data", "forms.sqlite"),
    FRONTEND_DIST: directory,
    MIN_FREE_STORAGE_BYTES: String(Number.MAX_SAFE_INTEGER),
    SMTP_HOST: "localhost",
    SMTP_FROM: "sender@example.test",
    SUPPORT_EMAIL: "support@example.test",
  });

  assert.throws(() => createApp(config), /Build the Forms4Web frontend/);
  await Promise.all([
    mkdir(join(directory, ".vite")),
    mkdir(join(directory, "assets")),
    writeFile(join(directory, "index.html"), "<h1>Home</h1>"),
    writeFile(join(directory, "app.html"), "<h1>Workspace</h1>"),
    writeFile(join(directory, "routes.json"), JSON.stringify({ "/": "index.html", "/404": "missing.html" })),
  ]);
  assert.throws(() => createApp(config), /missing HTML for \/404/);
  await writeFile(join(directory, "missing.html"), "<h1>Missing</h1>");
  assert.throws(() => createApp(config), /missing its asset manifest/);
  await writeFile(join(directory, ".vite", "manifest.json"), JSON.stringify({
    "index.html": { file: "assets/entry.js", isEntry: true, css: ["assets/main.css"] },
  }));
  await writeFile(join(directory, "assets", "entry.js"), "export {};\n");
  assert.throws(() => createApp(config), /missing an asset from its manifest/);
  await writeFile(join(directory, "assets", "main.css"), "body {}\n");

  application = createApp(config);
  server = application.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${server.address().port}`;
  const response = await fetch(`${origin}/api/health`);
  assert.equal(response.status, 503);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { ok: false });
  assert.equal((await fetch(`${origin}/`)).status, 200);
});
