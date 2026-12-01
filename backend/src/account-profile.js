import { randomInt } from "node:crypto";
import { Router } from "express";
import multer from "multer";
import { z } from "zod";
import { checkGlobalStorage } from "./attachment-quota.js";
import { HttpError, cleanInline, codeDigest, consume, emailSchema, nowIso, parse, safeEqual } from "./primitives.js";

const verificationLife = 10 * 60_000;
const hour = 60 * 60_000;
const photoLimit = 10 * 1024 * 1024;
const maxDigits = /^\d{6}$/;
const notificationRoutes = ["notificationRecipients", "notificationCc", "notificationBcc"];
const updateSchema = z.strictObject({
  name: z.string().trim().max(100).transform(cleanInline).optional(),
  timezone: z.string().max(80).refine(value => {
    if (!value) return true;
    try { new Intl.DateTimeFormat("en", { timeZone: value }); return !/^[+-]/.test(value); } catch { return false; }
  }, "Choose a valid time zone.").optional(),
  monthlyEmail: z.boolean().optional(),
});
const nextEmailSchema = z.object({ email: emailSchema });
const verifySchema = nextEmailSchema.extend({
  currentCode: z.string().regex(maxDigits),
  newCode: z.string().regex(maxDigits),
});
const photoUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: photoLimit + 1, files: 1, fields: 0, parts: 2 } }).single("image");
const pngHeader = Buffer.from("89504e470d0a1a0a", "hex");

