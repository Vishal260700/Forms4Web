import { once } from "node:events";
import { isIP } from "node:net";
import { setImmediate } from "node:timers/promises";
import { json, Router } from "express";
import multer from "multer";
import { z } from "zod";
import { checkAttachmentQuota, checkGlobalStorage } from "./attachment-quota.js";
import { captchaConfig, legacyV3Field, supportsManagedHcaptcha, validateCaptchaSettings, verifyCaptcha } from "./captcha.js";
import { day, plans, spamHistoryCutoff, spamHistoryDays } from "./config.js";
import { maxDeliveryAttempts } from "./dispatch.js";
import { webhookDestination } from "./form-integrations.js";
import { hasWhiteLabel } from "./billing-entitlements.js";
import { allowsCustomNotification, notificationLayouts, previewFieldNames, renderAutoresponse, renderNotification } from "./notification-layouts.js";
import { applyNotificationAddresses, autoresponseContent, effectiveAddresses, notificationContent, notificationDefaults, notificationIntroductionMode, notificationSchema, parseSubmittedCc, savedAddresses, submissionEmailAddress, validateNotificationIntroduction, validateNotificationLayout } from "./notifications.js";
import { canRetainIndefinitely, retentionMaxDays, submissionAvailableUntil, submissionExpiry, submissionHistoryCutoff } from "./submission-retention.js";
import { readSubmissionUsage } from "./submission-usage.js";
import {
  HttpError, cleanInline, codeDigest, consume, csvCell, digest, emailSchema, htmlEscape, id,
  nameSchema, normalizeDomain, nowIso, parse, randomToken, safeEqual, safeFileName, webUrl,
} from "./primitives.js";

const perMinute = 60_000;
const reserved = new Set([
  "access_key", "botcheck", "redirect", "replyto", "ccemail", "webhook",
  ...Object.values(captchaConfig).map(provider => provider.field),
  "__proto__", "constructor", "prototype",
]);
const publicReserved = new Set([...reserved, "apikey", legacyV3Field]);
const settingsDefaults = {
  domains: [], websiteUrl: "", redirectUrl: "", allowSubmittedRedirect: false, autoresponseMessage: "", autoresponseSubject: "",
  autoresponseSenderName: "", autoresponseLogoUrl: "", autoresponseIncludesSubmission: false,
  advancedSpamFilter: true, spamProtectionLevel: "basic", emailGrouping: true,
  webhookUrl: "", webhookFormat: "json",
  telegramChatId: "", captchaProvider: "none", captchaSecret: "", captchaSiteKey: "", captchaManaged: false,
  allowLegacyRecaptchaV3: false,
  retentionDays: null,
  ...notificationDefaults,
};
const fieldsSchema = z.object({
  name: nameSchema.optional(),
  websiteUrl: z.string().trim().max(2000).optional(),
  domains: z.array(z.string().trim().min(1).max(240)).max(100).optional(),
  recipientEmail: emailSchema.optional(),
  active: z.boolean().optional(),
  starred: z.boolean().optional(),
  redirectUrl: z.string().trim().max(2000).optional(),
  allowSubmittedRedirect: z.boolean().optional(),
  autoresponseMessage: z.string().trim().max(1500).optional(),
  autoresponseSubject: z.string().trim().max(160).optional(),
  autoresponseSenderName: z.string().trim().max(100).optional(),
  autoresponseLogoUrl: z.string().trim().max(2000).optional(),
  autoresponseIncludesSubmission: z.boolean().optional(),
  advancedSpamFilter: z.boolean().optional(),
  spamProtectionLevel: z.enum(["basic", "strict"]).optional(),
  emailGrouping: z.boolean().optional(),
  webhookUrl: z.string().trim().max(2000).optional(),
  webhookFormat: z.enum(["json", "slack", "discord", "telegram"]).optional(),
  telegramChatId: z.string().trim().max(32).optional(),
  captchaProvider: z.enum(["none", ...Object.keys(captchaConfig)]).optional(),
  captchaManaged: z.boolean().optional(),
  allowLegacyRecaptchaV3: z.boolean().optional(),
  captchaSecret: z.string().trim().max(500).optional(),
  captchaSiteKey: z.string().trim().max(200).regex(/^[A-Za-z0-9_-]*$/).optional(),
  retentionDays: z.union([z.number().int().min(1).max(retentionMaxDays), z.literal("forever")]).nullable().optional(),
  ...notificationSchema,
});
const creationFields = { workspace: z.uuid().optional(), requestId: z.uuid().optional() };
const createSchema = fieldsSchema.extend({
  ...creationFields,
  name: nameSchema,
  templateSlug: z.enum([
    "basic-html-contact-form", "ajax-contact-form", "multi-step-nps-form", "multistep-survey-form",
    "javascript-form-validation", "contact-form-popup-widget", "popover-feedback-widget", "file-upload-form",
    "javascript-file-upload-form", "multi-column-contact-form", "masked-phone-input-form", "dark-mode-contact-form",
    "raw-contact-form",
  ]).optional(),
});
const dashboardTestSchema = z.strictObject({ message: z.string().trim().min(1).max(2000) });
const maxPreviewFields = 10;
const previewSchema = fieldsSchema.pick({
  recipientEmail: true, recipientEmails: true, ccEmails: true, bccEmails: true, emailGrouping: true,
  notificationSubject: true, notificationSenderName: true, notificationIntro: true, notificationIntroMode: true,
  notificationLayout: true, notificationHtml: true, notificationLogoUrl: true, autoresponseMessage: true, autoresponseSubject: true,
  autoresponseSenderName: true, autoresponseLogoUrl: true, autoresponseIncludesSubmission: true,
}).extend({
  type: z.enum(["notification", "autoresponse"]).default("notification"),
  sampleFields: z.array(z.strictObject({ name: z.string().trim().min(1).max(100), value: z.string().max(1000) })).max(maxPreviewFields).optional(),
});
const previewFields = Object.freeze({ name: "Sam Patel", email: "sam@example.com", message: "Could you send more information?" });
const previewSubmissionId = "a1b2c3d4";
const templatePreviewSchema = z.strictObject({ notificationLayout: z.enum(notificationLayouts) });
const exampleCustomTemplate = "<h1>{{form.name}}</h1><p>From <strong>{field:name}</strong></p><blockquote>{field:message}</blockquote><p>{field:email}</p>";
const mailboxSchema = z.object({ folder: z.enum(["inbox", "spam"]).default("inbox") });
const spamViewSchema = z.strictObject({ through: z.iso.datetime({ precision: 3 }) });
const analyticsSchema = z.object({ days: z.coerce.number().int().min(1).max(90).default(30) });
const activityTimeZone = z.string().max(80).refine(value => {
  if (!/^[a-z][a-z0-9_+/-]*$/i.test(value)) return false;
  try { new Intl.DateTimeFormat("en", { timeZone: value }); return true; } catch { return false; }
}, "Choose a valid time zone.").optional();
const workspaceActivityDays = z.enum(["7", "30"]);
const maxExportFields = 200;
const exportMetadata = [
  { id: "meta:created_at", label: "Submitted at", selected: true, read: row => row.created_at },
  { id: "meta:delivery_status", label: "Delivery status", selected: false, read: row => row.delivery_status },
];
const exportSelection = z.array(z.string().min(1).max(106)).min(1).max(maxExportFields + exportMetadata.length);
const moveSubmissionSchema = z.object({ folder: z.enum(["inbox", "spam"]) });
const mailboxIds = z.array(z.string().min(1).max(200)).min(1).max(50).transform(ids => [...new Set(ids)]);
const bulkMailboxSchema = mailboxSchema.extend({
  action: z.enum(["spam", "restore", "delete"]), ids: mailboxIds,
}).strict().refine(({ folder, action }) => action === "delete" || (action === "spam" ? folder === "inbox" : folder === "spam"),
  "Choose an action for the current folder.");
const duplicateSchema = z.object({ ...creationFields, name: nameSchema.optional() });
const formDeletionConfirmation = z.string().min(1).max(100).optional();
const reorderSchema = z.object({ relativeTo: z.uuid(), placement: z.enum(["before", "after"]) });
const formOrderBatchSize = 400;
const cursorSchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).max(1_000_000).default(0),
});
const inboxListSchema = cursorSchema.extend({
  ...mailboxSchema.shape,
  sort: z.enum(["newest", "oldest"]).default("newest"),
  days: z.coerce.number().int().min(1).max(365).optional(),
  delivery: z.enum(["queued", "delivered", "failed", "canceled", "quarantined", "restored"]).optional(),
});
const inboxSearchSchema = inboxListSchema.extend({
  q: z.string().trim().min(1).max(120),
  field: z.string().min(1).max(100).optional(),
}).strict();
const exportFilterSchema = z.strictObject({
  sort: inboxListSchema.shape.sort, days: inboxListSchema.shape.days, delivery: inboxListSchema.shape.delivery,
  q: inboxSearchSchema.shape.q.optional(), field: inboxSearchSchema.shape.field,
}).refine(({ q, field }) => !field || Boolean(q), "A field filter requires a search term.");
const searchBatchSize = 100;
const submissionRange = {
  from: z.iso.datetime({ offset: true }).optional(),
  to: z.iso.datetime({ offset: true }).optional(),
};
const rangeSchema = cursorSchema.extend(submissionRange);
const machineListSchema = z.strictObject({
  ...submissionRange,
  form_id: z.uuid(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z.string().regex(/^[A-Za-z0-9_-]{1,512}\.[A-Za-z0-9_-]{43}$/).optional(),
});
const machineCursorSchema = z.tuple([z.iso.datetime({ offset: true }), z.string().min(1).max(200)]);
const machineAttachmentCount = 10;
const machineAttachmentBytes = 5_000_000;
const machineAttachmentLimit = 4 * Math.ceil(machineAttachmentBytes / 3);
const machineInlineText = limit => z.string().trim().max(limit).transform(cleanInline)
  .pipe(z.string().min(1)).optional();
const machineSubmissionSchema = z.strictObject({
  form_id: z.uuid(),
  fields: z.custom(value => Boolean(value) && typeof value === "object" && !Array.isArray(value), "Provide an object of form fields."),
  subject: machineInlineText(160),
  from_name: machineInlineText(100),
  preheader: machineInlineText(160),
  replyto: emailSchema.optional(),
  cc: emailSchema.optional(),
  bcc: emailSchema.optional(),
  captcha_token: z.string().trim().min(1).max(4096).optional(),
  metadata: z.strictObject({
    ip: z.string().trim().max(45).refine(address => !address.includes("%") && isIP(address) > 0, "Enter a valid IPv4 or IPv6 address.")
      .transform(address => address.toLowerCase()).optional(),
    user_agent: machineInlineText(512),
    site_url: z.string().trim().min(1).max(2000).optional(),
  }).optional(),
  attachments: z.array(z.strictObject({
    filename: z.string().trim().min(1).max(255),
    content: z.string().min(4).max(machineAttachmentLimit),
    content_type: z.string().max(120).regex(/^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i).optional(),
  })).max(machineAttachmentCount).default([]),
});
const machineJson = json({ limit: 7_500_000, inflate: false });
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10_000_000, files: 3, fields: 100, fieldSize: 20_000, fieldNameSize: 100, parts: 103 },
});
const jsonMediaType = "application/json";
const recordResult = "Your message was received.";
const receiptLease = 30_000;
const visibleSubmission = "(expires_at IS NULL OR expires_at > ?)";
const submissionRangeFilter = `AND (CAST(? AS TEXT) IS NULL OR created_at >= ?)
  AND (CAST(? AS TEXT) IS NULL OR created_at <= ?)`;

