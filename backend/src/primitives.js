import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { z } from "zod";

export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const id = randomUUID;
export const randomToken = () => randomBytes(32).toString("base64url");
export const digest = value => createHash("sha256").update(value).digest("base64url");
export const codeDigest = (secret, email, code) => createHmac("sha256", secret).update(email + ":" + code).digest("base64url");
export const safeEqual = (a, b) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
export const nowIso = () => new Date().toISOString();
export const month = () => nowIso().slice(0, 7);
export const emailSchema = z.string().trim().toLowerCase().email().max(254);
export const nameSchema = z.string().trim().min(1).max(100);
export const cleanInline = value => value.replace(/[\x00-\x1f\x7f]/g, " ").trim();

export function parse(schema, value) {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0];
  const field = issue.path.join(".");
  throw new HttpError(400, field ? issue.message + " (" + field + ")" : issue.message);
}

export async function consume(db, bucket, countLimit, window) {
  const start = Math.floor(Date.now() / window) * window;
  const result = await db.prepare(`
    INSERT INTO rate_limits (bucket, starts_at, count) VALUES (?, ?, 1)
    ON CONFLICT (bucket, starts_at) DO UPDATE SET count = rate_limits.count + 1
      WHERE rate_limits.count < ?
    RETURNING count
  `).get(digest(bucket), start, countLimit);
  if (!result) {
    const error = new HttpError(429, "Too many requests. Try again in a few minutes.");
    error.retryAfter = Math.max(1, Math.ceil((start + window - Date.now()) / 1000));
    throw error;
  }
}

export function webUrl(value, { httpsOnly = false } = {}) {
  try {
    const url = new URL(value);
    const allowed = httpsOnly ? ["https:"] : ["http:", "https:"];
    if (!allowed.includes(url.protocol) || url.username || url.password) throw new Error();
    return url;
  } catch {
    throw new HttpError(400, "Enter a valid " + (httpsOnly ? "HTTPS" : "HTTP or HTTPS") + " URL.");
  }
}

export function normalizeDomain(value) {
  const url = webUrl(value.includes("://") ? value : "https://" + value);
  return url.hostname.toLowerCase().replace(/\.$/, "");
}

export function safeFileName(input) {
  return cleanInline(input).replace(/[\\/]/g, "_").slice(0, 160) || "attachment";
}

export function csvCell(value) {
  const text = Array.isArray(value) ? value.join("; ") : String(value ?? "");
  const safe = /^[\s\uFEFF]*[=+@-]|^[\t\r\n]/u.test(text) ? "'" + text : text;
  return '"' + safe.replaceAll('"', '""') + '"';
}

export function htmlEscape(text) {
  return String(text).replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  })[char]);
}

export function linePairs(fields) {
  return Object.entries(fields).map(([key, value]) => key + ": " + (Array.isArray(value) ? value.join(", ") : value));
}
