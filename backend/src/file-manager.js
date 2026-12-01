import { Router } from "express";
import { z } from "zod";
import { attachmentStorageUsed } from "./attachment-quota.js";
import { workspaceCapacity } from "./billing-entitlements.js";
import { spamHistoryCutoff } from "./config.js";
import { HttpError, nowIso, parse, safeFileName } from "./primitives.js";
import { submissionAvailableUntil, submissionHistoryCutoff } from "./submission-retention.js";

const listSchema = z.object({
  q: z.string().trim().max(160).default(""),
  form: z.uuid().optional(),
  kind: z.enum(["image", "document", "other"]).optional(),
  sort: z.enum(["newest", "oldest", "name", "largest"]).default("newest"),
  limit: z.coerce.number().int().min(1).max(50).default(25),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
const deleteSchema = z.object({ ids: z.array(z.uuid()).min(1).max(100) });
const fileOrder = {
  newest: "s.created_at DESC, a.id DESC",
  oldest: "s.created_at ASC, a.id ASC",
  name: "lower(a.file_name) ASC, a.id ASC",
  largest: "a.size DESC, a.id ASC",
};
const fileKind = `CASE
  WHEN lower(a.content_type) LIKE 'image/%' THEN 'image'
  WHEN lower(a.content_type) LIKE 'text/%' OR lower(a.content_type) LIKE 'application/vnd.openxmlformats-officedocument.%'
    OR lower(a.content_type) LIKE 'application/vnd.oasis.opendocument.%'
    OR lower(a.content_type) IN ('application/pdf', 'application/msword', 'application/json', 'application/rtf', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint')
    THEN 'document'
  ELSE 'other' END`;
const fileMetadata = `SELECT a.id, a.file_name AS name, lower(a.content_type) AS "contentType", a.size,
  s.id AS "submissionId", s.created_at AS "createdAt", s.expires_at AS "expiresAt", s.spam_at AS "spamAt",
  f.id AS "formId", f.name AS "formName", ${fileKind} AS kind`;
const visibleFiles = `FROM attachments a JOIN submissions s ON s.id = a.submission_id
  JOIN forms f ON f.id = s.form_id AND f.workspace = a.workspace
  WHERE f.workspace = ? AND (s.expires_at IS NULL OR s.expires_at > ?) AND (s.spam_at IS NULL OR s.spam_at >= ?)`;

const textTypes = new Set(["text/plain", "text/csv", "text/tab-separated-values", "text/markdown", "application/json"]);
const imageProof = {
  "image/png": bytes => bytes.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex")),
  "image/jpeg": bytes => bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff,
  "image/gif": bytes => ["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6)),
  "image/webp": bytes => bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP",
};

function previewKind(type) {
  if (Object.hasOwn(imageProof, type)) return "image";
  if (type === "application/pdf") return "pdf";
  if (textTypes.has(type)) return "text";
  return null;
}

function previewText(bytes) {
  const maxPreviewBytes = 16_384;
  const truncated = bytes.length > maxPreviewBytes;
  const sample = bytes.subarray(0, maxPreviewBytes);
  if (sample.includes(0)) throw new HttpError(415, "This file cannot be displayed as text.");
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(sample, { stream: truncated });
    return { text, truncated };
  } catch {
    throw new HttpError(415, "This file cannot be displayed as text.");
  }
}

function visibilityArgs(actor, asOf = nowIso()) {
  return [actor.workspace, asOf, spamHistoryCutoff(actor.plan, asOf)];
}

function fileDetails({ expiresAt, spamAt, ...file }, plan, historyStart) {
  const spam = spamAt !== null;
  return {
    ...file,
    spam,
    availableUntil: submissionAvailableUntil(expiresAt, spamAt, plan),
    canOpenSubmission: spam || file.createdAt >= historyStart,
    preview: previewKind(file.contentType),
  };
}

export function createFileManager(config, store, auth) {
  const { db, unpack, transaction } = store;
  const { protectMutation, requireSession, requireFormManager } = auth;
  const router = Router();
  const matches = column => db.dialect === "postgres"
    ? `position(lower(?) IN lower(${column})) > 0`
    : `instr(lower(${column}), lower(?)) > 0`;

  router.get("/workspace/files", requireSession, async (req, res) => {
    const { q, form, kind, sort, limit, offset } = parse(listSchema, req.query);
    const { workspace, plan } = req.actor;
    const asOf = nowIso();
    const where = `${visibleFiles}
      AND (CAST(? AS TEXT) IS NULL OR f.id = ?)
      AND (CAST(? AS TEXT) IS NULL OR ${fileKind} = ?)
      AND (? = '' OR ${matches("a.file_name")} OR ${matches("f.name")})`;
    const bindings = [...visibilityArgs(req.actor, asOf), form ?? null, form ?? null, kind ?? null, kind ?? null, q, q, q];
    const { count: total } = await db.prepare(`SELECT count(*) AS count ${where}`).get(...bindings);
    const rows = await db.prepare(`${fileMetadata} ${where} ORDER BY ${fileOrder[sort]} LIMIT ? OFFSET ?`)
      .all(...bindings, limit, offset);
    const historyStart = submissionHistoryCutoff(plan, asOf);
    const files = rows.map(file => fileDetails(file, plan, historyStart));
    const [forms, { attachmentStorageLimit }, used] = await Promise.all([
      db.prepare("SELECT id, name FROM forms WHERE workspace = ? ORDER BY lower(name), id").all(workspace),
      workspaceCapacity(config, db, workspace, plan),
      attachmentStorageUsed(db, workspace),
    ]);
    res.json({ files, forms, total, limit, offset, storage: { used, limit: attachmentStorageLimit } });
  });

  router.get("/workspace/files/:id", requireSession, async (req, res) => {
    const asOf = nowIso();
    const { plan } = req.actor;
    const file = await db.prepare(`${fileMetadata} ${visibleFiles} AND a.id = ?`)
      .get(...visibilityArgs(req.actor, asOf), req.params.id);
    if (!file) throw new HttpError(404, "File not found.");
    res.json({ file: fileDetails(file, plan, submissionHistoryCutoff(plan, asOf)) });
  });

  async function readFile(req) {
    const file = await db.prepare(`SELECT a.file_name, lower(a.content_type) AS type, a.content ${visibleFiles} AND a.id = ?`)
      .get(...visibilityArgs(req.actor), req.params.id);
    if (!file) throw new HttpError(404, "File not found.");
    return { ...file, bytes: Buffer.from(unpack(file.content), "base64") };
  }

  router.get("/workspace/files/:id/download", requireSession, async (req, res) => {
    const { file_name: name, bytes } = await readFile(req);
    res.set("Cross-Origin-Resource-Policy", "same-origin");
    res.attachment(safeFileName(name)).type("application/octet-stream").send(bytes);
  });

  router.get("/workspace/files/:id/preview", requireSession, async (req, res) => {
    const { type, bytes } = await readFile(req);
    const preview = previewKind(type);
    res.set("Cross-Origin-Resource-Policy", "same-origin");
    if (preview === "text") return res.json(previewText(bytes));
    const validImage = preview === "image" && imageProof[type](bytes);
    const validPdf = preview === "pdf" && bytes.toString("ascii", 0, 5) === "%PDF-";
    if (!validImage && !validPdf) throw new HttpError(415, "A preview is unavailable for this file.");
    res.set({
      "Content-Disposition": "inline",
      "Content-Security-Policy": "sandbox; default-src 'none'; frame-ancestors 'none'",
    }).type(type).send(bytes);
  });

  function deleteFiles(actor, ids) {
    const requested = [...new Set(ids)];
    const placeholders = requested.map(() => "?").join(", ");
    return transaction(async () => {
      const { count } = await db.prepare(`SELECT count(*) AS count ${visibleFiles} AND a.id IN (${placeholders})`)
        .get(...visibilityArgs(actor), ...requested);
      if (count !== requested.length) throw new HttpError(404, "Some selected files could not be found. Refresh the file list and try again.");
      return (await db.prepare(`DELETE FROM attachments WHERE workspace = ? AND id IN (${placeholders})`)
        .run(actor.workspace, ...requested)).changes;
    });
  }

  router.delete("/workspace/files/:id", protectMutation, requireSession, requireFormManager, async (req, res) => {
    res.json({ deleted: await deleteFiles(req.actor, [req.params.id]) });
  });
  router.post("/workspace/files/delete", protectMutation, requireSession, requireFormManager, async (req, res) => {
    const { ids } = parse(deleteSchema, req.body);
    res.json({ deleted: await deleteFiles(req.actor, ids) });
  });
  return router;
}