function suggestedPreviewFields(fields, text, html) {
  return previewFieldNames(text, html)
    .filter(name => name && name.length <= 100 && name === cleanInline(name) && !publicReserved.has(name))
    .slice(0, maxPreviewFields)
    .map(name => ({ name, value: Object.hasOwn(fields, name) ? fields[name] : "" }));
}

function submissionDateRange(from, to) {
  const start = from ? new Date(from).toISOString() : null;
  const end = to ? new Date(to).toISOString() : null;
  if (start && end && start > end) throw new HttpError(400, "The start date must come before the end date.");
  return [start, end];
}

function wantsHtml(req) {
  return !req.is(jsonMediaType) && (req.get("accept") ?? "").includes("text/html");
}

function normalizeSearchText(text) {
  return text.normalize("NFKC").toLowerCase();
}

function printResult(res, status, message, success, home) {
  const heading = success ? "Thanks for reaching out" : "Your message could not be sent";
  const accent = success ? "#d2eddd" : "#ffdc83";
  res.status(status).type("html").send(`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex">
    <title>${heading} · Forms4Web</title>
    <style>
      *{box-sizing:border-box}body{margin:0;display:grid;min-height:100vh;place-items:center;padding:22px;background:#f8f1fb;color:#281d37;font:16px/1.55 system-ui,sans-serif}
      main{width:min(100%,34rem);padding:clamp(22px,5vw,42px);border:1.5px solid #281d37;border-radius:17px;background:#fffdfb;box-shadow:5px 5px #281d37}
      a{display:inline-flex;align-items:center;gap:8px;color:#281d37;text-decoration:none;font-weight:800}a:hover{text-decoration:underline}a:focus-visible{outline:3px solid #7040a4;outline-offset:4px}
      a span{display:grid;place-items:center;width:28px;height:28px;border:1px solid #281d37;border-radius:7px;background:${accent}}
      h1{margin:20px 0 8px;font-size:clamp(1.85rem,7vw,2.9rem);line-height:1.05;letter-spacing:-.045em}p{margin:0;overflow-wrap:anywhere;color:#62566e}
    </style>
  </head>
  <body><main><a href="${htmlEscape(home)}"><span aria-hidden="true">4</span>Forms4Web</a><h1>${heading}</h1><p>${htmlEscape(message)}</p></main></body>
</html>`);
}

