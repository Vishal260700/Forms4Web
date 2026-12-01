import { statfsSync } from "node:fs";
import { dirname } from "node:path";
import { workspaceCapacity } from "./billing-entitlements.js";
import { HttpError } from "./primitives.js";

const globalScope = "@global";

export function installAttachmentQuota(db) {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'attachment_count_on_insert' AND type = 'trigger'").get()) return;
  db.exec("BEGIN IMMEDIATE");
  try {
    if (!db.prepare("PRAGMA table_info(attachments)").all().some(column => column.name === "workspace")) {
      db.exec(`
        ALTER TABLE attachments ADD COLUMN workspace TEXT REFERENCES workspaces(id) ON DELETE CASCADE;
        UPDATE attachments SET workspace = (
          SELECT forms.workspace FROM submissions JOIN forms ON forms.id = submissions.form_id
          WHERE submissions.id = attachments.submission_id
        );
      `);
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS attachment_capacity (
        scope TEXT PRIMARY KEY,
        bytes INTEGER NOT NULL CHECK (bytes >= 0)
      );
      INSERT OR REPLACE INTO attachment_capacity (scope, bytes)
        SELECT '@global', coalesce(sum(size), 0) FROM attachments;
      INSERT OR REPLACE INTO attachment_capacity (scope, bytes)
        SELECT workspace, sum(size) FROM attachments WHERE workspace IS NOT NULL GROUP BY workspace;
      CREATE TRIGGER IF NOT EXISTS attachment_workspace_required
        BEFORE INSERT ON attachments WHEN new.workspace IS NULL BEGIN
          SELECT RAISE(ABORT, 'An attachment must belong to a workspace');
      END;
      CREATE TRIGGER IF NOT EXISTS attachment_count_on_insert AFTER INSERT ON attachments BEGIN
        INSERT INTO attachment_capacity (scope, bytes) VALUES ('@global', new.size), (new.workspace, new.size)
          ON CONFLICT (scope) DO UPDATE SET bytes = bytes + excluded.bytes;
      END;
      CREATE TRIGGER IF NOT EXISTS attachment_count_on_delete AFTER DELETE ON attachments BEGIN
        UPDATE attachment_capacity SET bytes = bytes - old.size WHERE scope IN ('@global', old.workspace);
      END;
    `);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export async function attachmentStorageUsed(db, workspace) {
  return (await db.prepare("SELECT bytes FROM attachment_capacity WHERE scope = ?").get(workspace))?.bytes ?? 0;
}

export function checkGlobalStorage(config, estimatedBytes) {
  if (config.DATABASE_URL || config.DATA_PATH === ":memory:" || !config.MIN_FREE_STORAGE_BYTES) return;
  try {
    const stats = statfsSync(dirname(config.DATA_PATH), { bigint: true });
    if (stats.bavail * stats.bsize >= BigInt(config.MIN_FREE_STORAGE_BYTES) + BigInt(estimatedBytes)) return;
  } catch {
    throw new HttpError(503, "Storage is temporarily unavailable.");
  }
  throw new HttpError(503, "Storage is temporarily full. Try again shortly.");
}

export async function checkAttachmentQuota(config, db, workspace, plan, bytes) {
  if (!bytes) return;
  // Hold the shared quota row until the attachment triggers have applied the new bytes.
  const lock = db.dialect === "postgres" ? " FOR UPDATE" : "";
  const global = await db.prepare("SELECT bytes FROM attachment_capacity WHERE scope = ?" + lock).get(globalScope);
  if (!global) throw new HttpError(503, "Attachment storage is temporarily unavailable.");
  const { attachmentStorageLimit } = await workspaceCapacity(config, db, workspace, plan);
  if (await attachmentStorageUsed(db, workspace) + bytes > attachmentStorageLimit) {
    throw new HttpError(413, "This workspace has reached its total attachment storage limit.");
  }
  if (global.bytes + bytes > config.GLOBAL_ATTACHMENT_STORAGE_BYTES) {
    throw new HttpError(503, "Attachment storage is temporarily full. Try again shortly.");
  }
}