function photoType(buffer) {
  if (buffer.length >= 33 && buffer.subarray(0, 8).equals(pngHeader) && buffer.toString("ascii", 12, 16) === "IHDR") return "image/png";
  if (buffer.length >= 12 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) return "image/jpeg";
  if (buffer.length >= 20 && buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  throw new HttpError(415, "Choose a JPG, PNG, or WebP image.");
}

export async function accountProfile(db, userId) {
  return db.prepare(`
    SELECT users.created_at, user_profiles.display_name, user_preferences.timezone,
      user_preferences.monthly_email, user_photos.changed_at
    FROM users
      LEFT JOIN user_profiles ON user_profiles.user_id = users.id
      LEFT JOIN user_preferences ON user_preferences.user_id = users.id
      LEFT JOIN user_photos ON user_photos.user_id = users.id
    WHERE users.id = ?
  `).get(userId);
}

export function createAccountProfile(config, { db, transaction, pack, unpack }, dispatch, { protectMutation, requireSession, me, secret, acceptInvitations }) {
  const router = Router();

  function requireEmailChange(_req, _res, next) {
    if (config.GOOGLE_SIGN_IN_ONLY) throw new HttpError(403, "Your sign-in email is managed by your Google account.");
    next();
  }

  router.patch("/me", protectMutation, requireSession, async (req, res) => {
    const { name, timezone, monthlyEmail } = parse(updateSchema, req.body);
    await transaction(async () => {
      if (name !== undefined) await db.prepare(`
        INSERT INTO user_profiles (user_id, display_name) VALUES (?, ?)
        ON CONFLICT (user_id) DO UPDATE SET display_name = excluded.display_name
      `).run(req.actor.id, name);
      if (timezone !== undefined || monthlyEmail !== undefined) {
        await db.prepare("INSERT INTO user_preferences (user_id) VALUES (?) ON CONFLICT (user_id) DO NOTHING").run(req.actor.id);
        if (timezone !== undefined) await db.prepare("UPDATE user_preferences SET timezone = ? WHERE user_id = ?").run(timezone, req.actor.id);
        if (monthlyEmail !== undefined) await db.prepare(`
          UPDATE user_preferences SET monthly_email = ?,
            monthly_email_since = CASE WHEN ? = 1 THEN COALESCE(monthly_email_since, ?) END
          WHERE user_id = ?
        `).run(Number(monthlyEmail), Number(monthlyEmail), nowIso(), req.actor.id);
      }
    });
    res.json(await me(req.actor));
  });

  router.get("/me/photo", requireSession, async (req, res) => {
    const stored = await db.prepare("SELECT type, image FROM user_photos WHERE user_id = ?").get(req.actor.id);
    if (!stored) throw new HttpError(404, "Profile photo not found.");
    res.type(stored.type).set("Content-Security-Policy", "default-src 'none'; sandbox")
      .send(Buffer.from(unpack(stored.image), "base64"));
  });

  router.put("/me/photo", protectMutation, requireSession, async (req, res, next) => {
    await consume(db, "profile-image-user:" + req.actor.id, 12, hour);
    photoUpload(req, res, error => {
      if (error?.code === "LIMIT_FILE_SIZE") return next(new HttpError(413, "Choose an image no larger than 10 MB."));
      if (error) return next(new HttpError(400, "Upload one image."));
      next();
    });
  }, requireSession, async (req, res) => {
    if (!req.file?.buffer) throw new HttpError(400, "Choose a photo first.");
    if (req.file.size > photoLimit) throw new HttpError(413, "Choose an image no larger than 10 MB.");
    const type = photoType(req.file.buffer);
    await transaction(async () => {
      checkGlobalStorage(config, req.file.size * 3);
      await db.prepare(`
        INSERT INTO user_photos (user_id, type, image, changed_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (user_id) DO UPDATE SET type = excluded.type, image = excluded.image, changed_at = excluded.changed_at
      `).run(req.actor.id, type, pack(req.file.buffer.toString("base64")), nowIso());
    });
    res.json(await me(req.actor));
  });

  router.delete("/me/photo", protectMutation, requireSession, async (req, res) => {
    await db.prepare("DELETE FROM user_photos WHERE user_id = ?").run(req.actor.id);
    res.json(await me(req.actor));
  });

  function digestFor(actor, target, kind, code) {
    return codeDigest(secret, `email-change:${actor.digest}:${actor.email}:${target}:${kind}`, code);
  }

  async function lockEmailChangeAccount(actor) {
    const lock = db.dialect === "postgres" ? " FOR NO KEY UPDATE OF users" : "";
    const user = await db.prepare(`
      SELECT users.email FROM users WHERE users.id = ?
        AND EXISTS (SELECT 1 FROM sessions WHERE user_id = users.id AND digest = ? AND expires_at > ?)
        AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = users.id)
    ` + lock).get(actor.id, actor.digest, Date.now());
    if (!user) throw new HttpError(401, "Sign in to continue.");
    if (user.email !== actor.email) throw new HttpError(409, "Your sign-in email changed. Start the request again.");
  }

  async function ensureEligibleEmail(email, actor) {
    if (email === actor.email) throw new HttpError(400, "Enter a different email address.");
    if (await db.prepare("SELECT 1 FROM users WHERE email = ?").get(email)) {
      throw new HttpError(409, "This email address cannot be used for the change.");
    }
  }

  router.post("/me/email/request", protectMutation, requireSession, requireEmailChange, async (req, res) => {
    const { email } = parse(nextEmailSchema, req.body);
    const actor = req.actor;
    await consume(db, "account-email-change-user:" + actor.id, 4, hour);
    await consume(db, "account-email-change-target:" + email, 4, hour);
    const currentCode = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const newCode = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const currentDigest = digestFor(actor, email, "current", currentCode);
    const nextDigest = digestFor(actor, email, "new", newCode);
    await transaction(async () => {
      await lockEmailChangeAccount(actor);
      await ensureEligibleEmail(email, actor);
      await db.prepare(`
        INSERT INTO account_email_changes (user_id, session_digest, email, current_digest, next_digest, expires_at)
        VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET session_digest = excluded.session_digest,
          email = excluded.email, current_digest = excluded.current_digest, next_digest = excluded.next_digest,
          expires_at = excluded.expires_at, attempts = 0
      `).run(actor.id, actor.digest, email, currentDigest, nextDigest, Date.now() + verificationLife);
    });
    try {
      await Promise.all([
        dispatch.sendAccountEmailChangeCode(actor.email, currentCode, true),
        dispatch.sendAccountEmailChangeCode(email, newCode, false),
      ]);
    } catch {
      await db.prepare("DELETE FROM account_email_changes WHERE user_id = ? AND current_digest = ?").run(actor.id, currentDigest);
      throw new HttpError(503, "Email delivery is temporarily unavailable. Try again shortly.");
    }
    res.json(dispatch.enabled ? { ok: true } : { ok: true, devCurrentCode: currentCode, devNewCode: newCode });
  });

  async function moveFormAddresses(actor, email) {
    const forms = await db.prepare(`
      SELECT id, recipient_email, settings FROM forms
      WHERE workspace IN (SELECT workspace FROM memberships WHERE user_id = ? AND active = 1)
    `).all(actor.id);
    const update = db.prepare("UPDATE forms SET recipient_email = ?, settings = ? WHERE id = ?");
    const replace = address => address === actor.email ? email : address;
    for (const form of forms) {
      const settings = unpack(form.settings);
      const primary = replace(form.recipient_email);
      if (primary === form.recipient_email && notificationRoutes.every(key => !settings[key]?.includes(actor.email))) continue;
      const claimed = new Set([primary]);
      for (const key of notificationRoutes) {
        if (!settings[key]) continue;
        settings[key] = settings[key].map(replace).filter(address => {
          if (claimed.has(address)) return false;
          claimed.add(address);
          return true;
        });
      }
      await update.run(primary, pack(settings), form.id);
    }
  }

  async function moveQueuedAddresses(actor, email) {
    const jobs = await db.prepare(`
      SELECT jobs.id, jobs.kind FROM memberships
      JOIN forms ON forms.workspace = memberships.workspace
      JOIN submissions ON submissions.form_id = forms.id
      JOIN dispatch_jobs AS jobs ON jobs.submission_id = submissions.id
      WHERE memberships.user_id = ? AND memberships.active = 1 AND jobs.finished_at IS NULL AND jobs.expires_at > ?
        AND jobs.kind IN ('submission-email', 'autoresponse')
    `).all(actor.id, Date.now());
    const read = db.prepare("SELECT payload FROM dispatch_jobs WHERE id = ?");
    const update = db.prepare("UPDATE dispatch_jobs SET payload = ? WHERE id = ?");
    const routes = ["to", "cc", "bcc"];
    const addresses = value => Array.isArray(value) ? value : value ? [value] : [];
    for (const job of jobs) {
      const payload = unpack((await read.get(job.id)).payload);
      if (job.kind === "autoresponse") {
        if (payload.replyTo !== actor.email) continue;
        payload.replyTo = email;
      } else {
        if (!routes.some(route => addresses(payload[route]).includes(actor.email))) continue;
        const seen = new Set();
        for (const route of routes) {
          payload[route] = addresses(payload[route]).map(address => address === actor.email ? email : address).filter(address => {
            if (seen.has(address)) return false;
            seen.add(address);
            return true;
          });
        }
      }
      await update.run(pack(payload), job.id);
    }
  }

  router.post("/me/email/verify", protectMutation, requireSession, requireEmailChange, async (req, res) => {
    const { email, currentCode, newCode } = parse(verifySchema, req.body);
    const actor = req.actor;
    const updated = await transaction(async () => {
      await lockEmailChangeAccount(actor);
      const change = await db.prepare(`
        SELECT current_digest, next_digest, expires_at, attempts FROM account_email_changes
        WHERE user_id = ? AND session_digest = ? AND email = ?
      `).get(actor.id, actor.digest, email);
      if (!change || change.expires_at <= Date.now() || change.attempts >= 5) return false;
      if (!safeEqual(change.current_digest, digestFor(actor, email, "current", currentCode)) ||
          !safeEqual(change.next_digest, digestFor(actor, email, "new", newCode))) {
        await db.prepare("UPDATE account_email_changes SET attempts = attempts + 1 WHERE user_id = ?").run(actor.id);
        return false;
      }
      await ensureEligibleEmail(email, actor);
      await db.prepare("UPDATE users SET email = ? WHERE id = ?").run(email, actor.id);
      await db.prepare("DELETE FROM google_identities WHERE user_id = ?").run(actor.id);
      await moveFormAddresses(actor, email);
      await moveQueuedAddresses(actor, email);
      await db.prepare("DELETE FROM codes WHERE email IN (?, ?)").run(actor.email, email);
      await db.prepare("DELETE FROM account_email_changes WHERE user_id = ?").run(actor.id);
      await db.prepare("DELETE FROM sessions WHERE user_id = ? AND digest <> ?").run(actor.id, actor.digest);
      await db.prepare(`
        DELETE FROM notification_addresses WHERE email = ?
        AND workspace IN (SELECT workspace FROM memberships WHERE user_id = ? AND active = 1)
      `).run(email, actor.id);
      await acceptInvitations({ id: actor.id, email });
      await dispatch.syncIdentity("user", actor.id);
      return true;
    });
    if (!updated) throw new HttpError(401, "One or both verification codes are invalid or have expired.");
    res.json(await me({ ...actor, email }));
  });

  return router;
}
