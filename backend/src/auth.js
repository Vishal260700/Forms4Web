import { randomInt } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { accountProfile, createAccountProfile } from "./account-profile.js";
import { createAccountSecurity } from "./account-security.js";
import { attachmentStorageUsed } from "./attachment-quota.js";
import { captchaProviders } from "./captcha.js";
import { hasWhiteLabel, workspaceCapacity } from "./billing-entitlements.js";
import { capacityEntries } from "./capacity-catalog.js";
import { day, expiredInvitationRetention, plans } from "./config.js";
import { createGoogleSignIn } from "./google-sign-in.js";
import { allowsCustomNotification } from "./notification-layouts.js";
import { createOnboarding } from "./onboarding.js";
import { canRetainIndefinitely, retentionMaxDays, submissionHistoryDays } from "./submission-retention.js";
import { readSubmissionUsage } from "./submission-usage.js";
import { canManageWorkspaceForms, formEditingAvailable } from "./workspace-access.js";
import {
  HttpError, codeDigest, consume, digest, emailSchema, id, nameSchema, nowIso, parse, randomToken, safeEqual,
} from "./primitives.js";

const tenMinutes = 10 * 60_000;
const invitationLife = 7 * day;
const sessionLife = 14 * day;
const requestSchema = z.object({ email: emailSchema });
const memberAccess = z.enum(["view", "edit"]);
const invitationSchema = requestSchema.extend({ access: memberAccess.default("view") });
const memberAccessSchema = z.object({ access: memberAccess });
const memberActivationSchema = z.strictObject({ active: z.boolean() });
const verifySchema = z.object({ email: emailSchema, code: z.string().regex(/^\d{6}$/) });
const workspaceSchema = z.object({ name: nameSchema });
const uuidSchema = z.object({ id: z.string().uuid() });
const workspaceDeletionSchema = z.strictObject({ id: z.string().uuid(), name: nameSchema });
const invitationRevision = z.strictObject({ revision: z.string().uuid().nullable() });
const invitationInboxScope = `
  FROM invitations
  JOIN workspace_invitation_links AS links ON links.invitation_id = invitations.id
  JOIN workspaces ON workspaces.id = invitations.workspace
  WHERE invitations.email = ? AND invitations.expires_at > ?
`;

