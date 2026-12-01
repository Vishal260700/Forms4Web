import { randomBytes, randomInt, scrypt, timingSafeEqual } from "node:crypto";
import { promisify } from "node:util";
import { Router } from "express";
import { z } from "zod";
import { day } from "./config.js";
import { HttpError, codeDigest, consume, emailSchema, nowIso, parse, randomToken, safeEqual } from "./primitives.js";

const derive = promisify(scrypt);
const scryptOptions = { N: 32_768, r: 8, p: 3, maxmem: 64 * 1024 ** 2 };
const tenMinutes = 10 * 60_000;
const deletionDays = 30;
const passwordSchema = z.string().min(1).max(128);
const newPasswordSchema = passwordSchema
  .min(8)
  .regex(/(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])/, "Use uppercase and lowercase letters and a number.");
const codeSchema = z.string().regex(/^\d{6}$/);
const passwordSignInSchema = z.strictObject({ email: emailSchema, password: passwordSchema });
const changePasswordSchema = z.strictObject({
  newPassword: newPasswordSchema,
  currentPassword: passwordSchema.optional(),
  code: codeSchema.optional(),
}).refine(({ currentPassword, code }) => Boolean(currentPassword) !== Boolean(code), "Provide a current password or a verification code.");
const challengeSchema = z.strictObject({ purpose: z.enum(["password", "delete"]) });
const deletionSchema = z.strictObject({ email: emailSchema, code: codeSchema });
const invalidCode = "The code is invalid or has expired. Request a new code to try again.";

async function soleWorkspaces(db, userId, email, now) {
  return db.prepare(`
    SELECT workspaces.id, workspaces.stripe_subscription, workspaces.checkout_until,
      EXISTS (
        SELECT 1 FROM memberships AS others
        WHERE others.workspace = workspaces.id AND others.user_id <> ?
          AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = others.user_id)
      ) OR EXISTS (
        SELECT 1 FROM invitations WHERE workspace = workspaces.id AND email <> ? AND expires_at > ?
      ) AS in_use
    FROM memberships JOIN workspaces ON workspaces.id = memberships.workspace
    WHERE memberships.user_id = ? AND memberships.role = 'owner' AND NOT EXISTS (
      SELECT 1 FROM memberships AS coowners
      WHERE coowners.workspace = workspaces.id AND coowners.user_id <> ? AND coowners.role = 'owner'
        AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = coowners.user_id)
    )
  `).all(userId, email, now, userId, userId);
}

function deletionBlocked(owned, now) {
  if (owned.some(workspace => workspace.stripe_subscription)) {
    return "Cancel the active subscriptions in workspaces you solely own before deleting your account.";
  }
  if (owned.some(workspace => workspace.checkout_until > now)) {
    return "Wait for outstanding billing checkouts in your workspaces to expire before deleting your account.";
  }
  if (owned.some(workspace => workspace.in_use)) {
    return "Remove team members and outstanding invitations or contact support to arrange a workspace transfer before deleting your account.";
  }
  return null;
}

