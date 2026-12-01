import { Router } from "express";
import { z } from "zod";
import { plans } from "./config.js";
import { HttpError, consume, digest, id, nameSchema, nowIso, parse, randomToken } from "./primitives.js";
import { createSubmissionApiThrottle } from "./submission-api-throttle.js";

const writeScope = "submissions:write";
const serverScope = "submissions:server";
const activeKeyLimit = 10;
const paidKeysMessage = "API keys are available on Pro and Agency.";
const requestSchema = z.object({
  name: nameSchema,
  formId: z.string().uuid().optional(),
  scopes: z.array(z.enum(["forms:read", "submissions:read", writeScope, serverScope])).min(1).max(4)
    .default(["forms:read", "submissions:read"]),
});

function permitsServerSubmission(formId, scopes) {
  return Boolean(formId) && scopes.includes(writeScope) && scopes.includes(serverScope);
}

export function createReadApiKeys(store, auth) {
  const { db, transaction } = store;
  const router = Router();
  const { requireSession, requireOwner, protectMutation } = auth;
  const admitVersionedRequest = createSubmissionApiThrottle(db);

  function paid(req, _res, next) {
    if (!plans[req.actor.plan].apiKeys) throw new HttpError(403, paidKeysMessage);
    next();
  }

  function view(row) {
    return {
      id: row.id, name: row.name, prefix: row.prefix, formId: row.form_id, scopes: JSON.parse(row.scopes),
      createdAt: row.created_at, lastUsedAt: row.last_used_at,
      ...(row.revoked_at && { revokedAt: row.revoked_at }),
    };
  }

  router.get("/workspace/api-keys", requireSession, requireOwner, async (req, res) => {
    const records = await db.prepare("SELECT * FROM read_api_keys WHERE workspace = ? ORDER BY created_at DESC, id DESC")
      .all(req.actor.workspace);
    const keys = records.filter(row => row.revoked_at === null).map(view);
    const revokedKeys = records.filter(row => row.revoked_at !== null).map(view);
    res.json({ keys, revokedKeys, limit: activeKeyLimit });
  });

  router.post("/workspace/api-keys", protectMutation, requireSession, requireOwner, paid, async (req, res) => {
    const { name, formId, scopes } = parse(requestSchema, req.body);
    if (scopes.includes(serverScope) && !permitsServerSubmission(formId, scopes)) {
      throw new HttpError(400, "Server-only submissions require a key for one form with the Create submissions permission.");
    }
    const token = "f4w_" + randomToken();
    const workspace = req.actor.workspace;
    const key = await transaction(async () => {
      const current = await db.prepare("SELECT plan FROM workspaces WHERE id = ?").get(workspace);
      if (!plans[current?.plan]?.apiKeys) throw new HttpError(403, paidKeysMessage);
      if (formId && !await db.prepare("SELECT 1 FROM forms WHERE id = ? AND workspace = ?").get(formId, workspace)) {
        throw new HttpError(404, "Form not found.");
      }
      const { count } = await db.prepare("SELECT count(*) AS count FROM read_api_keys WHERE workspace = ? AND revoked_at IS NULL").get(workspace);
      if (count >= activeKeyLimit) throw new HttpError(403, `Reduce the number of active API keys below ${activeKeyLimit} before creating a new one.`);
      return db.prepare(`
        INSERT INTO read_api_keys (id, workspace, form_id, name, secret_digest, prefix, scopes, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING *
      `).get(id(), workspace, formId ?? null, name, digest(token), token.slice(0, 13), JSON.stringify([...new Set(scopes)]), nowIso());
    });
    res.status(201).json({ key: view(key), token });
  });

  router.delete("/workspace/api-keys/:id", protectMutation, requireSession, requireOwner, async (req, res) => {
    const result = await db.prepare(`
      UPDATE read_api_keys SET revoked_at = ?, secret_digest = 'revoked:' || id
      WHERE id = ? AND workspace = ? AND revoked_at IS NULL
    `).run(nowIso(), req.params.id, req.actor.workspace);
    if (!result.changes) throw new HttpError(404, "API key not found.");
    res.json({ ok: true });
  });

  const keyWithPlan = `SELECT read_api_keys.*, workspaces.plan FROM read_api_keys JOIN workspaces
    ON workspaces.id = read_api_keys.workspace WHERE read_api_keys.revoked_at IS NULL`;

  function requireScope(key, scope, formId) {
    const scopes = JSON.parse(key.scopes);
    if (!plans[key.plan].apiKeys || !scopes.includes(scope)) {
      throw new HttpError(403, "This API key cannot perform the requested operation.");
    }
    if (key.form_id && formId && key.form_id !== formId) throw new HttpError(404, "Form not found.");
    return scopes;
  }

  async function recheck(key, scope, formId) {
    const lock = db.dialect === "postgres" && scope === writeScope ? " FOR SHARE OF read_api_keys" : "";
    const current = await db.prepare(keyWithPlan + " AND read_api_keys.id = ? AND workspace = ?" + lock).get(key.id, key.workspace);
    if (!current) throw new HttpError(401, "Provide a valid API key.");
    const scopes = requireScope(current, scope, formId);
    if (key.serverOnly && (current.form_id !== formId || !permitsServerSubmission(current.form_id, scopes))) {
      throw new HttpError(403, "This API key cannot accept server-only submissions.");
    }
  }

  function authorize(scope) {
    return async (req, res, next) => {
      const token = req.get("authorization")?.match(/^Bearer (f4w_[\w-]{43})$/i)?.[1];
      const key = token && await db.prepare(keyWithPlan + " AND secret_digest = ?").get(digest(token));
      if (!key) {
        await consume(db, "invalid-api-key:" + req.ip, 60, 60_000);
        res.set("WWW-Authenticate", 'Bearer realm="Forms4Web"');
        throw new HttpError(401, "Provide a valid API key.");
      }
      const legacyPath = Boolean(req.baseUrl);
      if (legacyPath) await consume(db, "read-api-key:" + key.id, 120, 60_000);
      const scopes = requireScope(key, scope, req.params.id);
      if (!legacyPath) {
        if (scope !== writeScope) await consume(db, "versioned-read-api-key:" + key.id, 1000, 3_600_000);
        await admitVersionedRequest();
      }
      const current = nowIso();
      if (!key.last_used_at || key.last_used_at < new Date(Date.now() - 60_000).toISOString()) {
        await db.prepare("UPDATE read_api_keys SET last_used_at = ? WHERE id = ? AND revoked_at IS NULL").run(current, key.id);
      }
      req.apiKey = { id: key.id, workspace: key.workspace, formId: key.form_id,
        serverOnly: scope === writeScope && permitsServerSubmission(key.form_id, scopes) };
      next();
    };
  }

  return { router, authorize, recheck };
}
