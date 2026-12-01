import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import pg from "pg";
import { loadConfig } from "../src/config.js";
import { migrateSqlite } from "../src/migrate-sqlite.js";
import { openPostgresStore } from "../src/runtime-store.js";
import { openStore } from "../src/store.js";

const targetUrl = process.env.TEST_MIGRATION_DATABASE_URL;

test("SQLite cutover verifies encryption, queues, quota and sequences before committing", { skip: !targetUrl }, async t => {
  const directory = mkdtempSync(join(tmpdir(), "forms4web-migration-test-"));
  const path = join(directory, "source.sqlite");
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const admin = new pg.Client({ connectionString: targetUrl });
  await admin.connect();
  const schema = "migration_test_" + randomBytes(8).toString("hex");
  await admin.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => {
    try { await admin.query(`DROP SCHEMA ${schema} CASCADE`); } finally { await admin.end(); }
  });
  const target = new URL(targetUrl);
  target.searchParams.set("options", "-c search_path=" + schema);
  const key = Buffer.alloc(32, 42).toString("base64");
  const config = loadConfig({
    NODE_ENV: "test",
    DATA_PATH: path,
    DATABASE_URL: target.href,
    DATA_ENCRYPTION_KEY: key,
  });

  // Keep the writer open so the read-only snapshot also has to include recent WAL commits.
  const source = openStore(path, key);
  t.after(() => source.db.close());
  const createdAt = "2026-12-01T00:00:00.000Z";
  const layout = { columns: [["message", 0]], sourceHeaders: ["Email"] };
  const savedLayout = source.pack(layout);
  source.transaction(() => {
    source.db.prepare("INSERT INTO users (id, email, created_at) VALUES ('u', 'u@example.test', ?)").run(createdAt);
    source.db.prepare("INSERT INTO users (id, email, created_at) VALUES ('v', 'v@example.test', ?)").run(createdAt);
    source.db.prepare("INSERT INTO workspaces (id, name, created_at) VALUES ('w', 'Workspace', ?)").run(createdAt);
    source.db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES ('w', 'u', 'owner')").run();
    source.db.prepare("INSERT INTO memberships (workspace, user_id, role, active) VALUES ('w', 'v', 'member', 0)").run();
    source.db.prepare(`
      INSERT INTO forms (id, workspace, access_key, name, recipient_email, settings, created_at)
      VALUES ('f', 'w', 'public-key', 'Form', 'u@example.test', ?, ?)
    `).run(source.pack({ example: true }), createdAt);
    source.db.prepare("INSERT INTO submissions (id, form_id, fields, created_at, attribution) VALUES ('s', 'f', ?, ?, ?)")
      .run(source.pack({ text: "Hello" }), createdAt, source.pack({ ip_address: "203.0.113.42" }));
    source.db.prepare("INSERT INTO demo_submissions (session_digest, payload, expires_at) VALUES (?, ?, ?)")
      .run("demo-digest", source.pack({ message: "Temporary receipt" }), Date.now() + 900_000);
    source.db.prepare(`
      INSERT INTO attachments (rowid, id, submission_id, workspace, file_name, content_type, size, content)
      VALUES (15, 'a', 's', 'w', 'a.txt', 'text/plain', 3, ?)
    `).run(source.pack("YWJj"));
    source.db.prepare(`
      INSERT INTO dispatch_jobs (rowid, id, kind, payload, submission_id, available_at, expires_at)
      VALUES (250, 'job-z', 'submission-email', ?, 's', 1000, 2000),
             (600, 'job-a', 'webhook', ?, 's', 1000, 2000)
    `).run(source.pack({ recipient: "u@example.test" }), source.pack({ label: "Destination" }));
    source.db.prepare(`
      INSERT INTO form_webhook_destinations (sequence, id, form_id, name, destination, created_at)
      VALUES (800, 'hook', 'f', 'Hook', ?, ?)
    `).run(source.pack({ url: "https://example.test/hook" }), createdAt);
    source.db.prepare(`
      INSERT INTO google_sheets_detached_tabs (form_id, spreadsheet_id, sheet_id, next_row, column_layout)
      VALUES ('f', 'sheet-recovery-0123456789', 7, 42, ?)
    `).run(savedLayout);
    source.db.prepare("INSERT INTO usage VALUES ('w', '2026-12', 1)").run();
  });
  source.db.exec("PRAGMA user_version = 6");
  const savedAttachment = source.db.prepare("SELECT content FROM attachments").get().content;

  const wrongKey = Buffer.alloc(32, 43).toString("base64");
  await assert.rejects(migrateSqlite({ ...config, DATA_ENCRYPTION_KEY: wrongKey }), /configured data key/);
  const attempts = await Promise.allSettled([migrateSqlite(config), migrateSqlite(config)]);
  const [success] = attempts.filter(attempt => attempt.status === "fulfilled");
  const failures = attempts.filter(attempt => attempt.status === "rejected");
  assert.equal(failures.length, 1);
  assert.match(failures[0].reason.message, /destination contains existing/);
  const result = success.value;
  assert.equal(result.tables.forms, 1);
  assert.equal(result.tables.dispatch_jobs, 2);
  assert.equal(result.tables.google_sheets_detached_tabs, 1);
  assert.equal(result.attachmentBytes, 3);
  assert.equal(source.db.prepare("PRAGMA user_version").get().user_version, 6);
  assert.equal(source.db.prepare("SELECT COUNT(*) AS count FROM workspace_activity_totals").get().count, 0);

  const store = await openPostgresStore(config);
  t.after(() => store.db.close());
  assert.deepEqual(await store.db.prepare("SELECT user_id AS id, active FROM memberships ORDER BY user_id").all(), [
    { id: "u", active: 1 }, { id: "v", active: 0 },
  ]);
  assert.equal(await store.db.prepare("SELECT payload FROM demo_submissions").get(), undefined);
  assert.equal((await store.db.prepare("SELECT content FROM attachments").get()).content, savedAttachment);
  const copy = await store.db.prepare("SELECT attribution FROM submissions WHERE id = 's'").get();
  assert.match(copy.attribution, /^v1:/);
  assert.deepEqual(store.unpack(copy.attribution), { ip_address: "203.0.113.42" });
  const detached = await store.db.prepare("SELECT * FROM google_sheets_detached_tabs WHERE form_id = 'f'").get();
  assert.deepEqual(detached, {
    form_id: "f", spreadsheet_id: "sheet-recovery-0123456789", sheet_id: 7, next_row: 42, column_layout: savedLayout,
  });
  assert.deepEqual(store.unpack(detached.column_layout), layout);
  assert.equal((await store.db.prepare("SELECT submissions FROM workspace_activity_totals WHERE workspace = 'w'").get()).submissions, 1);
  const queue = await store.db.prepare("SELECT id, sequence FROM dispatch_jobs ORDER BY sequence").all();
  assert.deepEqual(queue, [{ id: "job-z", sequence: 250 }, { id: "job-a", sequence: 600 }]);
  const webhook = await store.db.prepare(`
    INSERT INTO form_webhook_destinations (id, form_id, name, destination, created_at)
    VALUES ('new-hook', 'f', 'Second hook', '{}', ?) RETURNING sequence
  `).get(createdAt);
  assert.equal(webhook.sequence, 801);
  await assert.rejects(migrateSqlite(config), /destination contains existing/);
  assert.equal((await store.db.prepare("SELECT count(*) AS count FROM forms").get()).count, 1);
});