async function removeAccountAddresses({ db, pack, unpack }, userId, email) {
  const otherWorkspaces = await db.prepare("SELECT workspace FROM memberships WHERE user_id = ?").all(userId);
  const entries = db.prepare(`
    SELECT id, recipient_email, settings FROM forms WHERE workspace = ? AND id > ? ORDER BY id LIMIT 100
  `);
  const update = db.prepare("UPDATE forms SET recipient_email = ?, settings = ? WHERE id = ?");
  for (const { workspace } of otherWorkspaces) {
    const owner = await db.prepare(`
      SELECT users.email FROM memberships JOIN users ON users.id = memberships.user_id
      WHERE workspace = ? AND role = 'owner' AND user_id <> ?
      ORDER BY EXISTS (SELECT 1 FROM account_deletions WHERE user_id = users.id), users.created_at, users.id LIMIT 1
    `).get(workspace, userId);
    await db.prepare("DELETE FROM notification_addresses WHERE workspace = ? AND email = ?").run(workspace, email);
    let cursor = "";
    for (;;) {
      const forms = await entries.all(workspace, cursor);
      for (const form of forms) {
        const settings = unpack(form.settings);
        let primary = form.recipient_email;
        let changed = primary === email;
        for (const key of ["notificationRecipients", "notificationCc", "notificationBcc"]) {
          if (settings[key]?.includes(email)) {
            settings[key] = settings[key].filter(address => address !== email);
            changed = true;
          }
        }
        if (!changed) continue;
        if (primary === email) {
          primary = settings.notificationRecipients?.shift() ?? owner.email;
          for (const key of ["notificationCc", "notificationBcc"]) {
            if (settings[key]?.includes(primary)) settings[key] = settings[key].filter(address => address !== primary);
          }
        }
        await update.run(primary, pack(settings), form.id);
      }
      if (forms.length < 100) break;
      cursor = forms.at(-1).id;
    }
  }
}

export async function purgeAccountDeletions(store, now = Date.now(), after = null, limit = 12, syncIdentity) {
  const { db, transaction } = store;
  const seek = after ? "AND (purge_after, user_id) > (?, ?)" : "";
  const params = after ? [now, after.purgeAfter, after.id, limit] : [now, limit];
  const due = await db.prepare(`
    SELECT users.id, users.email, purge_after FROM account_deletions JOIN users ON users.id = account_deletions.user_id
    WHERE purge_after <= ? ${seek} ORDER BY purge_after, user_id LIMIT ?
  `).all(...params);
  const removeWorkspace = db.prepare("DELETE FROM workspaces WHERE id = ?");
  for (const { id, email } of due) {
    await transaction(async () => {
      const pending = await db.prepare("SELECT purge_after FROM account_deletions WHERE user_id = ?").get(id);
      if (!pending || pending.purge_after > now) return;
      const owned = await soleWorkspaces(db, id, email, now);
      if (deletionBlocked(owned, now)) return;
      for (const { id: workspace } of owned) {
        await removeWorkspace.run(workspace);
        await syncIdentity?.("workspace", workspace);
      }
      await removeAccountAddresses(store, id, email);
      await db.prepare("DELETE FROM codes WHERE email = ?").run(email);
      await db.prepare("DELETE FROM invitations WHERE email = ?").run(email);
      await db.prepare("DELETE FROM usage_notifications WHERE scope = ? OR scope LIKE ?").run(id, "%:" + id);
      await db.prepare("DELETE FROM users WHERE id = ?").run(id);
      await syncIdentity?.("user", id);
    });
  }
  return due.length === limit ? { id: due.at(-1).id, purgeAfter: due.at(-1).purge_after } : null;
}