export function createAuth(config, store, dispatch, googleSignInFetch, findAgreement) {
  const { db, transaction } = store;
  const cookieName = config.production ? "__Host-forms4web_session" : "forms4web_session";
  const cookie = { httpOnly: true, sameSite: "lax", secure: config.production, path: "/" };
  const secret = config.AUTH_SECRET ?? randomToken();
  const router = Router();
  const onboarding = createOnboarding(store, workspace => dispatch.syncIdentity("workspace", workspace));

  async function session(req) {
    const token = req.headers.cookie?.split(";").map(value => value.trim())
      .find(value => value.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
    if (!token || !/^[\w-]{43}$/.test(token)) return null;
    return db.prepare(`
      SELECT sessions.digest, users.id, users.email, workspaces.id AS workspace,
        workspaces.name, workspaces.plan, memberships.role
      FROM sessions JOIN users ON users.id = sessions.user_id
        JOIN workspaces ON workspaces.id = sessions.workspace
        JOIN memberships ON memberships.workspace = sessions.workspace AND memberships.user_id = users.id
      WHERE sessions.digest = ? AND sessions.expires_at > ? AND memberships.active = 1
        AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = users.id)
    `).get(digest(token), Date.now());
  }

  async function requireSession(req, _res, next) {
    req.actor = await session(req);
    if (!req.actor) throw new HttpError(401, "Sign in to continue.");
    req.actor.canManageForms = await canManageWorkspaceForms(db, req.actor);
    next();
  }

  function requireOwner(req, _res, next) {
    if (req.actor.role !== "owner") throw new HttpError(403, "A workspace owner must make this change.");
    next();
  }

  function requireFormManager(req, _res, next) {
    if (!req.actor.canManageForms) throw new HttpError(403, "This workspace requires form editing access.");
    next();
  }

  function originGuard(...origins) {
    return (req, _res, next) => {
      const requestOrigin = req.get("origin");
      const site = req.get("sec-fetch-site");
      if ((requestOrigin && !origins.includes(requestOrigin)) || site === "cross-site") {
        throw new HttpError(403, "This action is restricted to the Forms4Web app.");
      }
      next();
    };
  }
  const protectMutation = originGuard(config.origin);
  const protectPublicMutation = originGuard(config.origin, config.publicOrigin);

  async function me(actor) {
    const workspaces = await db.prepare(`
      SELECT workspaces.id, workspaces.name, workspaces.plan, memberships.role
      FROM workspaces JOIN memberships ON memberships.workspace = workspaces.id
      WHERE memberships.user_id = ? AND memberships.active = 1 ORDER BY workspaces.created_at ASC, workspaces.id ASC
    `).all(actor.id);
    const submissionUsage = await readSubmissionUsage(db, actor.workspace, actor.plan);
    const profile = await accountProfile(db, actor.id);
    const billingAccount = await db.prepare("SELECT stripe_customer, stripe_subscription FROM workspaces WHERE id = ?").get(actor.workspace);
    const plan = plans[actor.plan];
    const capacity = await workspaceCapacity(config, db, actor.workspace, actor.plan);
    const agreement = await findAgreement();
    return {
      user: {
        id: actor.id, email: actor.email, name: profile.display_name ?? "", createdAt: profile.created_at,
        timezone: profile.timezone ?? "", monthlyEmail: Boolean(profile.monthly_email),
        avatarUrl: profile.changed_at ? "/api/me/photo?v=" + encodeURIComponent(profile.changed_at) : null,
      },
      workspace: {
        id: actor.workspace,
        name: actor.name,
        plan: actor.plan,
        role: actor.role,
        canManageForms: await canManageWorkspaceForms(db, actor),
        submissionsUsed: submissionUsage.used,
        submissionLimit: submissionUsage.limit,
        submissionUsage,
        formLimit: null,
        ...capacity,
        retentionDays: plan.retentionDays,
        submissionHistoryDays: submissionHistoryDays(actor.plan),
        retentionMaxDays,
        canRetainIndefinitely: canRetainIndefinitely(actor.plan),
        hasBillingAccount: Boolean(billingAccount.stripe_customer),
        hasSubscription: Boolean(billingAccount.stripe_subscription),
        whiteLabel: await hasWhiteLabel(config, db, actor.workspace, actor.plan),
        attachmentStorageUsed: await attachmentStorageUsed(db, actor.workspace),
      },
      workspaces,
      hasWorkspaceInvitations: Boolean(await db.prepare("SELECT 1 " + invitationInboxScope + " LIMIT 1")
        .get(actor.email, Date.now())),
      onboarding: await onboarding.state(actor.id),
      capabilities: {
        email: dispatch.enabled,
        changeSignInEmail: !config.GOOGLE_SIGN_IN_ONLY,
        passwordSignIn: !config.GOOGLE_SIGN_IN_ONLY,
        billing: config.stripe,
        dpaDownload: Boolean(agreement),
        dpaDated: Boolean(agreement?.date),
        whiteLabelCheckout: config.stripe && Boolean(config.whiteLabelPrices?.month),
        capacityCheckout: config.stripe ? capacityEntries.filter(([sku]) => config.capacityPrices?.[sku]?.month)
          .map(([sku]) => sku) : [],
        customNotificationHtml: allowsCustomNotification(actor.plan),
        captcha: true,
        captchaProviders: captchaProviders(actor.plan),
        managedHcaptcha: Boolean(config.managedHcaptcha),
        apiKeys: plan.apiKeys,
        webhooks: actor.plan !== "free",
        attachments: Boolean(plan.files),
        attachmentLimits: { maxFiles: plan.files, maxFileBytes: plan.fileBytes },
        autoresponders: plan.autoresponders && dispatch.enabled,
        team: capacity.memberLimit > 1,
      },
    };
  }

  async function createWorkspace(userId, name) {
    const workspaceId = id();
    await db.prepare("INSERT INTO workspaces (id, name, created_at) VALUES (?, ?, ?)").run(workspaceId, name, nowIso());
    await db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'owner')").run(workspaceId, userId);
    return workspaceId;
  }

  async function activeMemberCount(workspace) {
    const { count } = await db.prepare("SELECT count(*) AS count FROM memberships WHERE workspace = ? AND active = 1").get(workspace);
    return count;
  }

  async function occupiedTeamSeats(workspace, excludingEmail = "") {
    const pending = await db.prepare("SELECT count(*) AS count FROM invitations WHERE workspace = ? AND expires_at > ? AND email <> ?")
      .get(workspace, Date.now(), excludingEmail);
    return (await activeMemberCount(workspace)) + pending.count;
  }

  async function acceptInvitations(user, workspace, invitationId) {
    const invitations = await db.prepare(`
      SELECT invitations.workspace, workspaces.plan, form_editor_invitations.invitation_id IS NOT NULL AS can_edit
      FROM invitations JOIN workspaces ON workspaces.id = invitations.workspace
      LEFT JOIN form_editor_invitations ON form_editor_invitations.invitation_id = invitations.id
      LEFT JOIN workspace_invitation_links AS links ON links.invitation_id = invitations.id
      WHERE invitations.email = ? AND invitations.expires_at > ?
      ${workspace ? "AND invitations.workspace = ?" : ""}
      AND ${invitationId ? "invitations.id = ?" : "links.invitation_id IS NULL"}
    `).all(user.email, Date.now(), ...(workspace ? [workspace] : []), ...(invitationId ? [invitationId] : []));
    for (const invitation of invitations) {
      if (await activeMemberCount(invitation.workspace) >= (await workspaceCapacity(config, db, invitation.workspace, invitation.plan)).memberLimit) continue;
      const added = await db.prepare(
        "INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'member') ON CONFLICT (workspace, user_id) DO NOTHING",
      )
        .run(invitation.workspace, user.id);
      if (added.changes) {
        if (invitation.can_edit && formEditingAvailable(invitation.plan)) {
          await db.prepare("INSERT INTO form_editor_grants (workspace, user_id) VALUES (?, ?)").run(invitation.workspace, user.id);
        }
        await dispatch.syncIdentity("user", user.id);
        await db.prepare("DELETE FROM notification_addresses WHERE workspace = ? AND email = ?").run(invitation.workspace, user.email);
      }
      await db.prepare("DELETE FROM invitations WHERE workspace = ? AND email = ?").run(invitation.workspace, user.email);
    }
  }

  async function saveSession(req, user, token) {
    await acceptInvitations(user);
    const selected = await db.prepare(`
      SELECT workspaces.*, memberships.role FROM workspaces
      JOIN memberships ON memberships.workspace = workspaces.id
      WHERE memberships.user_id = ? AND memberships.active = 1 ORDER BY workspaces.created_at, workspaces.id LIMIT 1
    `).get(user.id);
    if (!selected) return null;
    const prior = await session(req);
    if (prior) await db.prepare("DELETE FROM sessions WHERE digest = ?").run(prior.digest);
    await db.prepare("INSERT INTO sessions (digest, user_id, workspace, expires_at) VALUES (?, ?, ?, ?)")
      .run(digest(token), user.id, selected.id, Date.now() + sessionLife);
    if (await dispatch.identityPending(user.id)) await dispatch.syncIdentity("user", user.id);
    return me({ ...user, name: selected.name, workspace: selected.id, plan: selected.plan, role: selected.role });
  }

  function writeSession(res, token) {
    dispatch.kick();
    return res.cookie(cookieName, token, { ...cookie, maxAge: sessionLife });
  }

  function clearSession(res) {
    return res.clearCookie(cookieName, cookie);
  }

  function requireLocalSignIn(_req, _res, next) {
    if (config.GOOGLE_SIGN_IN_ONLY) throw new HttpError(403, "Sign in with Google to access Forms4Web.");
    next();
  }

  const security = createAccountSecurity(store, dispatch, {
    requireSession, protectMutation, requireLocalSignIn, readSession: session, saveSession, writeSession, clearSession, secret,
    passwordLoginEnabled: !config.GOOGLE_SIGN_IN_ONLY,
  });

  async function verifiedUser(email) {
    const existing = await db.prepare("SELECT * FROM users WHERE email = ?").get(email);
    if (existing) return await security.isPending(existing.id) ? null : existing;
    const created = await db.prepare(`
      INSERT INTO users (id, email, created_at) VALUES (?, ?, ?) ON CONFLICT (email) DO NOTHING RETURNING *
    `).get(id(), email, nowIso());
    if (created) {
      const workspaceId = await createWorkspace(created.id, "Personal workspace");
      await onboarding.start(created.id, workspaceId);
      return { ...created, created: true };
    }
    const user = await db.prepare("SELECT * FROM users WHERE email = ?").get(email);
    return user && !await security.isPending(user.id) ? user : null;
  }

  async function signInGoogle(req, { subject, email, name }, token) {
    const identity = await db.prepare(`
      SELECT users.id, users.email FROM google_identities
      JOIN users ON users.id = google_identities.user_id WHERE subject = ?
    `).get(subject);
    if (identity) {
      if (identity.email !== email || await security.isPending(identity.id)) return null;
      return saveSession(req, identity, token);
    }
    const user = await verifiedUser(email);
    if (!user) return null;
    const linked = await db.prepare(`
      INSERT INTO google_identities (subject, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING RETURNING subject
    `).get(subject, user.id);
    if (!linked) return null;
    if (user.created && name) {
      await db.prepare("INSERT INTO user_profiles (user_id, display_name) VALUES (?, ?)").run(user.id, name);
    }
    return saveSession(req, user, token);
  }

  router.use(createGoogleSignIn(config, store, { protectMutation, signIn: signInGoogle, writeSession }, googleSignInFetch));

  router.post("/auth/request", protectMutation, requireLocalSignIn, async (req, res) => {
    const { email } = parse(requestSchema, req.body);
    await consume(db, "request-ip:" + req.ip, 15, tenMinutes);
    await consume(db, "request-email:" + email, 3, tenMinutes);
    const user = await db.prepare("SELECT id FROM users WHERE email = ?").get(email);
    if (user && await security.isPending(user.id)) return res.json({ ok: true });
    const code = String(randomInt(0, 1_000_000)).padStart(6, "0");
    const hashed = codeDigest(secret, email, code);
    await db.prepare(`
      INSERT INTO codes (email, digest, expires_at, attempts) VALUES (?, ?, ?, 0)
      ON CONFLICT (email) DO UPDATE SET digest = excluded.digest, expires_at = excluded.expires_at, attempts = 0
    `).run(email, hashed, Date.now() + tenMinutes);
    try {
      await dispatch.sendCode(email, code);
    } catch {
      await db.prepare("DELETE FROM codes WHERE email = ? AND digest = ?").run(email, hashed);
      throw new HttpError(503, "Email delivery is temporarily unavailable. Try again shortly.");
    }
    res.json(dispatch.enabled ? { ok: true } : { ok: true, devCode: code });
  });

  router.post("/auth/verify", protectMutation, requireLocalSignIn, async (req, res) => {
    const { email, code } = parse(verifySchema, req.body);
    await consume(db, "verify-ip:" + req.ip, 30, tenMinutes);
    await consume(db, "verify-email:" + email, 12, tenMinutes);
    const token = randomToken();
    const result = await transaction(async () => {
      const record = await db.prepare("SELECT * FROM codes WHERE email = ?").get(email);
      if (!record || record.expires_at <= Date.now() || record.attempts >= 5) return null;
      if (!safeEqual(record.digest, codeDigest(secret, email, code))) {
        await db.prepare("UPDATE codes SET attempts = attempts + 1 WHERE email = ?").run(email);
        return null;
      }
      await db.prepare("DELETE FROM codes WHERE email = ?").run(email);
      const user = await verifiedUser(email);
      return user && saveSession(req, user, token);
    });
    if (!result) throw new HttpError(401, "The code is invalid or has expired. Request a new code to try again.");
    writeSession(res, token).json(result);
  });

  router.post("/auth/logout", protectMutation, async (req, res) => {
    const actor = await session(req);
    if (actor) await db.prepare("DELETE FROM sessions WHERE digest = ?").run(actor.digest);
    clearSession(res).json({ ok: true });
  });

  router.use(security.router);

  router.get("/me", requireSession, async (req, res) => res.json(await me(req.actor)));

  router.patch("/me/onboarding", protectMutation, requireSession, async (req, res) => {
    await onboarding.update(req.actor, req.body);
    dispatch.kick();
    const actor = await session(req);
    if (!actor) throw new HttpError(401, "Sign in to continue.");
    res.json(await me(actor));
  });

  router.use(createAccountProfile(config, store, dispatch, { protectMutation, requireSession, me, secret, acceptInvitations }));

  router.post("/workspace", protectMutation, requireSession, async (req, res) => {
    const { name } = parse(workspaceSchema, req.body);
    const workspace = await transaction(async () => {
      const owned = await db.prepare("SELECT count(*) AS count FROM memberships WHERE user_id = ? AND role = 'owner'").get(req.actor.id);
      if (owned.count >= 5) throw new HttpError(403, "This account has reached its workspace limit.");
      const workspaceId = await createWorkspace(req.actor.id, name);
      await dispatch.syncIdentity("user", req.actor.id);
      await db.prepare("UPDATE sessions SET workspace = ? WHERE digest = ?").run(workspaceId, req.actor.digest);
      return workspaceId;
    });
    res.status(201).json(await me({ ...req.actor, workspace, name, plan: "free", role: "owner" }));
  });

  router.patch("/workspace", protectMutation, requireSession, requireOwner, async (req, res) => {
    const { name } = parse(workspaceSchema, req.body);
    await transaction(async () => {
      await db.prepare("UPDATE workspaces SET name = ? WHERE id = ?").run(name, req.actor.workspace);
      await dispatch.syncIdentity("workspace", req.actor.workspace);
    });
    res.json(await me({ ...req.actor, name }));
  });

  function workspaceMembership(userId, workspace) {
    return db.prepare(`
      SELECT workspaces.id, workspaces.name, workspaces.plan, memberships.role
      FROM workspaces JOIN memberships ON memberships.workspace = workspaces.id
      WHERE workspaces.id = ? AND memberships.user_id = ? AND memberships.active = 1
    `).get(workspace, userId);
  }

  async function selectWorkspace(actor, selected) {
    const updated = await db.prepare("UPDATE sessions SET workspace = ? WHERE digest = ?").run(selected.id, actor.digest);
    if (!updated.changes) throw new HttpError(401, "Sign in to continue.");
    return { ...actor, workspace: selected.id, name: selected.name, plan: selected.plan, role: selected.role };
  }

  router.delete("/workspace", protectMutation, requireSession, requireOwner, async (req, res) => {
    const { id: workspace, name } = parse(workspaceDeletionSchema, req.body);
    const replacement = await transaction(async () => {
      const current = await session(req);
      if (!current || current.id !== req.actor.id) throw new HttpError(401, "Sign in to continue.");
      if (current.workspace !== workspace) throw new HttpError(409, "Switch to the workspace you want to delete and try again.");
      if (current.role !== "owner") throw new HttpError(403, "A workspace owner must make this change.");
      if (current.name !== name) throw new HttpError(400, "Enter the workspace name to confirm deletion.");

      const billing = await db.prepare("SELECT stripe_subscription, checkout_until FROM workspaces WHERE id = ?").get(workspace);
      if (billing.stripe_subscription) throw new HttpError(409, "Cancel this workspace’s active subscription before deleting it.");
      if (billing.checkout_until > Date.now()) throw new HttpError(409, "Wait for this workspace’s billing checkout to expire before deleting it.");

      const next = await db.prepare(`
        SELECT workspaces.id, workspaces.name, workspaces.plan, memberships.role
        FROM memberships JOIN workspaces ON workspaces.id = memberships.workspace
        WHERE memberships.user_id = ? AND memberships.active = 1 AND memberships.workspace <> ?
        ORDER BY workspaces.created_at, workspaces.id LIMIT 1
      `).get(current.id, workspace);
      if (!next) throw new HttpError(409, "Add another workspace before deleting your only workspace.");

      const memberWithoutWorkspace = await db.prepare(`
        SELECT 1 FROM memberships AS departing
        WHERE departing.workspace = ? AND departing.active = 1 AND departing.user_id <> ?
          AND NOT EXISTS (SELECT 1 FROM account_deletions WHERE user_id = departing.user_id)
          AND NOT EXISTS (
            SELECT 1 FROM memberships AS available
            WHERE available.user_id = departing.user_id AND available.active = 1 AND available.workspace <> departing.workspace
          )
        LIMIT 1
      `).get(workspace, current.id);
      if (memberWithoutWorkspace) throw new HttpError(409, "Give each active team member access to another workspace before deleting this one.");

      const switched = await selectWorkspace(current, next);
      await db.prepare("DELETE FROM usage_notifications WHERE scope LIKE ?").run(workspace + ":%");
      await db.prepare("DELETE FROM workspaces WHERE id = ?").run(workspace);
      await dispatch.syncIdentity("workspace", workspace);
      return switched;
    });
    dispatch.kick();
    res.json(await me(replacement));
  });

  router.post("/workspace/switch", protectMutation, requireSession, async (req, res) => {
    const { id: workspace } = parse(uuidSchema, req.body);
    const switched = await transaction(async () => {
      const selected = await workspaceMembership(req.actor.id, workspace);
      if (!selected) throw new HttpError(404, "Workspace not found.");
      return selectWorkspace(req.actor, selected);
    });
    res.json(await me(switched));
  });

  router.post("/workspace/join", protectMutation, requireSession, async (req, res) => {
    const { id: token } = parse(uuidSchema, req.body);
    const actor = req.actor;
    const joined = await transaction(async () => {
      const current = await session(req);
      if (!current || current.id !== actor.id || current.email !== actor.email) {
        throw new HttpError(401, "Sign in again to open this invitation.");
      }
      const link = await invitationLink(token, actor.email);
      const accepted = !link && await acceptedLink(token, actor.id);
      const workspace = link?.workspace ?? accepted?.workspace ?? token;
      let selected = await workspaceMembership(actor.id, workspace);
      if (!selected) {
        await acceptInvitations(actor, workspace, link?.id);
        selected = await workspaceMembership(actor.id, workspace);
      }
      if (!selected) throw new HttpError(404, "This invitation is unavailable for this email. Sign in with the invited address or ask the workspace owner for a new invitation.");
      if (link) await db.prepare(`
        INSERT INTO accepted_workspace_invitation_links (token, workspace, user_id, expires_at) VALUES (?, ?, ?, ?)
        ON CONFLICT (token) DO NOTHING
      `).run(token, workspace, actor.id, link.expires_at);
      return selectWorkspace(actor, selected);
    });
    dispatch.kick();
    res.json(await me(joined));
  });

  function invitationLink(token, email) {
    return db.prepare(`
      SELECT invitations.id, invitations.workspace, workspaces.name,
        form_editor_invitations.invitation_id IS NOT NULL AS can_edit, invitations.expires_at
      FROM workspace_invitation_links AS links
      JOIN invitations ON invitations.id = links.invitation_id JOIN workspaces ON workspaces.id = invitations.workspace
      LEFT JOIN form_editor_invitations ON form_editor_invitations.invitation_id = invitations.id
      WHERE links.token = ? AND invitations.email = ? AND invitations.expires_at > ?
    `).get(token, email, Date.now());
  }

  function acceptedLink(token, userId) {
    return db.prepare(`
      SELECT workspaces.name, receipts.workspace FROM accepted_workspace_invitation_links AS receipts
      JOIN workspaces ON workspaces.id = receipts.workspace
      JOIN memberships ON memberships.workspace = receipts.workspace AND memberships.user_id = receipts.user_id AND memberships.active = 1
      WHERE receipts.token = ? AND receipts.user_id = ? AND receipts.expires_at > ?
    `).get(token, userId, Date.now());
  }

  router.get("/workspace/invitations/:token", requireSession, async (req, res) => {
    const { id: token } = parse(uuidSchema, { id: req.params.token });
    const link = await invitationLink(token, req.actor.email);
    if (!link) {
      const accepted = await acceptedLink(token, req.actor.id);
      if (accepted) return res.json({ name: accepted.name, accepted: true });
      throw new HttpError(404, "This invitation is unavailable for this email.");
    }
    res.json({ name: link.name, access: link.can_edit ? "edit" : "view", expiresAt: new Date(link.expires_at).toISOString() });
  });

  router.get("/me/workspace-invitations", requireSession, async (req, res) => {
    const pending = await db.prepare(`
      SELECT links.token, workspaces.name, invitations.expires_at,
        EXISTS (SELECT 1 FROM form_editor_invitations WHERE invitation_id = invitations.id) AS can_edit
      ${invitationInboxScope} ORDER BY invitations.expires_at DESC, invitations.id
    `).all(req.actor.email, Date.now());
    res.json({ invitations: pending.map(row => ({
      id: row.token, name: row.name, access: row.can_edit ? "edit" : "view",
      expiresAt: new Date(row.expires_at).toISOString(),
    })) });
  });

  router.get("/workspace/members", requireSession, async (req, res) => {
    const members = await db.prepare(`
      SELECT users.id, users.email, memberships.role,
        CASE WHEN memberships.active = 1 THEN 'active' ELSE 'inactive' END AS status,
        CASE WHEN memberships.role = 'owner' OR form_editor_grants.user_id IS NOT NULL THEN 'edit' ELSE 'view' END AS access
      FROM users JOIN memberships ON users.id = memberships.user_id
      LEFT JOIN form_editor_grants ON form_editor_grants.workspace = memberships.workspace AND form_editor_grants.user_id = users.id
      WHERE memberships.workspace = ? AND (memberships.active = 1 OR ? = 'owner')
      ORDER BY memberships.role DESC, users.email
    `).all(req.actor.workspace, req.actor.role);
    const now = Date.now();
    const pending = req.actor.role === "owner" ? await db.prepare(`
      SELECT invitations.id, email, invitations.expires_at, links.token,
        CASE WHEN form_editor_invitations.invitation_id IS NULL THEN 'view' ELSE 'edit' END AS access,
        jobs.status AS delivery_status
      FROM invitations LEFT JOIN form_editor_invitations ON form_editor_invitations.invitation_id = invitations.id
      LEFT JOIN workspace_invitation_links AS links ON links.invitation_id = invitations.id
      LEFT JOIN dispatch_jobs AS jobs ON jobs.id = links.job_id
      WHERE invitations.workspace = ? AND invitations.expires_at > ?
      ORDER BY CASE WHEN invitations.expires_at > ? THEN 0 ELSE 1 END, email
    `).all(req.actor.workspace, now - expiredInvitationRetention, now) : [];
    res.json({ members, invitations: pending.map(invitation => {
      const expired = invitation.expires_at <= now;
      return {
        id: invitation.id, email: invitation.email, role: "member", access: invitation.access,
        url: expired ? null : config.origin + "/app/invite/" + (invitation.token ?? req.actor.workspace),
        revision: invitation.token,
        delivery: invitation.delivery_status,
        expired, expiresAt: new Date(invitation.expires_at).toISOString(),
      };
    }) });
  });

  async function issueInvitation(workspace, email, access) {
    const workspaceRow = await db.prepare("SELECT plan FROM workspaces WHERE id = ?").get(workspace);
    if (!workspaceRow) throw new HttpError(404, "Workspace not found.");
    const { plan } = workspaceRow;
    const existing = await db.prepare(`
      SELECT memberships.active FROM memberships JOIN users ON users.id = memberships.user_id
      WHERE workspace = ? AND email = ?
    `).get(workspace, email);
    if (existing) throw new HttpError(409, existing.active ? "This email already belongs to a workspace member."
      : "This member is inactive. Activate them from Team management.");
    const { memberLimit } = await workspaceCapacity(config, db, workspace, plan);
    if (await occupiedTeamSeats(workspace, email) >= memberLimit) throw new HttpError(403, "This workspace has no open team seats.");
    if (access === "edit" && !formEditingAvailable(plan)) throw new HttpError(403, "Form editing for teammates requires a team plan.");
    await consume(db, "invite:" + workspace, 10, day);
    const expiresAt = Date.now() + invitationLife;
    const row = await db.prepare(`
      INSERT INTO invitations (id, workspace, email, expires_at) VALUES (?, ?, ?, ?)
      ON CONFLICT (workspace, email) DO UPDATE SET expires_at = excluded.expires_at RETURNING id
    `).get(id(), workspace, email, expiresAt);
    if (access === "edit") {
      await db.prepare("INSERT INTO form_editor_invitations (invitation_id) VALUES (?) ON CONFLICT (invitation_id) DO NOTHING")
        .run(row.id);
    } else {
      await db.prepare("DELETE FROM form_editor_invitations WHERE invitation_id = ?").run(row.id);
    }
    const token = id();
    const jobId = await dispatch.enqueue("invitation-email", { invitationId: row.id }, { expiresIn: invitationLife });
    await db.prepare(`
      INSERT INTO workspace_invitation_links (invitation_id, token, job_id) VALUES (?, ?, ?)
      ON CONFLICT (invitation_id) DO UPDATE SET token = excluded.token, job_id = excluded.job_id
    `).run(row.id, token, jobId);
    return { id: row.id, email, role: "member", access, expiresAt: new Date(expiresAt).toISOString(),
      url: config.origin + "/app/invite/" + token, revision: token, delivery: "queued", expired: false };
  }

  router.post("/workspace/invitations", protectMutation, requireSession, requireOwner, async (req, res) => {
    const { email, access } = parse(invitationSchema, req.body);
    const invitation = await transaction(() => issueInvitation(req.actor.workspace, email, access));
    dispatch.kick();
    res.status(201).json({ invitation });
  });

  async function currentInvitation(workspace, invitationId, revision) {
    const current = await db.prepare(`
      SELECT invitations.email, links.token, invitations.expires_at,
        CASE WHEN form_editor_invitations.invitation_id IS NULL THEN 'view' ELSE 'edit' END AS access
      FROM invitations LEFT JOIN workspace_invitation_links AS links ON links.invitation_id = invitations.id
      LEFT JOIN form_editor_invitations ON form_editor_invitations.invitation_id = invitations.id
      WHERE invitations.workspace = ? AND invitations.id = ?
    `).get(workspace, invitationId);
    if (!current || current.expires_at <= Date.now() - expiredInvitationRetention) {
      throw new HttpError(404, "Invitation not found. Refresh the team list.");
    }
    if (current.token !== revision) {
      throw new HttpError(409, "This invitation changed. Review the current invitation and try again.");
    }
    return current;
  }

  router.post("/workspace/invitations/:id/resend", protectMutation, requireSession, requireOwner, async (req, res) => {
    const { id: invitationId } = parse(uuidSchema, { id: req.params.id });
    const { revision } = parse(invitationRevision, req.body);
    const { workspace } = req.actor;
    const invitation = await transaction(async () => {
      const current = await currentInvitation(workspace, invitationId, revision);
      return issueInvitation(workspace, current.email, current.access);
    });
    dispatch.kick();
    res.status(201).json({ invitation });
  });

  router.delete("/workspace/invitations/:id", protectMutation, requireSession, requireOwner, async (req, res) => {
    const { id: invitationId } = parse(uuidSchema, { id: req.params.id });
    const { workspace } = req.actor;
    const input = req.body === undefined ? null : parse(invitationRevision, req.body);
    await transaction(async () => {
      if (input) await currentInvitation(workspace, invitationId, input.revision);
      const deleted = await db.prepare("DELETE FROM invitations WHERE id = ? AND workspace = ?").run(invitationId, workspace);
      if (!deleted.changes) throw new HttpError(404, "Invitation not found.");
    });
    res.json({ ok: true });
  });

  router.patch("/workspace/members/:id", protectMutation, requireSession, requireOwner, async (req, res) => {
    const { access } = parse(memberAccessSchema, req.body);
    const { workspace, plan } = req.actor;
    const member = await transaction(async () => {
      const record = await db.prepare(`
        SELECT users.id, users.email, memberships.role FROM users JOIN memberships ON users.id = memberships.user_id
        WHERE users.id = ? AND memberships.workspace = ? AND memberships.role = 'member'
      `).get(req.params.id, workspace);
      if (!record) throw new HttpError(404, "Team member not found.");
      if (access === "edit") {
        if (!formEditingAvailable(plan) || await activeMemberCount(workspace) > (await workspaceCapacity(config, db, workspace, plan)).memberLimit) {
          throw new HttpError(403, "This plan does not cover form editing for the current team.");
        }
        await db.prepare("INSERT INTO form_editor_grants (workspace, user_id) VALUES (?, ?) ON CONFLICT (workspace, user_id) DO NOTHING")
          .run(workspace, record.id);
      } else {
        await db.prepare("DELETE FROM form_editor_grants WHERE workspace = ? AND user_id = ?").run(workspace, record.id);
      }
      return { ...record, access };
    });
    res.json({ member });
  });

  router.put("/workspace/members/:id/activation", protectMutation, requireSession, requireOwner, async (req, res) => {
    const { active } = parse(memberActivationSchema, req.body);
    const { id: userId } = parse(uuidSchema, { id: req.params.id });
    const { workspace } = req.actor;
    await transaction(async () => {
      const member = await db.prepare(`
        SELECT memberships.active, workspaces.plan, users.email FROM memberships
        JOIN workspaces ON workspaces.id = memberships.workspace JOIN users ON users.id = memberships.user_id
        WHERE memberships.workspace = ? AND memberships.user_id = ? AND memberships.role = 'member'
      `).get(workspace, userId);
      if (!member) throw new HttpError(404, "Team member not found.");
      if (Boolean(member.active) === active) return;
      if (active && await occupiedTeamSeats(workspace, member.email) >= (await workspaceCapacity(config, db, workspace, member.plan)).memberLimit) {
        throw new HttpError(409, "All team seats are in use. Free up a seat or upgrade to activate this member.");
      }
      await db.prepare("UPDATE memberships SET active = ? WHERE workspace = ? AND user_id = ?").run(Number(active), workspace, userId);
      if (!active) await db.prepare("DELETE FROM sessions WHERE user_id = ? AND workspace = ?").run(userId, workspace);
      if (active) await db.prepare("DELETE FROM invitations WHERE workspace = ? AND email = ?").run(workspace, member.email);
      await db.prepare("DELETE FROM notification_addresses WHERE workspace = ? AND email = ?").run(workspace, member.email);
      await dispatch.syncIdentity("user", userId);
    });
    dispatch.kick();
    res.json({ ok: true });
  });

  router.delete("/workspace/members/:id", protectMutation, requireSession, requireOwner, async (req, res) => {
    await transaction(async () => {
      const deleted = await db.prepare("DELETE FROM memberships WHERE user_id = ? AND workspace = ? AND role = 'member'")
        .run(req.params.id, req.actor.workspace);
      if (!deleted.changes) throw new HttpError(404, "Team member not found.");
      await db.prepare("DELETE FROM sessions WHERE user_id = ? AND workspace = ?").run(req.params.id, req.actor.workspace);
      await db.prepare("DELETE FROM notification_addresses WHERE workspace = ? AND email = (SELECT email FROM users WHERE id = ?)")
        .run(req.actor.workspace, req.params.id);
      await db.prepare("UPDATE forms SET recipient_email = ? WHERE recipient_email = (SELECT email FROM users WHERE id = ?) AND workspace = ?")
        .run(req.actor.email, req.params.id, req.actor.workspace);
      await dispatch.syncIdentity("user", req.params.id);
    });
    dispatch.kick();
    res.json({ ok: true });
  });

  return { router, requireSession, requireOwner, requireFormManager, protectMutation, protectPublicMutation, readSession: session };
}
