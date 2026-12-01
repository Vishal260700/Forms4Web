import { randomInt } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { workspaceCapacity } from "./billing-entitlements.js";
import { day, plans } from "./config.js";
import { allowsCustomNotification, cleanNotificationHtml, emailFieldPattern, notificationHtmlLimit, notificationLayouts, requiresPaidNotificationLayout } from "./notification-layouts.js";
import { HttpError, cleanInline, codeDigest, consume, digest, emailSchema, nowIso, parse, randomToken, safeEqual, webUrl } from "./primitives.js";

const tenMinutes = 10 * 60_000;
const hour = 60 * 60_000;
const requestSchema = z.object({ email: emailSchema });
const verifySchema = requestSchema.extend({ code: z.string().regex(/^\d{6}$/) });
const removeSchema = requestSchema.extend({ revision: z.string().regex(/^[a-zA-Z0-9_-]{43}$/).optional() });
const logoUrlLimit = 2000;
const standardIntroduction = "The submitted form details are below.";

export const notificationSchema = {
  recipientEmails: z.array(emailSchema).min(1).max(10).optional(),
  ccEmails: z.array(emailSchema).max(9).optional(),
  bccEmails: z.array(emailSchema).max(9).optional(),
  allowSubmittedCc: z.boolean().optional(),
  notificationSubject: z.string().trim().max(160).optional(),
  notificationSenderName: z.string().trim().max(100).optional(),
  notificationIntro: z.string().trim().max(1500).optional(),
  notificationIntroMode: z.enum(["default", "custom", "hidden"]).optional(),
  notificationLayout: z.enum(notificationLayouts).optional(),
  notificationHtml: z.string().trim().max(notificationHtmlLimit).optional(),
  notificationLogoUrl: z.string().trim().max(logoUrlLimit).optional(),
};

export const notificationDefaults = {
  notificationRecipients: [], notificationCc: [], notificationBcc: [], allowSubmittedCc: false, notificationSubject: "",
  notificationSenderName: "", notificationIntro: "", notificationIntroMode: null, notificationLayout: "plain",
  notificationHtml: "", notificationLogoUrl: "",
};

export function notificationIntroductionMode(settings) {
  return settings.notificationIntroMode ?? (settings.notificationIntro ? "custom" : "hidden");
}

export function validateNotificationIntroduction(settings, previous, input, plan) {
  if (input.notificationIntroMode === undefined && input.notificationIntro === undefined) return;
  const savedMode = notificationIntroductionMode(previous);
  const text = settings.notificationIntro ?? "";
  const changedText = text !== (previous.notificationIntro ?? "");
  const mode = input.notificationIntroMode ?? (changedText ? (text ? "custom" : "hidden") : savedMode);
  if (plan === "free" && (changedText || (mode !== "default" && mode !== savedMode))) {
    throw new HttpError(403, "Custom and hidden introductions require a paid plan.");
  }
  if (mode === "custom" && !text) throw new HttpError(400, "Enter your custom email introduction.");
  settings.notificationIntroMode = mode;
}

export function validateNotificationLayout(settings, input, plan) {
  const eligible = allowsCustomNotification(plan);
  if (!eligible && (input.notificationLayout === "custom" || input.notificationHtml || input.notificationLogoUrl)) {
    throw new HttpError(403, "Custom HTML notifications require Pro or Agency.");
  }
  if (!eligible && requiresPaidNotificationLayout(input.notificationLayout)) {
    throw new HttpError(403, "This email template requires Pro or Agency.");
  }
  if (input.notificationHtml !== undefined) {
    settings.notificationHtml = cleanNotificationHtml(input.notificationHtml);
    if (settings.notificationHtml.length > notificationHtmlLimit) {
      throw new HttpError(400, "Shorten the HTML notification template to 12,000 characters after formatting.");
    }
  }
  if (input.notificationLogoUrl) {
    if (/[{}]/.test(input.notificationLogoUrl)) throw new HttpError(400, "Use a fixed HTTPS URL for the email logo.");
    const url = webUrl(input.notificationLogoUrl, { httpsOnly: true }).href;
    if (url.length > logoUrlLimit) throw new HttpError(400, "Shorten the email logo URL to 2,000 characters after encoding.");
    settings.notificationLogoUrl = url;
  }
  if (eligible && settings.notificationLayout === "custom" && !settings.notificationHtml) {
    throw new HttpError(400, "Enter an HTML template with supported markup or text.");
  }
}