export function createAccountSecurity(store, dispatch, auth) {
  const { db, transaction } = store;
  const { requireSession, protectMutation, requireLocalSignIn, passwordLoginEnabled,
    readSession, saveSession, writeSession, clearSession, secret } = auth;
  const router = Router();
  const dummySalt = randomBytes(16).toString("base64");
  const dummyDigest = randomBytes(64);
  let deriving = 0;

  async function isPending(userId) {
    return Boolean(await db.prepare("SELECT 1 FROM account_deletions WHERE user_id = ?").get(userId));
  }

  async function getPassword(userId) {
    return userId ? db.prepare("SELECT salt, digest, changed_at FROM account_passwords WHERE user_id = ?").get(userId) : null;
  }

  async function derivePassword(password, salt) {
    if (deriving >= 4) throw new HttpError(503, "Password verification is busy. Try again shortly.");
    deriving += 1;
    try {
      return await derive(password, Buffer.from(salt, "base64"), 64, scryptOptions);
    } finally {
      deriving -= 1;
    }
  }

  async function matchesPassword(password, saved) {
    const value = await derivePassword(password, saved?.salt ?? dummySalt);
    const expected = saved ? Buffer.from(saved.digest, "base64") : dummyDigest;
    return timingSafeEqual(value, expected) && Boolean(saved);
  }

  async function isCurrent(req, actor) {
    const current = await readSession(req);
    return current?.digest === actor.digest && current.email === actor.email;
  }

  function proofDigest(actor, purpose, code) {
    return codeDigest(secret, `account-security:${actor.id}:${actor.email}:${purpose}`, code);
  }

  async function verifyChallenge(actor, purpose, code) {
    const row = await db.prepare(`
      SELECT digest, expires_at, attempts, session_digest FROM account_security_codes WHERE user_id = ? AND purpose = ?
    `).get(actor.id, purpose);
    if (!row || row.session_digest !== actor.digest || row.expires_at <= Date.now() || row.attempts >= 5) return false;
    if (!safeEqual(row.digest, proofDigest(actor, purpose, code))) {
      await db.prepare("UPDATE account_security_codes SET attempts = attempts + 1 WHERE user_id = ? AND purpose = ?")
        .run(actor.id, purpose);
      return false;
    }
    await db.prepare("DELETE FROM account_security_codes WHERE user_id = ? AND purpose = ?").run(actor.id, purpose);
    return true;
  }

  router.post("/auth/password", protectMutation, requireLocalSignIn, async (req, res) => {
    const { email, password } = parse(passwordSignInSchema, req.body);
    await consume(db, "password-login-ip:" + req.ip, 30, tenMinutes);
    await consume(db, "password-login-email:" + email, 12, tenMinutes);
    const user = await db.prepare("SELECT id, email FROM users WHERE email = ?").get(email);
    const saved = await getPassword(user?.id);
    const matches = await matchesPassword(password, saved);
    const token = randomToken();
    const result = matches && await transaction(async () => {
      const latest = await db.prepare("SELECT id, email FROM users WHERE email = ?").get(email);
      if (latest?.id !== user.id || await isPending(user.id) || (await getPassword(user.id))?.digest !== saved.digest) return null;
      return saveSession(req, user, token);
    });
    if (!result) throw new HttpError(401, "The email or password is incorrect. You can also sign in with an email code.");
    writeSession(res, token).json(result);
  });

  router.get("/account/security", requireSession, async (req, res) => {
    const actor = req.actor;
    const saved = passwordLoginEnabled ? await getPassword(actor.id) : null;
    const now = Date.now();
    const owned = await soleWorkspaces(db, actor.id, actor.email, now);
    res.json({
      hasPassword: Boolean(saved),
      passwordLoginEnabled,
      passwordChangedAt: saved?.changed_at ?? null,
      deletion: { waitDays: deletionDays, workspacesToDelete: owned.length, blockedReason: deletionBlocked(owned, now) },
    });
  });

  router.post("/account/security/code", protectMutation, requireSession, async (req, res) => {
    const { purpose } = parse(challengeSchema, req.body);
    if (purpose === "password" && !passwordLoginEnabled) throw new HttpError(403, "This account signs in with Google.");
    const actor = req.actor;
    if (purpose === "delete") {
      const now = Date.now();
      const blocked = deletionBlocked(await soleWorkspaces(db, actor.id, actor.email, now), now);
      if (blocked) throw new HttpError(409, blocked);
    }
    await consume(db, "account-security-code-ip:" + req.ip, 16, tenMinutes);
    await consume(db, "account-security-code:" + actor.id + ":" + purpose, 3, tenMinutes);
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const proof = proofDigest(actor, purpose, code);
    await db.prepare(`
      INSERT INTO account_security_codes (user_id, session_digest, purpose, digest, expires_at)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (user_id, purpose) DO UPDATE SET session_digest = excluded.session_digest,
        digest = excluded.digest, expires_at = excluded.expires_at, attempts = 0
    `).run(actor.id, actor.digest, purpose, proof, Date.now() + tenMinutes);
    try {
      await dispatch.sendAccountSecurityCode(actor.email, code, purpose);
    } catch {
      await db.prepare("DELETE FROM account_security_codes WHERE user_id = ? AND purpose = ? AND digest = ?")
        .run(actor.id, purpose, proof);
      throw new HttpError(503, "Could not send the verification code. Try again shortly.");
    }
    res.json(dispatch.enabled ? { ok: true } : { ok: true, devCode: code });
  });

  router.patch("/account/security", protectMutation, requireSession, requireLocalSignIn, async (req, res) => {
    const input = parse(changePasswordSchema, req.body);
    const actor = req.actor;
    await consume(db, "account-password-ip:" + req.ip, 16, tenMinutes);
    await consume(db, "account-password-user:" + actor.id, 8, tenMinutes);
    const previous = await getPassword(actor.id);
    if (input.currentPassword && !await matchesPassword(input.currentPassword, previous)) {
      throw new HttpError(401, "The current password is incorrect.");
    }
    if (input.currentPassword === input.newPassword) throw new HttpError(400, "Choose a different password.");
    const salt = randomBytes(16).toString("base64");
    const digest = (await derivePassword(input.newPassword, salt)).toString("base64");
    const changedAt = nowIso();
    const saved = await transaction(async () => {
      if (!await isCurrent(req, actor)) throw new HttpError(401, "Sign in again to change your password.");
      if ((await getPassword(actor.id))?.digest !== previous?.digest) throw new HttpError(409, "The password changed. Reload security settings and try again.");
      if (input.code && !await verifyChallenge(actor, "password", input.code)) return false;
      await db.prepare(`
        INSERT INTO account_passwords (user_id, salt, digest, changed_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (user_id) DO UPDATE SET salt = excluded.salt, digest = excluded.digest, changed_at = excluded.changed_at
      `).run(actor.id, salt, digest, changedAt);
      await db.prepare("DELETE FROM sessions WHERE user_id = ? AND digest <> ?").run(actor.id, actor.digest);
      await db.prepare("DELETE FROM account_security_codes WHERE user_id = ?").run(actor.id);
      await db.prepare("DELETE FROM codes WHERE email = ?").run(actor.email);
      await dispatch.syncIdentity("user", actor.id);
      return true;
    });
    if (!saved) throw new HttpError(401, invalidCode);
    res.json({ hasPassword: true, passwordChangedAt: changedAt });
  });

  router.delete("/account/security", protectMutation, requireSession, async (req, res) => {
    const { email, code } = parse(deletionSchema, req.body);
    const actor = req.actor;
    await consume(db, "account-delete-user:" + actor.id, 8, tenMinutes);
    if (email !== actor.email) throw new HttpError(400, "Enter your account email address to confirm.");
    const now = Date.now();
    const purgeAfter = now + deletionDays * day;
    const scheduled = await transaction(async () => {
      if (!await isCurrent(req, actor)) throw new HttpError(401, "Sign in again to delete your account.");
      const blocked = deletionBlocked(await soleWorkspaces(db, actor.id, actor.email, now), now);
      if (blocked) throw new HttpError(409, blocked);
      if (!await verifyChallenge(actor, "delete", code)) return false;
      await db.prepare("INSERT INTO account_deletions (user_id, purge_after) VALUES (?, ?)").run(actor.id, purgeAfter);
      await db.prepare("DELETE FROM sessions WHERE user_id = ?").run(actor.id);
      await db.prepare("DELETE FROM codes WHERE email = ?").run(actor.email);
      return true;
    });
    if (!scheduled) throw new HttpError(401, invalidCode);
    clearSession(res).status(202).json({ purgeAfter: new Date(purgeAfter).toISOString() });
  });

  return { router, isPending };
}
