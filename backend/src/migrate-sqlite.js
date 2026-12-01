import { mkdtempSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { loadConfig } from "./config.js";
import { openPostgresStore } from "./runtime-store.js";
import { openStore } from "./store.js";

const excluded = new Set(["attachment_capacity", "demo_submissions", "forms4web_migrations", "worker_progress"]);
const rowidTables = new Set(["attachments", "dispatch_jobs"]);
const sequencedTables = ["attachments", "dispatch_jobs", "form_webhook_destinations"];
const encryptedColumns = {
  attachments: ["content"],
  dispatch_jobs: ["payload"],
  form_webhook_destinations: ["destination"],
  forms: ["settings"],
  google_sheets_connections: ["credentials"],
  google_sheets_detached_tabs: ["column_layout"],
  google_sheets_oauth_states: ["verifier"],
  submissions: ["fields", "attribution"],
  support_requests: ["details"],
  telegram_connection_proofs: ["chat"],
  user_photos: ["image"],
};

const quote = name => '"' + name.replaceAll('"', '""') + '"';
const batchRows = 100;
const batchBytes = 1_048_576;

class MigrationError extends Error {}

function snapshot(sourcePath, destination) {
  const source = new DatabaseSync(sourcePath, { readOnly: true });
  try {
    source.exec("PRAGMA busy_timeout = 5000");
    source.prepare("VACUUM INTO ?").run(destination);
  } finally {
    source.close();
  }
}

function orderedTables(sqlite, names) {
  const remaining = new Set(names);
  const dependencies = new Map(names.map(table => [
    table, sqlite.prepare(`PRAGMA foreign_key_list(${quote(table)})`).all().map(row => row.table),
  ]));
  const ordered = [];
  while (remaining.size) {
    const next = [...remaining].find(table => dependencies.get(table).every(parent => !remaining.has(parent)));
    if (!next) throw new MigrationError("The SQLite schema contains cyclic foreign keys.");
    remaining.delete(next);
    ordered.push(next);
  }
  return ordered;
}

function tableColumns(sqlite, table) {
  const columns = sqlite.prepare(`PRAGMA table_info(${quote(table)})`).all().map(row => row.name);
  if (rowidTables.has(table)) columns.push("sequence");
  return columns;
}

async function copyTable(source, pg, table, columns) {
  const destination = quote(table);
  const rowid = rowidTables.has(table);
  const columnList = columns.map(quote).join(", ");
  const selection = rowid ? columnList.replace(/"sequence"$/, "rowid AS sequence") : columnList;
  const select = source.db.prepare(`SELECT ${selection} FROM ${destination}${rowid ? " ORDER BY rowid" : ""}`);
  const placeholder = "(" + columns.map(() => "?").join(", ") + ")";
  let pending = [];
  let pendingBytes = 0;
  let migrated = 0;
  const untestedColumns = new Set(encryptedColumns[table]);

  async function flush() {
    if (pending.length === 0) return;
    const values = pending.map(() => placeholder).join(", ");
    await pg.prepare(`INSERT INTO ${destination} (${columnList}) VALUES ${values}`).run(...pending.flat());
    migrated += pending.length;
    pending = [];
    pendingBytes = 0;
  }

  try {
    for (const row of select.iterate()) {
      for (const column of untestedColumns) {
        if (row[column]?.startsWith("v1:")) {
          try {
            source.unpack(row[column]);
          } catch {
            throw new MigrationError("The configured data key could not read encrypted " + table + " data.");
          }
          untestedColumns.delete(column);
        }
      }
      const values = columns.map(column => row[column]);
      const bytes = values.reduce((size, value) => size + (typeof value === "string" ? Buffer.byteLength(value) : 8), 0);
      if (pending.length === batchRows || pendingBytes + bytes > batchBytes) await flush();
      pending.push(values);
      pendingBytes += bytes;
    }
    await flush();
  } catch (error) {
    if (error instanceof MigrationError || ["40001", "40P01"].includes(error.code)) throw error;
    throw new MigrationError("Could not copy " + table + " (" + (error.code ?? "invalid data") + ").");
  }

  const { count } = await pg.prepare(`SELECT count(*) AS count FROM ${destination}`).get();
  if (count !== migrated || count !== source.db.prepare(`SELECT count(*) AS count FROM ${destination}`).get().count) {
    throw new MigrationError("Row counts did not reconcile for " + table + ".");
  }
  return count;
}

async function validateAttachmentCapacity(sqlite, pg) {
  const active = "SELECT scope, bytes FROM attachment_capacity WHERE bytes > 0 OR scope = '@global' ORDER BY scope";
  const current = new Map((await pg.prepare(active).all()).map(row => [row.scope, row.bytes]));
  for (const row of sqlite.prepare(active).iterate()) {
    if (current.get(row.scope) !== row.bytes) throw new MigrationError("Attachment storage usage did not reconcile.");
    current.delete(row.scope);
  }
  if (current.size) throw new MigrationError("Attachment storage usage did not reconcile.");
}

async function validateTenantRelations(pg) {
  const checks = [
    "SELECT 1 FROM attachments a JOIN submissions s ON s.id = a.submission_id JOIN forms f ON f.id = s.form_id WHERE a.workspace <> f.workspace",
    "SELECT 1 FROM read_api_keys k JOIN forms f ON f.id = k.form_id WHERE k.workspace <> f.workspace",
    "SELECT 1 FROM submission_receipts r JOIN submissions s ON s.id = r.submission_id WHERE r.form_id <> s.form_id",
  ];
  for (const query of checks) {
    if (await pg.prepare(query + " LIMIT 1").get()) throw new MigrationError("A copied record references a different tenant or form.");
  }
}

async function resetSequences(pg) {
  for (const table of sequencedTables) {
    const { highest } = await pg.prepare(`SELECT max(sequence) AS highest FROM ${quote(table)}`).get();
    const next = Math.max(0, highest ?? 0) + 1;
    if (!Number.isSafeInteger(next)) throw new MigrationError("A sequence exceeds the supported range.");
    await pg.prepare(`ALTER TABLE ${quote(table)} ALTER COLUMN sequence RESTART WITH ${next}`).run();
  }
}

export async function migrateSqlite(config, sourcePath = config.DATA_PATH) {
  if (!config.DATABASE_URL) throw new MigrationError("Set DATABASE_URL to the empty PostgreSQL destination.");
  if (!sourcePath || sourcePath === ":memory:" || !statSync(sourcePath, { throwIfNoEntry: false })?.isFile()) {
    throw new MigrationError("Choose the existing SQLite file to copy.");
  }

  const directory = mkdtempSync(join(tmpdir(), "forms4web-sqlite-"));
  const filename = join(directory, "source.sqlite");
  let source;
  let target;
  try {
    snapshot(resolve(sourcePath), filename);
    source = openStore(filename, config.DATA_ENCRYPTION_KEY);
    if (source.db.prepare("PRAGMA foreign_key_check").get()) throw new MigrationError("The SQLite snapshot failed its foreign-key check.");
    const names = source.db.prepare(`
      SELECT name FROM sqlite_schema WHERE type = 'table' AND substr(name, 1, 7) <> 'sqlite_' ORDER BY name
    `).all().map(row => row.name).filter(name => !excluded.has(name));
    const tables = orderedTables(source.db, names);
    target = await openPostgresStore(config);
    return await target.transaction(async () => {
      const { db } = target;
      await db.prepare(`LOCK TABLE ${[...tables, "attachment_capacity"].sort().map(quote).join(", ")} IN SHARE ROW EXCLUSIVE MODE`).run();
      const schema = await db.prepare(`
        SELECT table_name FROM information_schema.tables
        WHERE table_schema = current_schema() AND table_type = 'BASE TABLE'
      `).all();
      const available = new Set(schema.map(row => row.table_name).filter(name => !excluded.has(name)));
      if (available.size !== tables.length || !tables.every(table => available.has(table))) {
        throw new MigrationError("The SQLite and PostgreSQL application schemas do not match.");
      }
      for (const table of tables) {
        if (await db.prepare(`SELECT 1 FROM ${quote(table)} LIMIT 1`).get()) {
          throw new MigrationError("The PostgreSQL destination contains existing " + table + " records.");
        }
      }
      if (await db.prepare("SELECT 1 FROM attachment_capacity WHERE scope <> '@global' OR bytes <> 0 LIMIT 1").get()) {
        throw new MigrationError("The PostgreSQL destination already has attachment capacity records.");
      }
      const counts = {};
      for (const table of tables) counts[table] = await copyTable(source, db, table, tableColumns(source.db, table));
      await validateTenantRelations(db);
      await validateAttachmentCapacity(source.db, db);
      await resetSequences(db);
      return { tables: counts, attachmentBytes: (await db.prepare("SELECT bytes FROM attachment_capacity WHERE scope = '@global'").get()).bytes };
    });
  } finally {
    try {
      source?.db.close();
      await target?.db.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    if (process.argv.length > 3) throw new MigrationError("Usage: npm run db:migrate-sqlite -- [source.sqlite]");
    const result = await migrateSqlite(loadConfig(), process.argv[2]);
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error instanceof MigrationError ? error.message : "The database copy failed. Check access and configuration.");
    process.exitCode = 1;
  }
}