async function activeAddresses(db, workspace) {
  return db.prepare(`
    SELECT email, MAX(member) AS member, MAX(verified_at) AS verified_at FROM (
      SELECT users.email, 1 AS member, CAST(NULL AS TEXT) AS verified_at FROM memberships JOIN users ON users.id = memberships.user_id
      WHERE workspace = ? AND memberships.active = 1
      UNION ALL
      SELECT email, 0 AS member, verified_at FROM notification_addresses WHERE workspace = ? AND verified_at IS NOT NULL
    ) AS available GROUP BY email ORDER BY member DESC, email
  `).all(workspace, workspace);
}

export function savedAddresses(primary, settings) {
  return { to: [primary, ...(settings.notificationRecipients ?? [])], cc: settings.notificationCc ?? [], bcc: settings.notificationBcc ?? [] };
}

export function parseSubmittedCc(value, settings, plan) {
  if (!settings.allowSubmittedCc || plans[plan].notificationRecipients <= 1 || typeof value !== "string" || value.length > 3000) return;
  const addresses = new Set();
  for (const part of value.split(";")) {
    const { data } = emailSchema.safeParse(part);
    if (data) addresses.add(data);
  }
  return addresses.size ? [...addresses] : undefined;
}

export async function applyNotificationAddresses(db, workspace, plan, oldPrimary, settings, input) {
  const suppliedRecipients = input.recipientEmails ?? (input.recipientEmail ? [input.recipientEmail] : null);
  if (input.recipientEmails && input.recipientEmail && input.recipientEmail !== input.recipientEmails[0]) {
    throw new HttpError(400, "Use the same primary recipient in both recipient fields.");
  }
  if (!suppliedRecipients && input.ccEmails === undefined && input.bccEmails === undefined) return oldPrimary;
  const available = new Set((await activeAddresses(db, workspace)).map(address => address.email));
  const previous = savedAddresses(oldPrimary, settings);
  const to = suppliedRecipients ?? previous.to.filter(address => available.has(address));
  const existingCc = suppliedRecipients && !input.recipientEmails ? [] : previous.cc;
  const cc = input.ccEmails ?? existingCc.filter(address => available.has(address) && !to.includes(address));
  const existingBcc = suppliedRecipients && !input.recipientEmails ? [] : previous.bcc;
  const bcc = input.bccEmails ?? existingBcc.filter(address => available.has(address) && !to.includes(address) && !cc.includes(address));
  const combined = [...to, ...cc, ...bcc];
  if (!to.length || new Set(combined).size !== combined.length) {
    throw new HttpError(400, "Choose a primary recipient and use each address once.");
  }
  if (combined.length > plans[plan].notificationRecipients) {
    throw new HttpError(403, "The notification has more recipients than this plan allows, including CC and BCC.");
  }
  if (combined.some(address => !available.has(address))) {
    throw new HttpError(400, "Each notification address must be a verified workspace member or linked address.");
  }
  settings.notificationRecipients = to.slice(1);
  settings.notificationCc = cc;
  settings.notificationBcc = bcc;
  return to[0];
}

export async function effectiveAddresses(db, workspace, plan, addresses, fallback = false, { copies, strict } = {}) {
  const available = new Set((await activeAddresses(db, workspace)).map(address => address.email));
  const limit = plans[plan].notificationRecipients;
  const to = [...new Set(addresses.to)].filter(email => available.has(email)).slice(0, limit);
  if (!to.length && fallback) {
    const owner = await db.prepare(`
      SELECT users.email FROM memberships JOIN users ON users.id = memberships.user_id
      WHERE memberships.workspace = ? AND memberships.role = 'owner' ORDER BY users.created_at, users.id LIMIT 1
    `).get(workspace);
    if (owner) to.push(owner.email);
  }
  const cc = [...new Set(addresses.cc)].filter(email => available.has(email) && !to.includes(email)).slice(0, limit - to.length);
  const bcc = [...new Set(addresses.bcc)].filter(email => available.has(email) && !to.includes(email) && !cc.includes(email)).slice(0, limit - to.length - cc.length);
  const recipients = { to, cc, bcc };
  if (!copies) return recipients;

  const used = new Set([...to, ...cc, ...bcc]);
  for (const route of ["cc", "bcc"]) {
    const requested = copies[route];
    for (const address of Array.isArray(requested) ? requested : [requested]) {
      if (!address || recipients[route].includes(address)) continue;
      if (!available.has(address)) {
        if (strict) throw new HttpError(400, "Each notification address must be a verified workspace member or linked address.");
      } else if (used.has(address)) {
        if (strict) throw new HttpError(400, "Use each notification address once.");
      } else if (used.size >= limit) {
        if (strict) throw new HttpError(403, "The notification has more recipients than this plan allows, including CC and BCC.");
      } else {
        recipients[route].push(address);
        used.add(address);
      }
    }
  }
  return recipients;
}