function normalizeSettings(old, input, plan, managedHcaptcha) {
  const settings = { ...old };
  for (const key of Object.keys(settingsDefaults)) {
    if (input[key] !== undefined) settings[key] = input[key];
  }
  if (input.domains) {
    const previous = new Set(old.domains);
    settings.domains = [...new Set(input.domains.map(value => {
      const hostname = normalizeDomain(value);
      const validDns = hostname.length <= 253 && hostname.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label));
      if (!previous.has(hostname) && !validDns && isIP(hostname.replace(/^\[|\]$/g, "")) !== 6) {
        throw new HttpError(400, "Use an exact hostname for each allowed site. List subdomains individually.");
      }
      return hostname;
    }))];
  }
  if (input.websiteUrl) {
    const website = input.websiteUrl;
    const local = /^(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:[/?#]|$)/i.test(website);
    const url = webUrl(website.includes("://") ? website : `${local ? "http" : "https"}://${website}`);
    settings.websiteUrl = url.href;
  }
  if (input.retentionDays === "forever" && input.retentionDays !== old.retentionDays && !canRetainIndefinitely(plan)) {
    throw new HttpError(403, "Indefinite retention is available on Pro and Agency.");
  }
  if (input.allowSubmittedCc && !old.allowSubmittedCc && plans[plan].notificationRecipients <= 1) {
    throw new HttpError(403, "CC from website submissions requires a paid plan.");
  }
  if (settings.redirectUrl) settings.redirectUrl = webUrl(settings.redirectUrl).href;
  if (plan === "free" && ["webhookUrl", "webhookFormat"].some(
    key => input[key] !== undefined && input[key] !== old[key] && input[key] !== settingsDefaults[key],
  )) {
    throw new HttpError(403, "Webhooks require a paid plan.");
  }
  if (!plans[plan].autoresponders && input.autoresponseMessage && input.autoresponseMessage !== old.autoresponseMessage) {
    throw new HttpError(403, "Autoresponders are available on Pro and Agency.");
  }
  const replyOptions = ["autoresponseSubject", "autoresponseSenderName", "autoresponseLogoUrl", "autoresponseIncludesSubmission"];
  if (!plans[plan].autoresponders && replyOptions.some(key => input[key] && input[key] !== old[key])) {
    throw new HttpError(403, "Autoresponders are available on Pro and Agency.");
  }
  if (input.autoresponseLogoUrl) settings.autoresponseLogoUrl = webUrl(input.autoresponseLogoUrl, { httpsOnly: true }).href;
  if (settings.webhookUrl && ["webhookUrl", "webhookFormat", "telegramChatId"].some(key => settings[key] !== old[key])) {
    settings.webhookUrl = webhookDestination(settings.webhookUrl, settings.webhookFormat, settings.telegramChatId).url;
  }
  validateCaptchaSettings(settings, old, input, plan, managedHcaptcha);
  validateNotificationLayout(settings, input, plan);
  validateNotificationIntroduction(settings, old, input, plan);
  return settings;
}

function submissionFields(input, reservedNames = reserved) {
  const entries = Object.entries(input).filter(([key]) => !reservedNames.has(key));
  if (entries.length > 100) throw new HttpError(400, "The submission includes too many fields.");
  const fields = Object.create(null);
  for (const [rawKey, value] of entries) {
    const key = cleanInline(rawKey);
    if (!key || key.length > 100 || Object.hasOwn(fields, key) || reservedNames.has(key)) {
      throw new HttpError(400, "Use unique field names between 1 and 100 characters.");
    }
    const items = Array.isArray(value) ? value : [value];
    if (items.length > 25 || items.some(item => !["string", "number", "boolean"].includes(typeof item))) {
      throw new HttpError(400, "Form fields must contain text, numbers, booleans or a list of these values.");
    }
    if (items.some(item => String(item).length > 20_000)) throw new HttpError(400, "A field exceeds the text limit.");
    fields[key] = value;
  }
  return fields;
}

function sourceAddress(req) {
  return req.get("origin") ?? req.get("referer");
}

function sourceDomain(req) {
  const input = sourceAddress(req);
  if (!input || input === "null") return null;
  try { return normalizeDomain(input); } catch { return null; }
}

function submittedRedirect(req, settings) {
  if (settings.allowSubmittedRedirect !== true) return;
  const requested = req.body.redirect;
  const source = sourceAddress(req);
  if (!source || typeof requested !== "string" || requested.length > 2000 || !/^https:\/\//i.test(requested)) return;
  try {
    const target = webUrl(requested, { httpsOnly: true });
    const origin = webUrl(source, { httpsOnly: true }).origin;
    if (target.origin === origin && target.href.length <= 2000) return target.href;
  } catch (error) {
    if (!(error instanceof HttpError)) throw error;
  }
}

function requirePermittedDomain(settings, source) {
  if (settings.domains.length && (!source || !settings.domains.includes(source))) {
    throw new HttpError(403, "This website is not authorized to submit to the form.");
  }
}

function decodeMachineFiles(attachments) {
  let total = 0;
  return attachments.map(({ filename, content, content_type: type }) => {
    const buffer = Buffer.from(content, "base64");
    if (!buffer.length || buffer.toString("base64") !== content) {
      throw new HttpError(400, "Encode attachment content as standard padded base64.");
    }
    total += buffer.length;
    if (total > machineAttachmentBytes) {
      throw new HttpError(413, "This submission exceeds the form's attachment limits.");
    }
    return { originalname: filename, buffer, size: buffer.length, mimetype: type || "application/octet-stream" };
  });
}

function spamReason(fields, settings) {
  if (settings.advancedSpamFilter === false) return null;
  const strict = settings.spamProtectionLevel === "strict";
  for (const value of Object.values(fields).flat()) {
    if (typeof value !== "string") continue;
    const links = value.match(/https?:\/\/[^\s<>"']+/gi) ?? [];
    if (links.length >= (strict ? 5 : 12)) return "Unusually many links in a single field";
  }
  return null;
}

function fileContentType(file) {
  return /^[a-z0-9.+-]+\/[a-z0-9.+-]+$/i.test(file.mimetype) ? file.mimetype : "application/octet-stream";
}

function receiptInProgress() {
  const error = new HttpError(409, "A submission with this Idempotency-Key is still processing. Try again shortly.");
  error.retryAfter = 1;
  return error;
}

export function createForms(config, store, dispatch, auth, readKeys, googleSheets, formIntegrations, analytics) {
  const { db, pack, unpack, transaction } = store;
  const { requireSession, requireOwner, requireFormManager, protectMutation } = auth;
  const privateRouter = Router();
  const publicRouter = Router();
  const machineRouter = Router();
  let uploading = 0;
  let searching = 0;
  const workspaceSearches = new Map();

  const formOrder = " ORDER BY sort_order ASC, created_at DESC, id DESC";
  const sequence = db.dialect === "postgres" ? "sequence" : "rowid";
  const cursorSecret = config.AUTH_SECRET ?? randomToken();

  function readFormSettings(encoded) {
    return { ...settingsDefaults, ...unpack(encoded) };
  }

  function formCounts(asOf, plan, columns = "forms.*") {
    const history = plan ? " AND created_at >= ?" : "";
    return {
      query: `SELECT ${columns}, (SELECT count(*) FROM submissions
        WHERE form_id = forms.id AND spam_at IS NULL AND ${visibleSubmission}${history}) AS submission_count FROM forms`,
      values: plan ? [asOf, submissionHistoryCutoff(plan, asOf)] : [asOf],
    };
  }

  function viewForm(row, { role, canManageForms }) {
    const saved = unpack(row.settings);
    const {
      captchaSecret, webhookSigningSecret, notificationRecipients, notificationCc, notificationBcc,
      notificationHtml, notificationLogoUrl, ...settings
    } = { ...settingsDefaults, ...saved };
    const managedHcaptchaAvailable = supportsManagedHcaptcha(settings, config.managedHcaptcha);
    return {
      ...settings,
      notificationIntroMode: notificationIntroductionMode(settings),
      id: row.id, name: row.name, accessKey: row.access_key, recipientEmail: row.recipient_email,
      websiteUrl: saved.websiteUrl ?? saved.domains?.[0] ?? "",
      recipientEmails: canManageForms ? [row.recipient_email, ...(notificationRecipients ?? [])] : undefined,
      ccEmails: canManageForms ? notificationCc ?? [] : undefined,
      bccEmails: canManageForms ? notificationBcc ?? [] : undefined,
      notificationHtml: canManageForms ? notificationHtml ?? "" : undefined,
      notificationLogoUrl: canManageForms ? notificationLogoUrl ?? "" : undefined,
      managedHcaptchaAvailable,
      captchaSiteKey: settings.captchaManaged
        ? (managedHcaptchaAvailable ? config.managedHcaptcha.siteKey : "") : settings.captchaSiteKey,
      active: Boolean(row.active), starred: Boolean(row.starred),
      submissionCount: row.submission_count, createdAt: row.created_at,
      hasCaptchaSecret: Boolean(captchaSecret),
      webhookUrl: role === "owner" ? settings.webhookUrl : "",
      webhookSigningSecret: role === "owner" ? webhookSigningSecret : undefined,
      telegramChatId: role === "owner" ? settings.telegramChatId : "",
    };
  }

  async function findForm(formId, workspace, { query = "SELECT * FROM forms", values = [] } = {}) {
    const form = await db.prepare(query + " WHERE id = ? AND workspace = ?").get(...values, formId, workspace);
    if (!form) throw new HttpError(404, "Form not found.");
    return form;
  }

  function listDashboardForms({ workspace, plan }) {
    const { query, values } = formCounts(nowIso(), plan);
    return db.prepare(query + " WHERE workspace = ?" + formOrder).all(...values, workspace);
  }

  async function insertForm({ formId, workspace, name, recipient, settings, active, starred = false }) {
    const { position } = await db.prepare("SELECT COALESCE(MIN(sort_order), 1) - 1 AS position FROM forms WHERE workspace = ?")
      .get(workspace);
    await db.prepare(`
      INSERT INTO forms (id, workspace, access_key, name, recipient_email, settings, active, created_at, starred, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(formId, workspace, id(), name, recipient, pack(settings), Number(active), nowIso(), Number(starred), position);
    return { ...await findForm(formId, workspace), submission_count: 0 };
  }

  async function createFormOnce(actor, input, sourceId, create) {
    const { workspace: expectedWorkspace, requestId, ...details } = input;
    const { workspace, id: user } = actor;
    if (expectedWorkspace !== undefined && expectedWorkspace !== workspace) {
      throw new HttpError(412, "The active workspace changed. Restore the workspace shown here to continue.");
    }
    if (!requestId) await consume(db, "create-form:" + workspace, 60, perMinute);
    return transaction(async () => {
      const formId = id();
      if (requestId) {
        const now = Date.now();
        const fingerprint = digest(JSON.stringify([sourceId, details]));
        // Keep the receipt even if the resulting form is deleted, so a delayed retry cannot recreate it.
        const reserved = await db.prepare(`
          INSERT INTO form_creation_receipts (workspace, user_id, request_id, request_digest, form_id, expires_at)
          VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (workspace, user_id, request_id) DO UPDATE SET
            request_digest = excluded.request_digest, form_id = excluded.form_id, expires_at = excluded.expires_at
          WHERE form_creation_receipts.expires_at <= ? RETURNING form_id
        `).get(workspace, user, requestId, fingerprint, formId, now + day, now);
        if (!reserved) {
          const receipt = await db.prepare(`
            SELECT request_digest, form_id FROM form_creation_receipts WHERE workspace = ? AND user_id = ? AND request_id = ?
          `).get(workspace, user, requestId);
          if (receipt.request_digest !== fingerprint) {
            throw new HttpError(409, "This request already created a form with different details. Check the forms list before starting over.");
          }
          const counts = formCounts(nowIso(), actor.plan);
          const form = await db.prepare(counts.query + " WHERE id = ? AND workspace = ?").get(...counts.values, receipt.form_id, workspace);
          if (!form) throw new HttpError(410, "The form created by this request has been deleted. Open a new dialog to start over.");
          return form;
        }
        await consume(db, "create-form:" + workspace, 60, perMinute);
      }
      return create(formId, details);
    });
  }

  function machineForm(row) {
    return {
      id: row.id, name: row.name, active: Boolean(row.active),
      submissionCount: row.submission_count, createdAt: row.created_at,
    };
  }

  async function submissionAttachments(ids, parameters) {
    const files = await db.prepare(`
      SELECT id, submission_id, file_name, content_type, size
      FROM attachments WHERE submission_id IN (${parameters}) ORDER BY ${sequence}
    `).all(...ids);
    const attachments = new Map(ids.map(id => [id, []]));
    for (const { id, submission_id, file_name, content_type, size } of files) {
      attachments.get(submission_id).push({ id, name: file_name, contentType: content_type, size });
    }
    return attachments;
  }

  async function viewSubmissions(rows, { includeMetadata = false } = {}) {
    if (!rows.length) return [];
    const ids = rows.map(row => row.id);
    const parameters = ids.map(() => "?").join(", ");
    const [attachments, jobs] = await Promise.all([
      submissionAttachments(ids, parameters),
      db.prepare(`
        SELECT id, submission_id, kind, status, attempts, CASE WHEN kind = 'webhook' THEN payload END AS destination
        FROM dispatch_jobs WHERE submission_id IN (${parameters}) AND kind IN ('webhook', 'autoresponse', 'google-sheets')
        ORDER BY ${sequence}
      `).all(...ids),
    ]);
    const deliveries = new Map(ids.map(id => [id, []]));
    for (const { submission_id, destination, ...job } of jobs) {
      deliveries.get(submission_id).push({ ...job, ...(destination ? { name: unpack(destination).label } : {}) });
    }
    return rows.map(row => ({
      id: row.id, fields: unpack(row.fields), createdAt: row.created_at, deliveryStatus: row.delivery_status,
      spamAt: row.spam_at, spamReason: row.spam_reason,
      attachments: attachments.get(row.id),
      deliveries: deliveries.get(row.id),
      ...(includeMetadata && row.attribution ? { metadata: unpack(row.attribution) } : {}),
    }));
  }

  async function viewSubmission(row, plan) {
    const [submission] = await viewSubmissions([row], { includeMetadata: true });
    if (plan) submission.availableUntil = submissionAvailableUntil(row.expires_at, row.spam_at, plan);
    return submission;
  }

  function mailboxFilter(folder, plan, asOf) {
    const visibility = " AND " + visibleSubmission;
    if (folder === "inbox") return {
      filter: visibility + " AND spam_at IS NULL AND created_at >= ?",
      values: [asOf, submissionHistoryCutoff(plan, asOf)],
    };
    return { filter: visibility + " AND spam_at BETWEEN ? AND ?", values: [asOf, spamHistoryCutoff(plan, asOf), asOf] };
  }

  async function mailboxSelection(formId, { filter, values }, selection, columns) {
    const placeholders = selection.map(() => "?").join(", ");
    const rows = await db.prepare(`SELECT ${columns} FROM submissions WHERE form_id = ? ${filter}
      AND id IN (${placeholders}) ORDER BY id`).all(formId, ...values, ...selection);
    if (rows.length !== selection.length) throw new HttpError(404, "Some selected submissions are no longer in this folder. Refresh the list and try again.");
    return rows;
  }

  function mailboxView(mailbox, { folder, days, delivery, sort }, asOf) {
    const timestamp = folder === "spam" ? "spam_at" : "created_at";
    const direction = sort === "oldest" ? "ASC" : "DESC";
    const values = [...mailbox.values];
    let filter = mailbox.filter;
    if (days) {
      filter += ` AND ${timestamp} >= ?`;
      values.push(new Date(Date.parse(asOf) - days * day).toISOString());
    }
    if (delivery) {
      filter += " AND delivery_status = ?";
      values.push(delivery);
    }
    return { filter, values, timestamp, direction };
  }

  function throughTime(view, asOf) {
    return { ...view, filter: view.filter + ` AND ${view.timestamp} <= ?`, values: [...view.values, asOf] };
  }

  function mailboxMatcher(term, field) {
    if (!term) return null;
    const query = normalizeSearchText(term);
    const matches = value => {
      if (value === null) return false;
      const text = typeof value === "object" ? JSON.stringify(value) : String(value);
      return normalizeSearchText(text).includes(query);
    };
    return fields => field === undefined ? Object.values(fields).some(matches)
      : Object.hasOwn(fields, field) && matches(fields[field]);
  }

  async function* mailboxRows(res, formId, { filter, values, timestamp = "created_at", direction = "DESC" }, batchSize = 50) {
    const query = "SELECT id, fields, created_at, spam_at, spam_reason, delivery_status FROM submissions WHERE form_id = ?" + filter;
    const order = ` ORDER BY ${timestamp} ${direction}, id ${direction} LIMIT ?`;
    const operator = direction === "ASC" ? ">" : "<";
    const first = db.prepare(query + order);
    const next = db.prepare(query + ` AND (${timestamp}, id) ${operator} (?, ?)` + order);
    let after;
    while (!res.destroyed) {
      const rows = after ? await next.all(formId, ...values, ...after, batchSize) : await first.all(formId, ...values, batchSize);
      if (res.destroyed) return;
      yield* rows;
      if (rows.length < batchSize) return;
      const last = rows.at(-1);
      after = [last[timestamp], last.id];
      await setImmediate();
    }
  }

  async function* exportRows(res, formId, view, matches) {
    for await (const row of mailboxRows(res, formId, view)) {
      if (res.destroyed) return;
      const fields = unpack(row.fields);
      if (!matches || matches(fields)) yield { row, fields };
    }
  }

  async function exportFieldNames(entries) {
    const keys = new Set();
    for await (const { fields } of entries) {
      for (const key of Object.keys(fields)) {
        keys.add(key);
        if (keys.size >= maxExportFields) return [...keys];
      }
    }
    return [...keys];
  }

  function decodeCsvInput(input, message) {
    if (typeof input !== "string") return input;
    try { return JSON.parse(input); }
    catch { throw new HttpError(400, message); }
  }

  function resolveExportColumns(input) {
    const selections = decodeCsvInput(input, "Choose valid fields to export.");
    return [...new Set(parse(exportSelection, selections))].map(key => {
      const metadata = exportMetadata.find(field => field.id === key);
      if (metadata) return metadata;
      if (!key.startsWith("field:") || key.length === 6) throw new HttpError(400, "Choose valid fields to export.");
      const name = key.slice(6);
      return { label: name, read: (_row, fields) => Object.hasOwn(fields, name) ? fields[name] : undefined };
    });
  }

  async function fullExportColumns(entries) {
    const keys = await exportFieldNames(entries);
    return [
      { label: "id", read: row => row.id },
      { label: "created_at", read: row => row.created_at },
      { label: "delivery_status", read: row => row.delivery_status },
      ...keys.map(label => ({ label, read: (_row, fields) => fields[label] })),
      { label: "fields_json", read: (_row, fields) => JSON.stringify(fields) },
    ];
  }

  async function sendMailboxCsv(res, folder, columns, entries) {
    if (res.destroyed) return;
    res.attachment(folder === "spam" ? "forms4web-spam.csv" : "forms4web-submissions.csv").type("text/csv; charset=utf-8");
    res.write(columns.map(column => csvCell(column.label)).join(",") + "\r\n");
    const closed = once(res, "close").catch(() => {});
    const controller = new AbortController();
    void closed.then(() => controller.abort());
    try {
      for await (const { row, fields } of entries) {
        if (res.destroyed) return;
        const csvLine = columns.map(column => csvCell(column.read(row, fields))).join(",") + "\r\n";
        if (!res.write(csvLine)) await once(res, "drain", { signal: controller.signal });
      }
    } catch (error) {
      if (res.destroyed) return;
      throw error;
    }
    res.end();
  }

  async function findSubmission(req, columns = "*") {
    const asOf = nowIso();
    const { workspace, plan } = req.actor;
    const form = await findForm(req.params.id, workspace, { query: "SELECT id FROM forms" });
    const submission = await db.prepare(
      `SELECT ${columns} FROM submissions WHERE id = ? AND form_id = ? AND ${visibleSubmission}
      AND ((spam_at IS NULL AND created_at >= ?) OR spam_at >= ?)`,
    ).get(req.params.submissionId, form.id, asOf, submissionHistoryCutoff(plan, asOf), spamHistoryCutoff(plan, asOf));
    if (!submission) throw new HttpError(404, "Submission not found.");
    return submission;
  }

  function dashboardWorkspace(req) {
    const workspace = req.actor.workspace;
    if (req.query.workspace !== undefined && req.query.workspace !== workspace) {
      throw new HttpError(409, "The active workspace changed. Reload the page to continue.");
    }
    return workspace;
  }

  privateRouter.get("/dashboard", requireSession, async (req, res) => {
    const workspace = dashboardWorkspace(req);
    const includeOverview = req.query.include === "overview";
    const timeZone = parse(activityTimeZone, req.query.timeZone);
    const activityDays = parse(workspaceActivityDays.optional(), req.query.days);
    const asOf = new Date(Date.now());
    const summary = await transaction(async () => {
      const current = await db.prepare(`
        SELECT workspaces.plan, totals.submissions, totals.spam
          ${includeOverview ? ", (SELECT count(*) FROM forms WHERE forms.workspace = workspaces.id) AS form_count" : ""}
        FROM workspaces LEFT JOIN workspace_activity_totals totals ON totals.workspace = workspaces.id
        WHERE workspaces.id = ?
      `).get(workspace);
      if (!current) throw new HttpError(409, "The active workspace changed. Reload the page to continue.");
      const history = await analytics.readWorkspaceMonths(workspace, asOf, includeOverview, timeZone);
      const overview = { ...history, totalSubmissions: current.submissions ?? 0, totalSpam: current.spam ?? 0 };
      if (activityDays) overview.dailyActivity = await analytics.readWorkspace(workspace, Number(activityDays), timeZone, asOf);
      if (includeOverview) {
        overview.usage = await readSubmissionUsage(db, workspace, current.plan, asOf);
        const { query, values } = formCounts(asOf.toISOString(), current.plan, "forms.id, forms.name, forms.active, forms.created_at");
        const forms = await db.prepare(query + " WHERE workspace = ?" + formOrder + " LIMIT 5").all(...values, workspace);
        overview.formCount = current.form_count;
        overview.forms = forms.map(row => ({
          id: row.id, name: row.name, active: Boolean(row.active), createdAt: row.created_at, submissionCount: row.submission_count,
        }));
      }
      return overview;
    }, { readOnly: true });
    res.json(summary);
  });

  privateRouter.get("/dashboard/usage", requireSession, async (req, res) => {
    const workspace = dashboardWorkspace(req);
    res.json({ usage: await readSubmissionUsage(db, workspace, req.actor.plan) });
  });

  privateRouter.get("/dashboard/activity", requireSession, async (req, res) => {
    const workspace = dashboardWorkspace(req);
    const { days, timeZone } = parse(z.object({ days: workspaceActivityDays.default("7"), timeZone: activityTimeZone }), req.query);
    res.json(await analytics.readWorkspace(workspace, Number(days), timeZone));
  });

  privateRouter.get("/forms", requireSession, async (req, res) => {
    dashboardWorkspace(req);
    const rows = await listDashboardForms(req.actor);
    res.json({ forms: rows.map(row => viewForm(row, req.actor)) });
  });

  privateRouter.post("/forms", protectMutation, requireSession, requireFormManager, async (req, res) => {
    const input = parse(createSchema, req.body);
    const { workspace, email, plan } = req.actor;
    const form = await createFormOnce(req.actor, input, null, async (formId, details) => {
      const settings = normalizeSettings({
        ...settingsDefaults, retentionDays: retentionMaxDays,
        notificationIntroMode: "default", notificationLayout: "summary", webhookSigningSecret: randomToken(),
      }, details, plan, config.managedHcaptcha);
      if (details.templateSlug) settings.templateSlug = details.templateSlug;
      const recipient = await applyNotificationAddresses(db, workspace, plan, email, settings, details);
      return insertForm({ formId, workspace, name: details.name, recipient, settings, active: details.active !== false, starred: details.starred });
    });
    res.status(201).json({ form: viewForm(form, req.actor) });
  });

  privateRouter.get("/forms/:id", requireSession, async (req, res) => {
    const { workspace, plan, canManageForms } = req.actor;
    const form = await findForm(req.params.id, workspace, formCounts(nowIso(), plan));
    const details = viewForm(form, req.actor);
    if (canManageForms) details.activeIntegrationCount = await formIntegrations.activeCount({ ...form, plan }, Boolean(config.googleSheets));
    res.json({ form: details });
  });

  privateRouter.get("/forms/:id/analytics", requireSession, async (req, res) => {
    const form = await findForm(req.params.id, req.actor.workspace);
    const { days } = parse(analyticsSchema, req.query);
    res.json(await analytics.read(form.id, days));
  });

  privateRouter.patch("/forms/:id", protectMutation, requireSession, requireFormManager, async (req, res) => {
    const input = parse(fieldsSchema, req.body);
    const workspace = dashboardWorkspace(req);
    const { plan } = req.actor;
    const form = await transaction(async () => {
      const old = await findForm(req.params.id, workspace);
      const previous = readFormSettings(old.settings);
      const settings = normalizeSettings(previous, input, plan, config.managedHcaptcha);
      if (settings.webhookUrl && !previous.webhookUrl) await formIntegrations.requireCapacity({ ...old, plan });
      const recipient = await applyNotificationAddresses(db, workspace, plan, old.recipient_email, settings, input);
      await db.prepare(`
        UPDATE forms SET name = ?, recipient_email = ?, settings = ?, active = ?, starred = ?
        WHERE id = ? AND workspace = ?
      `).run(input.name ?? old.name, recipient, pack(settings),
        input.active === undefined ? old.active : Number(input.active),
        input.starred === undefined ? old.starred : Number(input.starred), old.id, workspace);
      return await findForm(old.id, workspace, formCounts(nowIso(), plan));
    });
    res.json({ form: viewForm(form, req.actor) });
  });

  privateRouter.post("/forms/:id/notification-template-preview", protectMutation, requireSession, requireFormManager, async (req, res) => {
    const { notificationLayout: layout } = parse(templatePreviewSchema, req.body);
    await findForm(req.params.id, req.actor.workspace);
    const formName = "Website contact form";
    const subject = "New submission for " + formName;
    const message = renderNotification({
      layout, formName, fields: previewFields, inboxUrl: "#", preview: true,
      intro: "A new response came in from your website.", notificationHtml: exampleCustomTemplate,
    }, false, true);
    res.json({ subject, ...message });
  });

  privateRouter.post("/forms/:id/notification-preview", protectMutation, requireSession, requireFormManager, async (req, res) => {
    const { type, sampleFields, ...draft } = parse(previewSchema, req.body);
    const { workspace, plan } = req.actor;
    const form = await findForm(req.params.id, workspace);
    const previous = readFormSettings(form.settings);
    const settings = { ...previous, ...draft };
    const fields = { ...previewFields };
    const usedNames = new Set();
    for (const field of sampleFields ?? []) {
      const name = cleanInline(field.name);
      if (!name || publicReserved.has(name) || usedNames.has(name)) throw new HttpError(400, "Use a unique submission field name for each sample.");
      usedNames.add(name);
      fields[name] = field.value;
    }
    if (type === "autoresponse") {
      if (!plans[plan].autoresponders) throw new HttpError(403, "Autoresponders are available on Pro and Agency.");
      if (!settings.autoresponseMessage) throw new HttpError(400, "Enter a reply message to preview it.");
      const { subject, senderName, ...content } = autoresponseContent(settings, fields, form.name);
      const recipients = await effectiveAddresses(db, workspace, plan, savedAddresses(form.recipient_email, settings), true);
      const sampleEmail = submissionEmailAddress(fields);
      const suggestedFields = suggestedPreviewFields(fields, [settings.autoresponseSubject, settings.autoresponseSenderName, settings.autoresponseMessage]);
      return res.json({
        subject, senderName, senderAddress: config.SMTP_FROM, to: sampleEmail ? [sampleEmail] : [], replyTo: recipients.to[0], suggestedFields,
        ...renderAutoresponse({ ...content, preview: true }),
      });
    }
    validateNotificationLayout(settings, draft, plan);
    validateNotificationIntroduction(settings, previous, draft, plan);
    const primary = await applyNotificationAddresses(db, workspace, plan, form.recipient_email, settings, draft);
    const recipients = await effectiveAddresses(db, workspace, plan, savedAddresses(primary, settings), true);
    const { subject, senderName, ...content } = notificationContent(settings, fields, form.name, { submissionId: previewSubmissionId });
    const replyTo = emailSchema.safeParse(fields.email).data;
    const whiteLabel = await hasWhiteLabel(config, db, workspace, plan);
    const inboxUrl = new URL(`/app/forms/${form.id}/submissions`, config.origin).href;
    const details = { ...content, formName: form.name, fields, inboxUrl, preview: true };
    const customAllowed = allowsCustomNotification(plan);
    const suggestedFields = suggestedPreviewFields(fields, [
      settings.notificationSubject, settings.notificationSenderName,
      notificationIntroductionMode(settings) === "custom" ? settings.notificationIntro : "",
    ], customAllowed ? content.notificationHtml : undefined);
    res.json({ subject, senderName, senderAddress: config.SMTP_FROM, ...recipients, replyTo, suggestedFields,
      ...renderNotification(details, whiteLabel, customAllowed) });
  });

  privateRouter.post("/forms/:id/duplicate", protectMutation, requireSession, requireFormManager, async (req, res) => {
    const input = parse(duplicateSchema, req.body ?? {});
    const { workspace, email, plan } = req.actor;
    const form = await createFormOnce(req.actor, input, req.params.id, async (formId, details) => {
      const source = await findForm(req.params.id, workspace);
      const settings = {
        ...readFormSettings(source.settings),
        webhookUrl: settingsDefaults.webhookUrl,
        webhookFormat: settingsDefaults.webhookFormat,
        telegramChatId: settingsDefaults.telegramChatId,
        webhookSigningSecret: randomToken(),
      };
      const { to, cc, bcc } = await effectiveAddresses(db, workspace, plan, savedAddresses(source.recipient_email, settings), true);
      const recipient = await applyNotificationAddresses(db, workspace, plan, email, settings, { recipientEmails: to, ccEmails: cc, bccEmails: bcc });
      const name = details.name ?? source.name.slice(0, 93).toWellFormed() + " (copy)";
      return insertForm({ formId, workspace, name, recipient, settings, active: Boolean(source.active) });
    });
    res.status(201).json({ form: viewForm(form, req.actor) });
  });

  privateRouter.post("/forms/:id/reorder", protectMutation, requireSession, requireFormManager, async (req, res) => {
    const { relativeTo, placement } = parse(reorderSchema, req.body);
    const { workspace } = req.actor;
    const moved = req.params.id;
    const forms = await transaction(async () => {
      const ordered = await db.prepare("SELECT id, sort_order FROM forms WHERE workspace = ?" + formOrder).all(workspace);
      const from = ordered.findIndex(row => row.id === moved);
      const relative = ordered.findIndex(row => row.id === relativeTo);
      if (from < 0 || relative < 0) throw new HttpError(404, "Form not found.");
      if (moved !== relativeTo) {
        const to = relative + Number(placement === "after") - Number(from < relative);
        if (from !== to) {
          const [item] = ordered.splice(from, 1);
          ordered.splice(to, 0, item);
          // Assign distinct ranks even when older rows have tied positions.
          const changed = ordered.flatMap((row, position) => row.sort_order === position ? [] : [[row.id, position]]);
          for (let offset = 0; offset < changed.length; offset += formOrderBatchSize) {
            const batch = changed.slice(offset, offset + formOrderBatchSize);
            const placeholders = batch.map(() => "(CAST(? AS TEXT), CAST(? AS BIGINT))").join(", ");
            await db.prepare(`
              WITH positions(id, sort_order) AS (VALUES ${placeholders})
              UPDATE forms SET sort_order = positions.sort_order FROM positions
              WHERE forms.workspace = ? AND forms.id = positions.id
            `).run(...batch.flat(), workspace);
          }
        }
      }
      return await listDashboardForms(req.actor);
    });
    res.json({ forms: forms.map(form => viewForm(form, req.actor)) });
  });

  privateRouter.delete("/forms/:id", protectMutation, requireSession, requireOwner, async (req, res) => {
    const { id: formId } = req.params;
    const workspace = dashboardWorkspace(req);
    const confirmation = parse(formDeletionConfirmation, req.body?.confirmation);
    await transaction(async () => {
      // Wait for in-flight submission accounting before capturing the daily aggregates.
      const lock = db.dialect === "postgres" ? " FOR NO KEY UPDATE" : "";
      const form = await db.prepare("SELECT name FROM forms WHERE id = ? AND workspace = ?" + lock).get(formId, workspace);
      if (!form) throw new HttpError(404, "Form not found.");
      if (confirmation !== undefined && confirmation !== form.name) throw new HttpError(409, "The confirmation must match the current form name. Reload the page and try again.");
      await analytics.archiveForm(formId, workspace);
      await db.prepare("DELETE FROM forms WHERE id = ? AND workspace = ?").run(formId, workspace);
    }, { isolation: "read committed" });
    res.json({ ok: true });
  });

  privateRouter.post("/forms/:id/rotate-key", protectMutation, requireSession, requireOwner, async (req, res) => {
    const { workspace, plan } = req.actor;
    const form = await transaction(async () => {
      const updated = await db.prepare("UPDATE forms SET access_key = ? WHERE id = ? AND workspace = ?")
        .run(id(), req.params.id, workspace);
      if (!updated.changes) throw new HttpError(404, "Form not found.");
      return await findForm(req.params.id, workspace, formCounts(nowIso(), plan));
    });
    res.json({ form: viewForm(form, req.actor) });
  });

  async function searchMailbox(res, formId, view, { limit, offset, q, field }) {
    const matches = mailboxMatcher(q, field);
    const rows = [];
    let total = 0;
    for await (const row of mailboxRows(res, formId, view, searchBatchSize)) {
      if (res.destroyed) break;
      if (!matches(unpack(row.fields))) continue;
      if (total >= offset && rows.length < limit) rows.push(row);
      total++;
    }
    return { rows, total };
  }

  async function sendMailbox(req, res, { folder, offset, limit, sort, days, delivery, q, field }) {
    const asOf = nowIso();
    const workspace = dashboardWorkspace(req);
    const { plan } = req.actor;
    const form = await findForm(req.params.id, workspace, folder === "inbox" ? formCounts(asOf, plan) : undefined);
    const mailbox = mailboxFilter(folder, plan, asOf);
    const mailboxWhere = " WHERE form_id = ?" + mailbox.filter;
    const view = mailboxView(mailbox, { folder, days, delivery, sort }, asOf);
    const { timestamp, direction } = view;
    const order = `${timestamp} ${direction}, id ${direction}`;
    const where = " WHERE form_id = ?" + view.filter;
    const folderTotal = folder === "inbox" ? form.submission_count : (await db.prepare("SELECT count(*) AS count FROM submissions" + mailboxWhere)
      .get(form.id, ...mailbox.values)).count;
    let rows;
    let total;
    if (q) {
      const snapshot = folder === "spam" ? view : throughTime(view, asOf);
      ({ rows, total } = await searchMailbox(res, form.id, snapshot, { limit, offset, q, field }));
      if (res.destroyed) return;
    } else {
      rows = await db.prepare("SELECT * FROM submissions" + where + " ORDER BY " + order + " LIMIT ? OFFSET ?")
        .all(form.id, ...view.values, limit, offset);
      total = where === mailboxWhere ? folderTotal : (await db.prepare("SELECT count(*) AS count FROM submissions" + where)
        .get(form.id, ...view.values)).count;
    }
    const submissions = await viewSubmissions(rows);
    if (!res.destroyed) res.json({ submissions, total, folderTotal, limit, offset, spamHistoryDays: spamHistoryDays(plan),
      ...(folder === "spam" && { observedThrough: asOf }),
    });
  }

  privateRouter.get("/forms/:id/submissions", requireSession, async (req, res) => {
    await sendMailbox(req, res, parse(inboxListSchema, req.query));
  });

  async function withMailboxSearch(workspace, operation) {
    const workspaceCount = workspaceSearches.get(workspace) ?? 0;
    if (searching >= 4 || workspaceCount >= 2) throw new HttpError(503, "Search is busy. Try again shortly.");
    searching++;
    workspaceSearches.set(workspace, workspaceCount + 1);
    try {
      await consume(db, "inbox-search:" + workspace, 30, perMinute);
      return await operation();
    } finally {
      searching--;
      const remaining = workspaceSearches.get(workspace) - 1;
      if (remaining > 0) workspaceSearches.set(workspace, remaining);
      else workspaceSearches.delete(workspace);
    }
  }

  privateRouter.post("/forms/:id/submissions/search", protectMutation, requireSession, async (req, res) => {
    const options = parse(inboxSearchSchema, req.body);
    await withMailboxSearch(req.actor.workspace, () => sendMailbox(req, res, options));
  });

  privateRouter.get("/forms/:id/submissions/spam-status", requireSession, async (req, res) => {
    const workspace = dashboardWorkspace(req);
    const form = await findForm(req.params.id, workspace, { query: "SELECT id FROM forms" });
    const { filter, values } = mailboxFilter("spam", req.actor.plan, nowIso());
    const summary = await db.prepare(`
      SELECT count(*) AS total, min(CASE WHEN spam_at > COALESCE((
        SELECT viewed_through FROM spam_folder_views WHERE form_id = ? AND user_id = ?
      ), '') THEN spam_at END) AS "firstNewAt"
      FROM submissions WHERE form_id = ? ${filter}
    `).get(form.id, req.actor.id, form.id, ...values);
    res.json(summary);
  });

  privateRouter.post("/forms/:id/submissions/spam-status", protectMutation, requireSession, async (req, res) => {
    const workspace = dashboardWorkspace(req);
    const { through } = parse(spamViewSchema, req.body);
    const viewedThrough = new Date(Math.min(Date.parse(through), Date.now())).toISOString();
    const saved = await db.prepare(`
      INSERT INTO spam_folder_views (form_id, user_id, viewed_through)
      SELECT forms.id, memberships.user_id, ? FROM forms JOIN memberships ON memberships.workspace = forms.workspace
      WHERE forms.id = ? AND forms.workspace = ? AND memberships.user_id = ? AND memberships.active = 1
      ON CONFLICT (form_id, user_id) DO UPDATE SET viewed_through = CASE
        WHEN excluded.viewed_through > spam_folder_views.viewed_through THEN excluded.viewed_through
        ELSE spam_folder_views.viewed_through END
      RETURNING viewed_through AS "viewedThrough"
    `).get(viewedThrough, req.params.id, workspace, req.actor.id);
    if (!saved) throw new HttpError(404, "Form not found.");
    res.json(saved);
  });

  privateRouter.get("/forms/:id/submissions/export-fields", requireSession, async (req, res) => {
    const asOf = nowIso();
    const form = await findForm(req.params.id, dashboardWorkspace(req));
    const { folder } = parse(mailboxSchema, req.query);
    const fields = await exportFieldNames(exportRows(res, form.id, mailboxFilter(folder, req.actor.plan, asOf)));
    if (res.destroyed) return;
    res.json({
      columns: [
        ...exportMetadata.map(({ id, label, selected }) => ({ id, label, selected })),
        ...fields.map(name => ({ id: "field:" + name, label: name, selected: true })),
      ],
    });
  });

  privateRouter.get("/forms/:id/submissions.csv", requireSession, async (req, res) => {
    const asOf = nowIso();
    const form = await findForm(req.params.id, dashboardWorkspace(req));
    const { folder } = parse(mailboxSchema, req.query);
    const mailbox = mailboxFilter(folder, req.actor.plan, asOf);
    const columns = await fullExportColumns(exportRows(res, form.id, mailbox));
    await sendMailboxCsv(res, folder, columns, exportRows(res, form.id, mailbox));
  });

  privateRouter.post("/forms/:id/test-submission", protectMutation, requireSession, requireFormManager, async (req, res) => {
    const { message } = parse(dashboardTestSchema, req.body);
    const form = await db.prepare(`
      SELECT forms.*, workspaces.plan FROM forms JOIN workspaces ON workspaces.id = forms.workspace
      WHERE forms.id = ? AND forms.workspace = ?
    `).get(req.params.id, req.actor.workspace);
    if (!form || !form.active) throw new HttpError(404, "This form could not be found or is paused.");
    const fields = { name: "Form setup test", email: req.actor.email, subject: "Forms4Web test submission", message };
    const accepted = await acceptSubmission(req, {
      form, fields, settings: readFormSettings(form.settings), files: [], replyTo: req.actor.email,
      contentBytes: Buffer.byteLength(JSON.stringify(fields)), dashboardTest: true,
    });
    const submissionId = accepted?.submissionId ?? null;
    res.status(submissionId ? 201 : 202).json({ success: true, submissionId });
  });

  privateRouter.post("/forms/:id/submissions.csv", protectMutation, requireSession, async (req, res) => {
    const asOf = nowIso();
    const workspace = dashboardWorkspace(req);
    const form = await findForm(req.params.id, workspace);
    const { folder } = parse(mailboxSchema, req.body);
    const filters = decodeCsvInput(req.body.filters, "Choose valid submission filters to export.");
    const ids = decodeCsvInput(req.body.ids, "Choose valid submissions to export.");
    if (filters !== undefined && ids !== undefined) throw new HttpError(400, "Choose either selected submissions or filtered results.");
    const selection = filters === undefined ? null : parse(exportFilterSchema, filters);
    const mailbox = mailboxFilter(folder, req.actor.plan, asOf);
    const view = selection ? mailboxView(mailbox, { ...selection, folder }, asOf) : mailbox;
    const snapshot = selection && folder === "inbox" ? throughTime(view, asOf) : view;
    const matches = mailboxMatcher(selection?.q, selection?.field);

    let selectedEntries;
    if (ids !== undefined) {
      const order = parse(mailboxIds, ids);
      const rows = await mailboxSelection(form.id, mailbox, order, "id, fields, created_at, delivery_status");
      const byId = new Map(rows.map(row => [row.id, row]));
      selectedEntries = order.map(id => ({ row: byId.get(id), fields: unpack(byId.get(id).fields) }));
    }

    async function download() {
      const entries = () => selectedEntries ?? exportRows(res, form.id, snapshot, matches);
      const columns = req.body.mode === "all" && req.body.columns === undefined
        ? await fullExportColumns(entries())
        : resolveExportColumns(req.body.columns);
      await sendMailboxCsv(res, folder, columns, entries());
    }

    if (matches) await withMailboxSearch(workspace, download);
    else await download();
  });

  privateRouter.get("/forms/:id/submissions/:submissionId", requireSession, async (req, res) => {
    res.json({ submission: await viewSubmission(await findSubmission(req), req.actor.plan) });
  });

  privateRouter.get("/forms/:id/submissions/:submissionId/delivery", requireSession, async (req, res) => {
    const submission = await findSubmission(req, "id, delivery_status, spam_at, expires_at");
    const jobs = await db.prepare(`
      SELECT id, kind, status, attempts, available_at, expires_at, finished_at, lease_token IS NOT NULL AS leased,
        CASE WHEN kind = 'webhook' THEN payload END AS destination
      FROM dispatch_jobs
      WHERE submission_id = ? AND kind IN ('submission-email', 'webhook', 'autoresponse', 'google-sheets')
      ORDER BY ${sequence}
    `).all(submission.id);
    const now = Date.now();
    const deliveries = jobs.map(job => {
      const { id, kind, status, attempts } = job;
      const delivery = { id, kind, status, attempts };
      const name = job.destination ? unpack(job.destination).label : undefined;
      if (typeof name === "string" && name) delivery.name = name;
      if (status !== "queued" || job.finished_at !== null || submission.spam_at) return delivery;

      const scheduled = job.available_at > now;
      if (job.expires_at <= now) {
        delivery.phase = "finalizing";
      } else if (job.leased && scheduled) {
        delivery.phase = "sending";
      } else if (attempts < maxDeliveryAttempts) {
        delivery.phase = attempts ? "retrying" : "queued";
        if (attempts && scheduled) delivery.retryAt = new Date(job.available_at).toISOString();
      } else {
        delivery.phase = "finalizing";
      }
      return delivery;
    });
    res.json({
      deliveryStatus: submission.delivery_status,
      spamAt: submission.spam_at,
      availableUntil: submissionAvailableUntil(submission.expires_at, submission.spam_at, req.actor.plan),
      pending: deliveries.some(delivery => Boolean(delivery.phase)),
      deliveries,
    });
  });

  privateRouter.patch("/forms/:id/submissions/:submissionId", protectMutation, requireSession, requireFormManager, async (req, res) => {
    const { folder } = parse(moveSubmissionSchema, req.body);
    const row = await transaction(async () => moveMailboxEntry(await findSubmission(req), folder, nowIso()));
    const inDashboardHistory = Boolean(row.spam_at) || row.created_at >= submissionHistoryCutoff(req.actor.plan, nowIso());
    res.json({ submission: await viewSubmission(row, req.actor.plan), inDashboardHistory });
  });

  async function moveMailboxEntry(submission, folder, asOf, formForRetention) {
    if (folder === "spam" && !submission.spam_at) {
      const canceled = await dispatch.cancelSubmission(submission.id);
      const delivery = canceled.some(job => job.kind === "submission-email") ? "canceled" : submission.delivery_status;
      return await db.prepare(`
        UPDATE submissions SET spam_at = ?, spam_reason = ?, delivery_status = ? WHERE id = ? RETURNING *
      `).get(asOf, "Marked as spam by the workspace", delivery, submission.id);
    }
    if (folder === "inbox" && submission.spam_at) {
      if (submission.delivery_status === "quarantined") {
        const form = formForRetention ?? await lockFormForAdmission(submission.form_id);
        if (!form) throw new HttpError(404, "Form not found.");
        const expiresAt = submissionExpiry(submission.created_at, unpack(form.settings).retentionDays, form.plan);
        if (expiresAt !== null && expiresAt <= Date.parse(asOf)) throw new HttpError(409, "This entry is older than the form's inbox retention window.");
        return await db.prepare(`
          UPDATE submissions SET spam_at = NULL, spam_reason = NULL, delivery_status = 'restored', expires_at = ?
          WHERE id = ? RETURNING *
        `).get(expiresAt === null ? null : new Date(expiresAt).toISOString(), submission.id);
      }
      return await db.prepare("UPDATE submissions SET spam_at = NULL, spam_reason = NULL WHERE id = ? RETURNING *")
        .get(submission.id);
    }
    return submission;
  }

  privateRouter.post("/forms/:id/submissions/bulk", protectMutation, requireSession, requireFormManager, async (req, res) => {
    const workspace = dashboardWorkspace(req);
    const { action, folder, ids } = parse(bulkMailboxSchema, req.body);
    const result = await transaction(async () => {
      const asOf = nowIso();
      const { plan } = req.actor;
      const form = await findForm(req.params.id, workspace, { query: "SELECT id FROM forms" });
      const rows = await mailboxSelection(form.id, mailboxFilter(folder, plan, asOf), ids,
        "id, form_id, created_at, spam_at, delivery_status");
      if (action === "delete") {
        const placeholders = rows.map(() => "?").join(", ");
        const { changes } = await db.prepare(`DELETE FROM submissions WHERE form_id = ? AND id IN (${placeholders})`).run(form.id, ...rows.map(row => row.id));
        return { changed: changes, outsideHistory: 0 };
      }
      const destination = action === "restore" ? "inbox" : "spam";
      const formForRetention = action === "restore" && rows.some(row => row.delivery_status === "quarantined")
        ? await lockFormForAdmission(form.id) : undefined;
      const cutoff = submissionHistoryCutoff(plan, asOf);
      let outsideHistory = 0;
      for (const row of rows) {
        const moved = await moveMailboxEntry(row, destination, asOf, formForRetention);
        if (!moved.spam_at && moved.created_at < cutoff) outsideHistory++;
      }
      return { changed: rows.length, outsideHistory };
    });
    res.json(result);
  });

  privateRouter.delete("/forms/:id/submissions/:submissionId", protectMutation, requireSession, requireFormManager, async (req, res) => {
    const row = await findSubmission(req);
    await db.prepare("DELETE FROM submissions WHERE id = ?").run(row.id);
    res.json({ ok: true });
  });

  privateRouter.get("/forms/:id/submissions/:submissionId/attachments/:fileId", requireSession, async (req, res) => {
    const row = await findSubmission(req);
    const file = await db.prepare("SELECT * FROM attachments WHERE id = ? AND submission_id = ?").get(req.params.fileId, row.id);
    if (!file) throw new HttpError(404, "Attachment not found.");
    res.attachment(file.file_name).type("application/octet-stream").send(Buffer.from(unpack(file.content), "base64"));
  });

  machineRouter.get("/v1/forms", readKeys.authorize("forms:read"), async (req, res) => {
    const { limit, offset } = parse(cursorSchema, req.query);
    const { workspace, formId } = req.apiKey;
    const total = (await db.prepare("SELECT count(*) AS count FROM forms WHERE workspace = ? AND (CAST(? AS TEXT) IS NULL OR id = ?)")
      .get(workspace, formId, formId)).count;
    const { query, values } = formCounts(nowIso());
    const rows = await db.prepare(query + " WHERE workspace = ? AND (CAST(? AS TEXT) IS NULL OR id = ?) ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?")
      .all(...values, workspace, formId, formId, limit, offset);
    const forms = rows.map(machineForm);
    const data = forms.map(({ id, name, createdAt, submissionCount }) => ({
      form_id: id, form_name: name, created_at: createdAt, total_count: submissionCount,
    }));
    res.json({ forms, data, total, limit, offset });
  });

  machineRouter.get("/v1/forms/:id", readKeys.authorize("forms:read"), async (req, res) => {
    const form = await findForm(req.params.id, req.apiKey.workspace, formCounts(nowIso()));
    res.json({ form: machineForm(form) });
  });

  function machineAttachments(submissionId, files, baseUrl) {
    const base = `${baseUrl}/v1/submissions/${encodeURIComponent(submissionId)}/attachments/`;
    return files.map(file => ({ ...file, downloadUrl: base + encodeURIComponent(file.id) }));
  }

  machineRouter.get("/v1/forms/:id/submissions", readKeys.authorize("submissions:read"), async (req, res) => {
    const form = await findForm(req.params.id, req.apiKey.workspace);
    const { limit, offset, from, to } = parse(rangeSchema, req.query);
    const [start, end] = submissionDateRange(from, to);
    const where = ` WHERE form_id = ? AND spam_at IS NULL AND ${visibleSubmission} ${submissionRangeFilter}`;
    const asOf = nowIso();
    const total = (await db.prepare("SELECT count(*) AS count FROM submissions" + where)
      .get(form.id, asOf, start, start, end, end)).count;
    const rows = await db.prepare("SELECT * FROM submissions" + where + " ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?")
      .all(form.id, asOf, start, start, end, end, limit, offset);
    const submissions = await viewSubmissions(rows, { includeMetadata: true });
    for (const submission of submissions) submission.attachments = machineAttachments(submission.id, submission.attachments, req.baseUrl);
    res.json({ submissions, total, limit, offset });
  });

  machineRouter.get("/v1/forms/:id/submissions/:submissionId", readKeys.authorize("submissions:read"), async (req, res) => {
    const form = await findForm(req.params.id, req.apiKey.workspace);
    const submission = await db.prepare(`SELECT * FROM submissions
      WHERE id = ? AND form_id = ? AND spam_at IS NULL AND ${visibleSubmission}`)
      .get(req.params.submissionId, form.id, nowIso());
    if (!submission) throw new HttpError(404, "Submission not found.");
    const result = await viewSubmission(submission);
    result.attachments = machineAttachments(result.id, result.attachments, req.baseUrl);
    res.json({ submission: result });
  });

  async function viewMachineSubmissions(rows, baseUrl) {
    if (!rows.length) return [];
    const ids = rows.map(row => row.id);
    const attachments = await submissionAttachments(ids, ids.map(() => "?").join(", "));
    return rows.map(row => ({
      ...(row.attribution ? unpack(row.attribution) : {}),
      id: row.id,
      form_id: row.form_id,
      submitted_at: row.created_at,
      fields: unpack(row.fields),
      attachments: machineAttachments(row.id, attachments.get(row.id), baseUrl),
    }));
  }

  machineRouter.get("/v1/submissions", readKeys.authorize("submissions:read"), async (req, res) => {
    const { form_id: formId, limit, cursor, from, to } = parse(machineListSchema, req.query);
    const { workspace, formId: allowedForm, id: keyId } = req.apiKey;
    if (allowedForm && allowedForm !== formId) throw new HttpError(404, "Form not found.");
    await findForm(formId, workspace);
    const [start, end] = submissionDateRange(from, to);
    const scope = JSON.stringify([keyId, workspace, formId, start, end]);
    const sign = position => codeDigest(cursorSecret, "submissions:" + scope, position);
    let after = [];
    if (cursor) {
      const [position, signature] = cursor.split(".");
      if (!safeEqual(signature, sign(position))) throw new HttpError(400, "Use the cursor from the previous page of this query.");
      after = parse(machineCursorSchema, JSON.parse(Buffer.from(position, "base64url").toString("utf8")));
    }
    const rows = await db.prepare(`SELECT id, form_id, created_at, fields, attribution FROM submissions
      WHERE form_id = ? AND spam_at IS NULL AND ${visibleSubmission} ${submissionRangeFilter}
      ${after.length ? "AND (created_at, id) < (?, ?)" : ""}
      ORDER BY created_at DESC, id DESC LIMIT ?`)
      .all(formId, nowIso(), start, start, end, end, ...after, limit + 1);
    const page = rows.slice(0, limit);
    const hasMore = rows.length > limit;
    let nextCursor = null;
    if (hasMore) {
      const last = page.at(-1);
      const position = Buffer.from(JSON.stringify([last.created_at, last.id])).toString("base64url");
      nextCursor = position + "." + sign(position);
    }
    res.json({ data: await viewMachineSubmissions(page, req.baseUrl), has_more: hasMore, next_cursor: nextCursor });
  });

  machineRouter.get("/v1/submissions/:submissionId", readKeys.authorize("submissions:read"), async (req, res) => {
    const { workspace, formId } = req.apiKey;
    const submission = await db.prepare(`SELECT id, form_id, created_at, fields, attribution FROM submissions
      WHERE id = ? AND spam_at IS NULL AND ${visibleSubmission} AND (CAST(? AS TEXT) IS NULL OR form_id = ?)
      AND EXISTS (SELECT 1 FROM forms WHERE id = submissions.form_id AND workspace = ?)`)
      .get(req.params.submissionId, nowIso(), formId, formId, workspace);
    if (!submission) throw new HttpError(404, "Submission not found.");
    const [data] = await viewMachineSubmissions([submission], req.baseUrl);
    res.json({ data });
  });

  machineRouter.get("/v1/submissions/:submissionId/attachments/:fileId", readKeys.authorize("submissions:read"), async (req, res) => {
    const { workspace, formId } = req.apiKey;
    const file = await db.prepare(`SELECT attachments.file_name, attachments.content, submissions.form_id
      FROM attachments JOIN submissions ON submissions.id = attachments.submission_id
      JOIN forms ON forms.id = submissions.form_id AND forms.workspace = attachments.workspace
      WHERE attachments.id = ? AND submissions.id = ? AND forms.workspace = ?
        AND (CAST(? AS TEXT) IS NULL OR submissions.form_id = ?) AND submissions.spam_at IS NULL AND ${visibleSubmission}`)
      .get(req.params.fileId, req.params.submissionId, workspace, formId, formId, nowIso());
    if (!file) throw new HttpError(404, "Attachment not found.");
    await readKeys.recheck(req.apiKey, "submissions:read", file.form_id);
    res.set("Cross-Origin-Resource-Policy", "same-origin");
    res.attachment(safeFileName(file.file_name).toWellFormed()).type("application/octet-stream")
      .send(Buffer.from(unpack(file.content), "base64"));
  });

  function parseUpload(req, res, next, parser, describeError) {
    if (uploading >= 6) return next(new HttpError(503, "Upload capacity is temporarily full. Try again shortly."));
    uploading++;
    let released = false;
    function release() {
      if (released) return;
      released = true;
      uploading--;
      res.off("close", release);
    }
    res.once("close", release);
    parser(req, res, error => {
      if (req.aborted || res.destroyed) return release();
      if (error) {
        release();
        return next(describeError(error));
      }
      // Once a body is parsed the handler owns its buffers, even if the client disconnects.
      res.off("close", release);
      req.releaseUpload = release;
      return next();
    });
  }

  function parseMachineSubmission(req, res, next) {
    if (!req.is(jsonMediaType)) return next(new HttpError(415, "Send the submission as application/json."));
    return parseUpload(req, res, next, machineJson, error =>
      error.status === 415 ? new HttpError(415, "Send uncompressed UTF-8 JSON.") : error);
  }

  const releaseUploadAfter = handler => async (req, res) => {
    try {
      return await handler(req, res);
    } finally {
      req.releaseUpload?.();
    }
  };

  machineRouter.post("/v1/submissions", readKeys.authorize("submissions:write"), parseMachineSubmission, releaseUploadAfter(async (req, res) => {
    const input = parse(machineSubmissionSchema, req.body);
    await readKeys.recheck(req.apiKey, "submissions:write", input.form_id);
    const form = await db.prepare(`
      SELECT forms.*, workspaces.plan FROM forms JOIN workspaces ON workspaces.id = forms.workspace
      WHERE forms.id = ? AND forms.workspace = ?
    `).get(input.form_id, req.apiKey.workspace);
    if (!form || !form.active) throw new HttpError(404, "This form could not be found or is paused.");
    const settings = readFormSettings(form.settings);
    const { ip: visitorIp, user_agent: userAgent, site_url: siteUrl } = input.metadata ?? {};
    const site = siteUrl ? webUrl(siteUrl) : null;
    const source = site ? normalizeDomain(site.href) : null;
    if (!req.apiKey.serverOnly) requirePermittedDomain(settings, source);
    if (site) {
      site.search = "";
      site.hash = "";
    }
    const attribution = site || visitorIp || userAgent
      ? { ip_address: visitorIp, user_agent: userAgent, site_url: site?.href }
      : undefined;
    if (Object.keys(input.fields).some(field => reserved.has(field))) {
      throw new HttpError(400, "The submission contains a reserved field name.");
    }
    const fields = submissionFields(input.fields);
    if (!Object.keys(fields).length) throw new HttpError(400, "Enter at least one form field.");
    const contentBytes = Buffer.byteLength(JSON.stringify(fields));
    if (contentBytes > 128_000) throw new HttpError(413, "The submission's text fields are too large.");
    const files = decodeMachineFiles(input.attachments);
    const replyTo = input.replyto ?? emailSchema.safeParse(fields.email).data;
    const overrides = Object.fromEntries(Object.entries({
      subject: input.subject, senderName: input.from_name, preheader: input.preheader, cc: input.cc, bcc: input.bcc,
    }).filter(([, value]) => value !== undefined));
    const notificationOptions = Object.keys(overrides).length ? overrides : undefined;
    const receipt = await claimReceipt(req.get("Idempotency-Key"), form, {
      fields, files, replyTo, honeypot: false, notificationOptions, attribution,
    }, "api:" + req.apiKey.id);
    let accepted;
    if (receipt && Object.hasOwn(receipt, "submissionId")) {
      accepted = receipt;
    } else {
      try {
        accepted = await acceptSubmission(req, { form, settings, source, fields, files, replyTo, contentBytes, receipt, notificationOptions, attribution });
      } catch (error) {
        await releaseReceipt(receipt);
        throw error;
      }
    }
    if (!accepted?.submissionId) return res.status(202).json({ success: true, message: recordResult, submissionId: null });
    const { submissionId, createdAt } = accepted;
    res.location(`${req.baseUrl}/v1/submissions/${encodeURIComponent(submissionId)}`).status(201).json({
      success: true, message: recordResult, submissionId,
      data: { id: submissionId, form_id: form.id, submitted_at: createdAt },
    });
  }));

  function addCors(_req, res, next) {
    res.set({
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Allow-Methods": "POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Accept, Idempotency-Key",
      "Access-Control-Expose-Headers": "Retry-After",
      "Access-Control-Max-Age": "3600",
    });
    next();
  }

  publicRouter.use(["/submit", "/submit/:key"], addCors);
  publicRouter.options(["/submit", "/submit/:key"], (_req, res) => res.sendStatus(204));
  const successPath = "/submit/success";
  const home = config.publicOrigin === config.publicApiOrigin ? "/" : config.publicOrigin;
  publicRouter.get(successPath, (_req, res) => printResult(res, 200, recordResult, true, home));

  async function parseSubmission(req, res, next) {
    await consume(db, "submit-ip:" + req.ip, 60, perMinute);
    if (!req.is("multipart/form-data")) return next();
    return parseUpload(req, res, next, upload.any(), error =>
      error instanceof multer.MulterError ? error : new HttpError(400, "The multipart request is invalid."));
  }

  function respond(req, res, submissionId, settings) {
    if (!wantsHtml(req)) return res.json({ success: true, message: recordResult, submissionId });
    return res.redirect(303, submittedRedirect(req, settings) || settings.redirectUrl || "/api" + successPath);
  }

  async function claimReceipt(key, form, { fields, files, replyTo, honeypot, notificationOptions, attribution }, scope) {
    if (key === undefined) return null;
    if (!/^[A-Za-z0-9._~-]{1,128}$/.test(key)) {
      throw new HttpError(400, "Use an Idempotency-Key of 1 to 128 letters, digits, periods, underscores, tildes or hyphens.");
    }
    const secret = config.AUTH_SECRET ?? "forms4web-local-receipts";
    const keyDigest = codeDigest(secret, form.id, scope ? "scoped-key:" + scope + ":" + key : "key:" + key);
    const entries = Object.keys(fields ?? {}).sort().map(name => [name, fields[name]]);
    const attachments = files.map(file => [file.fieldname, safeFileName(file.originalname), fileContentType(file), digest(file.buffer)]);
    const requestParts = [entries, attachments, replyTo, honeypot];
    if (notificationOptions) requestParts.push(notificationOptions);
    const fingerprint = () => codeDigest(secret, form.id, "request:" + JSON.stringify(requestParts));
    // Older callers could supply a site URL for domain checks without changing the receipt digest.
    const legacyDigest = attribution?.site_url && !attribution.ip_address && !attribution.user_agent ? fingerprint() : undefined;
    if (attribution) requestParts.push({ attribution });
    const requestDigest = fingerprint();
    return await transaction(async () => {
      const lock = db.dialect === "postgres" ? " FOR SHARE" : "";
      const current = await db.prepare("SELECT active, access_key, settings FROM forms WHERE id = ?" + lock).get(form.id);
      if (!current?.active || current.access_key !== form.access_key) {
        throw new HttpError(404, "This form could not be found or is paused.");
      }
      if (current.settings !== form.settings) throw new HttpError(409, "Form settings changed. Submit again.");
      const now = Date.now();
      const token = id();
      const claimed = await db.prepare(`
        INSERT INTO submission_receipts (form_id, key_digest, request_digest, claim_token, expires_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (form_id, key_digest) DO UPDATE SET request_digest = excluded.request_digest,
          claim_token = excluded.claim_token, expires_at = excluded.expires_at, submission_id = NULL
        WHERE submission_receipts.expires_at <= ? RETURNING claim_token
      `).get(form.id, keyDigest, requestDigest, token, now + receiptLease, now);
      if (claimed) return { formId: form.id, keyDigest, token };
      const previous = await db.prepare(`
        SELECT receipts.request_digest, receipts.claim_token, receipts.submission_id, submissions.created_at
        FROM submission_receipts AS receipts
        LEFT JOIN submissions ON submissions.id = receipts.submission_id
        WHERE receipts.form_id = ? AND receipts.key_digest = ?
      `).get(form.id, keyDigest);
      if (previous.request_digest !== requestDigest && previous.request_digest !== legacyDigest) {
        throw new HttpError(409, "This Idempotency-Key was already used for different submission content.");
      }
      if (previous.claim_token) throw receiptInProgress();
      return { submissionId: previous.submission_id, createdAt: previous.created_at };
    }, { isolation: "read committed" });
  }

  async function settleReceipt(receipt, submissionId, contentExpiry = null) {
    if (!receipt) return;
    const now = Date.now();
    const settled = await db.prepare(`
      UPDATE submission_receipts SET claim_token = NULL, submission_id = ?, expires_at = ?
      WHERE form_id = ? AND key_digest = ? AND claim_token = ? AND expires_at > ?
    `).run(submissionId, Math.min(contentExpiry ?? Infinity, now + day), receipt.formId, receipt.keyDigest, receipt.token, now);
    if (!settled.changes) throw receiptInProgress();
  }

  async function releaseReceipt(receipt) {
    if (!receipt) return;
    try {
      await db.prepare("DELETE FROM submission_receipts WHERE form_id = ? AND key_digest = ? AND claim_token = ?")
        .run(receipt.formId, receipt.keyDigest, receipt.token);
    } catch {
      console.error("Forms4Web could not release a failed submission receipt.");
    }
  }

  function lockFormForAdmission(formId) {
    // Serialize a workspace's quota and activity writes before reading its current state.
    const lock = db.dialect === "postgres" ? " FOR NO KEY UPDATE OF workspaces FOR SHARE OF forms" : "";
    return db.prepare(`
      SELECT forms.*, workspaces.plan FROM forms JOIN workspaces ON workspaces.id = forms.workspace WHERE forms.id = ?
    ` + lock).get(formId);
  }

  async function recordSpam(form, fields, reason, receipt, apiKey, encodedAttribution = null) {
    const createdAt = nowIso();
    const period = createdAt.slice(0, 7);
    const expiresAt = new Date(Date.parse(createdAt) + 30 * day).toISOString();
    await transaction(async () => {
      const current = await lockFormForAdmission(form.id);
      if (apiKey) await readKeys.recheck(apiKey, "submissions:write", form.id);
      if (!current?.active || current.access_key !== form.access_key || current.settings !== form.settings) {
        if (receipt) throw new HttpError(409, "Form settings changed. Submit again.");
        return;
      }
      await settleReceipt(receipt, null);
      await db.prepare(`
        INSERT INTO spam_usage (workspace, period, count) VALUES (?, ?, 1)
        ON CONFLICT (workspace, period) DO UPDATE SET count = spam_usage.count + 1
      `).run(form.workspace, period);
      await db.prepare(`
        INSERT INTO workspace_activity_totals (workspace, spam) VALUES (?, 1)
        ON CONFLICT (workspace) DO UPDATE SET spam = workspace_activity_totals.spam + 1
      `).run(form.workspace);
      await analytics.enqueue(form.id, form.workspace, createdAt, false);
      if (!fields) return;
      const since = createdAt.slice(0, 10) + "T00:00:00.000Z";
      const saved = (await db.prepare(`
        SELECT count(*) AS count FROM submissions WHERE form_id = ? AND spam_at >= ? AND delivery_status = 'quarantined'
      `).get(form.id, since)).count;
      if (saved >= 250) return;
      const encoded = pack(fields);
      try {
        checkGlobalStorage(config, (Buffer.byteLength(encoded) + Buffer.byteLength(encodedAttribution ?? "")) * 3);
      } catch (error) {
        if (error instanceof HttpError) return;
        throw error;
      }
      await db.prepare(`
        INSERT INTO submissions (id, form_id, fields, created_at, expires_at, delivery_status, spam_at, spam_reason, attribution)
        VALUES (?, ?, ?, ?, ?, 'quarantined', ?, ?, ?)
      `).run(id(), form.id, encoded, createdAt, expiresAt, createdAt, reason, encodedAttribution);
    }, { isolation: "read committed" });
  }

  async function acceptSubmission(req, {
    form, settings, source, fields, files, replyTo, contentBytes, receipt, dashboardTest = false, notificationOptions, attribution, submittedCc,
  }) {
    const plan = plans[form.plan];
    const maxFiles = req.apiKey ? machineAttachmentCount : plan.files;
    const maxFileBytes = plan.fileBytes;
    if (files.length > maxFiles || files.some(file => file.size > maxFileBytes)) {
      throw new HttpError(413, "This submission exceeds the form's attachment limits.");
    }
    const attachmentBytes = files.reduce((total, file) => total + file.size, 0);
    if (dashboardTest) {
      await consume(db, "submit-dashboard-form:" + form.id, 10, perMinute);
    } else {
      const sourceBucket = req.apiKey ? "submit-machine-form:" + form.id : "submit-form-ip:" + form.id + ":" + req.ip;
      await consume(db, sourceBucket, 20, perMinute);
      if (!req.apiKey?.serverOnly) {
        const captchaField = captchaConfig[settings.captchaProvider]?.field;
        const captcha = req.apiKey && captchaField ? { [captchaField]: req.body.captcha_token } : req.body;
        await verifyCaptcha(settings, captcha, source, config.managedHcaptcha);
      }
    }
    const reason = spamReason(fields, settings);
    const encodedAttribution = attribution ? pack(attribution) : null;
    if (reason) {
      await recordSpam(form, contentBytes <= 16_000 ? fields : undefined, reason, receipt, req.apiKey, encodedAttribution);
      return null;
    }
    const submissionId = id();
    const createdAt = nowIso();
    await transaction(async () => {
      const current = await lockFormForAdmission(form.id);
      if (req.apiKey) await readKeys.recheck(req.apiKey, "submissions:write", form.id);
      if (!current || !current.active || current.access_key !== form.access_key) {
        throw new HttpError(404, "This form could not be found or is paused.");
      }
      if (current.settings !== form.settings || current.plan !== form.plan) throw new HttpError(409, "Form settings changed. Submit again.");
      checkGlobalStorage(config, (contentBytes + attachmentBytes + Buffer.byteLength(encodedAttribution ?? "")) * 3);
      await checkAttachmentQuota(config, db, form.workspace, current.plan, attachmentBytes);
      const usage = await db.prepare(`
        INSERT INTO usage (workspace, period, count) VALUES (?, ?, 1)
        ON CONFLICT (workspace, period) DO UPDATE SET count = usage.count + 1
          WHERE usage.count < ? RETURNING count
      `).get(form.workspace, createdAt.slice(0, 7), plan.submissions);
      if (!usage) {
        const error = new HttpError(429, "This workspace has reached its monthly submission limit.");
        error.code = "submission_rejected";
        const nextMonth = new Date(createdAt);
        nextMonth.setUTCDate(1);
        nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
        nextMonth.setUTCHours(0, 0, 0, 0);
        error.retryAfter = Math.max(1, Math.ceil((nextMonth.getTime() - Date.now()) / 1000));
        throw error;
      }
      await db.prepare(`
        INSERT INTO workspace_activity_totals (workspace, submissions) VALUES (?, 1)
        ON CONFLICT (workspace) DO UPDATE SET submissions = workspace_activity_totals.submissions + 1
      `).run(form.workspace);
      await analytics.enqueue(form.id, form.workspace, createdAt, true);
      const expiresAt = submissionExpiry(createdAt, settings.retentionDays, current.plan);
      await db.prepare("INSERT INTO submissions (id, form_id, fields, created_at, expires_at, attribution) VALUES (?, ?, ?, ?, ?, ?)")
        .run(submissionId, form.id, pack(fields), createdAt, expiresAt === null ? null : new Date(expiresAt).toISOString(), encodedAttribution);
      await settleReceipt(receipt, submissionId, expiresAt);
      for (const file of files) {
        await db.prepare(`
          INSERT INTO attachments (id, submission_id, workspace, file_name, content_type, size, content) VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(id(), submissionId, form.workspace, safeFileName(file.originalname), fileContentType(file), file.size, pack(file.buffer.toString("base64")));
      }
      const { cc, bcc } = notificationOptions ?? {};
      const copies = cc || bcc ? { cc, bcc } : submittedCc && { cc: submittedCc };
      const configured = savedAddresses(current.recipient_email, settings);
      const recipients = await effectiveAddresses(db, current.workspace, current.plan, configured, true, { copies, strict: Boolean(req.apiKey) });
      let submissionCopies = copies;
      if (submittedCc) {
        const eligible = submittedCc.filter(address => recipients.cc.includes(address));
        submissionCopies = eligible.length ? { source: "public", cc: eligible } : undefined;
      }
      const notification = notificationContent(settings, fields, current.name, { ...notificationOptions, submissionId });
      await dispatch.enqueue("submission-email", dispatch.submissionEmail({
        ...recipients, replyTo, ...notification, submissionCopies,
        formName: current.name, fields, linkStoredFiles: req.apiKey && files.length ? true : undefined,
        inboxUrl: new URL("/app/forms/" + current.id + "/submissions?" + new URLSearchParams({
          submission: submissionId, workspace: current.workspace,
        }), config.origin).href,
      }), { submissionId });
      await formIntegrations.schedule(current, dispatch.enqueue, googleSheets, submissionId);
      const address = submissionEmailAddress(fields);
      if (plans[current.plan].autoresponders && settings.autoresponseMessage && address && dispatch.enabled) {
        try {
          await consume(db, "autoresponse-address:" + address, 3, day);
          const { subject, senderName, ...content } = autoresponseContent(settings, fields, current.name);
          await dispatch.enqueue("autoresponse", {
            to: address, subject, senderName, ...renderAutoresponse(content), replyTo: recipients.to[0],
          }, { submissionId });
        } catch (error) {
          if (!(error instanceof HttpError) || error.status !== 429) throw error;
        }
      }
    }, { isolation: "read committed" });
    dispatch.kick();
    return { submissionId, createdAt };
  }

  publicRouter.post(["/submit", "/submit/:key"], parseSubmission, releaseUploadAfter(async (req, res) => {
    const input = req.body;
    if (!input || typeof input !== "object" || Array.isArray(input)) throw new HttpError(400, "Send form fields or a JSON object.");
    const key = req.params.key ?? input.access_key ?? input.apikey;
    if (typeof key !== "string") throw new HttpError(400, "Include a form access key.");
    const form = await db.prepare(`
      SELECT forms.*, workspaces.plan FROM forms JOIN workspaces ON workspaces.id = forms.workspace WHERE access_key = ?
    `).get(key);
    if (!form || !form.active) throw new HttpError(404, "This form could not be found or is paused.");
    const settings = readFormSettings(form.settings);
    const source = sourceDomain(req);
    requirePermittedDomain(settings, source);
    const honeypot = Boolean(input.botcheck && !["0", "false"].includes(input.botcheck));
    let fields;
    try {
      fields = submissionFields(input, publicReserved);
    } catch (error) {
      if (!honeypot || !(error instanceof HttpError)) throw error;
    }
    const files = req.files ?? [];
    const fieldCount = Object.keys(fields ?? {}).length;
    const contentBytes = fields ? Buffer.byteLength(JSON.stringify(fields)) : 0;
    if (!honeypot && !fieldCount && !files.length) throw new HttpError(400, "Enter at least one form field.");
    if (!honeypot && contentBytes > 128_000) throw new HttpError(413, "The submission's text fields are too large.");
    const replyTo = emailSchema.safeParse(input.replyto ?? fields?.email).data;
    const receipt = await claimReceipt(req.get("Idempotency-Key"), form, { fields, files, replyTo, honeypot });
    if (receipt && Object.hasOwn(receipt, "submissionId")) {
      return respond(req, res, receipt.submissionId, settings);
    }
    let submissionId;
    try {
      if (honeypot) {
        await recordSpam(form, fieldCount && contentBytes <= 16_000 ? fields : undefined, "Honeypot field was filled", receipt);
        submissionId = null;
      } else {
        const submittedCc = parseSubmittedCc(input.ccemail, settings, form.plan);
        const accepted = await acceptSubmission(req, { form, settings, source, fields, files, replyTo, contentBytes, receipt, submittedCc });
        submissionId = accepted?.submissionId ?? null;
      }
    } catch (error) {
      await releaseReceipt(receipt);
      throw error;
    }
    return respond(req, res, submissionId, settings);
  }));

  publicRouter.use((error, req, res, next) => {
    if (!req.path.startsWith("/submit")) return next(error);
    const status = error instanceof multer.MulterError ? 413 : error instanceof HttpError ? error.status : 500;
    const message = error instanceof multer.MulterError ? "The submission exceeds its upload limits."
      : error instanceof HttpError ? error.message : "The submission could not be processed.";
    if (Number.isInteger(error.retryAfter)) res.set("Retry-After", String(error.retryAfter));
    if (status === 500) console.error("Forms4Web could not process a form submission.");
    if (wantsHtml(req)) return printResult(res, status, message, false, home);
    return res.status(status).json({ success: false, error: message });
  });

  return { privateRouter, publicRouter, machineRouter };
}