function expand(template, fields, formName, limit) {
  return template.replace(emailFieldPattern, (_, currentKey, fieldKey) => {
    const name = (currentKey ?? fieldKey).trim();
    if (name === "form.name") return formName;
    if (!Object.hasOwn(fields, name)) return "";
    const value = fields[name];
    return (Array.isArray(value) ? value.join(", ") : String(value)).slice(0, 500);
  }).slice(0, limit);
}

export function autoresponseContent(settings, fields, formName) {
  return {
    subject: cleanInline(expand(settings.autoresponseSubject ?? "", fields, formName, 160)) || "We received your message",
    senderName: cleanInline(expand(settings.autoresponseSenderName ?? "", fields, formName, 100)),
    intro: expand(settings.autoresponseMessage, fields, formName, 4000).trim(),
    logoUrl: settings.autoresponseLogoUrl ?? "",
    fields: settings.autoresponseIncludesSubmission ? fields : undefined,
  };
}

export function submissionEmailAddress(fields) {
  const field = Object.keys(fields).find(name => name.toLowerCase() === "email");
  return emailSchema.safeParse(fields[field]).data;
}

export function notificationContent(settings, fields, formName, { subject, senderName, preheader, submissionId } = {}) {
  const supplied = typeof fields.subject === "string" ? cleanInline(fields.subject).slice(0, 140) : "";
  const custom = cleanInline(expand(settings.notificationSubject ?? "", fields, formName, 160));
  const messageSubject = subject || custom || supplied || "New submission for " + cleanInline(formName);
  const reference = settings.emailGrouping === false && submissionId ? ` [${submissionId.slice(0, 8)}]` : "";
  const suppliedName = typeof fields.from_name === "string" ? cleanInline(fields.from_name).slice(0, 100) : "";
  const introMode = notificationIntroductionMode(settings);
  const intro = introMode === "custom" ? expand(settings.notificationIntro ?? "", fields, formName, 4000).trim()
    : introMode === "default" ? standardIntroduction : "";
  return {
    subject: messageSubject + reference,
    senderName: senderName || cleanInline(expand(settings.notificationSenderName ?? "", fields, formName, 100)) || suppliedName,
    preheader,
    intro,
    layout: settings.notificationLayout ?? "plain",
    notificationHtml: settings.notificationLayout === "custom" ? settings.notificationHtml : undefined,
    notificationLogoUrl: settings.notificationLayout === "custom" ? settings.notificationLogoUrl : undefined,
  };
}

export function createNotificationAddresses(config, store, dispatch, auth) {
  const { db, transaction } = store;
  const { protectMutation, requireSession, requireOwner, requireFormManager } = auth;
  const router = Router();
  const secret = config.AUTH_SECRET ?? randomToken();
  const currentAddress = db.prepare(`
    SELECT email, verified_at, expires_at, verification_digest FROM notification_addresses WHERE workspace = ? AND email = ?
  `);

  function removalRevision(workspace, row) {
    const state = row.verified_at ? ["verified", row.verified_at] : ["pending", row.expires_at, row.verification_digest];
    return digest(JSON.stringify([workspace, row.email, ...state]));
  }

  async function summary(actor) {
    const { workspace, plan, role } = actor;
    const pending = role === "owner" ? await db.prepare(`
      SELECT email, expires_at, verification_digest FROM notification_addresses
      WHERE workspace = ? AND verified_at IS NULL AND expires_at > ? ORDER BY email
    `).all(workspace, Date.now()) : [];
    return {
      addresses: (await activeAddresses(db, workspace)).map(address => ({
        email: address.email, member: Boolean(address.member),
        ...(role === "owner" && !address.member && { removalRevision: removalRevision(workspace, address) }),
      })),
      pending: pending.map(row => ({
        email: row.email, expiresAt: new Date(row.expires_at).toISOString(), removalRevision: removalRevision(workspace, row),
      })),
      linkedLimit: (await workspaceCapacity(config, db, workspace, plan)).linkedAddressLimit,
      recipientLimit: plans[plan].notificationRecipients,
      defaultEmail: actor.email,
    };
  }

  async function checkSpace(actor, email, limitPending) {
    const { workspace, plan } = actor;
    const addresses = await activeAddresses(db, workspace);
    if (addresses.some(address => address.email === email)) throw new HttpError(409, "This address is already verified.");
    const pending = limitPending ? (await db.prepare(`
      SELECT count(*) AS count FROM notification_addresses
      WHERE workspace = ? AND email <> ? AND verified_at IS NULL AND expires_at > ?
    `).get(workspace, email, Date.now())).count : 0;
    const linked = addresses.filter(address => !address.member).length;
    if (linked + pending >= (await workspaceCapacity(config, db, workspace, plan)).linkedAddressLimit) {
      throw new HttpError(403, "This workspace has reached its linked email limit.");
    }
  }

  function digestFor(actor, email, code) {
    return codeDigest(secret, actor.workspace + ":" + email, code);
  }

  function requireWorkspaceMatch(req, _res, next) {
    if (req.query.workspace !== undefined && req.query.workspace !== req.actor.workspace) {
      throw new HttpError(412, "The active workspace changed. Restore the workspace shown here to continue.");
    }
    next();
  }

  router.get("/workspace/notification-addresses", requireSession, requireFormManager, requireWorkspaceMatch, async (req, res) => {
    res.json(await summary(req.actor));
  });

  router.post("/workspace/notification-addresses/request", protectMutation, requireSession, requireOwner, requireWorkspaceMatch, async (req, res) => {
    const { email } = parse(requestSchema, req.body);
    const { workspace } = req.actor;
    await consume(db, "notification-address-workspace:" + workspace, 12, day);
    await consume(db, "notification-address-ip:" + req.ip, 12, hour);
    await consume(db, "notification-address-target:" + email, 3, hour);
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const digest = digestFor(req.actor, email, code);
    await transaction(async () => {
      await checkSpace(req.actor, email, true);
      await db.prepare(`
        INSERT INTO notification_addresses (workspace, email, verification_digest, expires_at)
        VALUES (?, ?, ?, ?) ON CONFLICT (workspace, email) DO UPDATE SET
          verification_digest = excluded.verification_digest, expires_at = excluded.expires_at, attempts = 0
      `).run(workspace, email, digest, Date.now() + tenMinutes);
    });
    try {
      await dispatch.sendRecipientCode(email, code);
    } catch {
      await db.prepare("DELETE FROM notification_addresses WHERE workspace = ? AND email = ? AND verification_digest = ?")
        .run(workspace, email, digest);
      throw new HttpError(503, "Email delivery is temporarily unavailable. Try again shortly.");
    }
    res.json({ ...await summary(req.actor), ok: true, ...(dispatch.enabled ? {} : { devCode: code }) });
  });

  router.post("/workspace/notification-addresses/verify", protectMutation, requireSession, requireOwner, requireWorkspaceMatch, async (req, res) => {
    const { email, code } = parse(verifySchema, req.body);
    const { workspace } = req.actor;
    await consume(db, "notification-verify-workspace:" + workspace, 30, tenMinutes);
    const accepted = await transaction(async () => {
      const row = await db.prepare(`
        SELECT verification_digest, expires_at, attempts FROM notification_addresses
        WHERE workspace = ? AND email = ? AND verified_at IS NULL
      `).get(workspace, email);
      if (!row || row.expires_at <= Date.now() || row.attempts >= 5) return false;
      if (!safeEqual(row.verification_digest, digestFor(req.actor, email, code))) {
        await db.prepare("UPDATE notification_addresses SET attempts = attempts + 1 WHERE workspace = ? AND email = ?").run(workspace, email);
        return false;
      }
      await checkSpace(req.actor, email, false);
      await db.prepare(`
        UPDATE notification_addresses SET verified_at = ?, verification_digest = NULL, expires_at = NULL
        WHERE workspace = ? AND email = ?
      `).run(nowIso(), workspace, email);
      return true;
    });
    if (!accepted) throw new HttpError(401, "The verification code is invalid or has expired.");
    res.json(await summary(req.actor));
  });

  router.delete("/workspace/notification-addresses", protectMutation, requireSession, requireOwner, requireWorkspaceMatch, async (req, res) => {
    const { email, revision } = parse(removeSchema, req.body);
    const { workspace } = req.actor;
    await transaction(async () => {
      if (revision) {
        const row = await currentAddress.get(workspace, email);
        if (!row || !safeEqual(revision, removalRevision(workspace, row))) {
          throw new HttpError(409, "This linked email changed. Review its current status and try again.");
        }
      }
      const removed = await db.prepare("DELETE FROM notification_addresses WHERE workspace = ? AND email = ?").run(workspace, email);
      if (!removed.changes) throw new HttpError(404, "The linked address was not found.");
    });
    res.json(await summary(req.actor));
  });

  return router;
}
