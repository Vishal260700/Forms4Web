import { Router } from "express";
import { z } from "zod";
import { day, plans, spamHistoryDays } from "./config.js";
import { HttpError, nowIso, parse } from "./primitives.js";

export const retentionMaxDays = 1095;

export function submissionHistoryDays(plan) {
  return plans[plan].retentionDays;
}

export function submissionHistoryCutoff(plan, asOf) {
  return new Date(Date.parse(asOf) - submissionHistoryDays(plan) * day).toISOString();
}

export function submissionAvailableUntil(expiresAt, spamAt, plan) {
  if (!spamAt) return expiresAt;
  const spamEndsAt = new Date(Date.parse(spamAt) + spamHistoryDays(plan) * day).toISOString();
  return expiresAt && expiresAt < spamEndsAt ? expiresAt : spamEndsAt;
}

export function canRetainIndefinitely(plan) {
  return plan === "pro" || plan === "business";
}

function effectiveRetentionDays(retentionDays, plan) {
  if (retentionDays === "forever" && canRetainIndefinitely(plan)) return null;
  return typeof retentionDays === "number" ? retentionDays : plans[plan].retentionDays;
}

export function submissionExpiry(createdAt, retentionDays, plan) {
  const days = effectiveRetentionDays(retentionDays, plan);
  return days === null ? null : Date.parse(createdAt) + days * day;
}

const applySchema = z.strictObject({
  days: z.number().int().min(1).max(retentionMaxDays).nullable(),
  expiring: z.number().int().min(0),
  expiringAttachments: z.number().int().min(0).optional(),
});

export function createSubmissionRetentionRouter({ db, unpack, transaction }, auth) {
  const router = Router();
  const route = "/forms/:id/retention";
  const expiryExpression = db.dialect === "postgres"
    ? `to_char((created_at::timestamptz AT TIME ZONE 'UTC') + CAST(? AS integer) * INTERVAL '1 day', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
    : "strftime('%Y-%m-%dT%H:%M:%fZ', created_at, '+' || ? || ' days')";
  const lookup = `SELECT forms.settings, workspaces.plan FROM forms
    JOIN workspaces ON workspaces.id = forms.workspace WHERE forms.id = ? AND forms.workspace = ?`;
  const read = db.prepare(lookup);
  const lock = db.prepare(lookup + (db.dialect === "postgres" ? " FOR SHARE OF workspaces, forms" : ""));

  async function readPolicy(req, lockPolicy = false) {
    const form = await (lockPolicy ? lock : read).get(req.params.id, req.actor.workspace);
    if (!form) throw new HttpError(404, "Form not found.");
    return effectiveRetentionDays(unpack(form.settings).retentionDays, form.plan);
  }

  function scope(formId, days, asOf) {
    const expiry = days === null ? "NULL" : expiryExpression;
    const expiryValues = days === null ? [] : [days];
    const expiringBefore = days === null ? null : new Date(Date.parse(asOf) - days * day).toISOString();
    const where = `WHERE form_id = ? AND delivery_status <> 'quarantined'
      AND (expires_at IS NULL OR expires_at > ?) AND expires_at IS DISTINCT FROM ${expiry}`;
    return { expiry, expiryValues, expiringBefore, where, values: [formId, asOf, ...expiryValues] };
  }

  function impact({ expiringBefore, where, values }) {
    return db.prepare(`
      WITH affected AS (SELECT id, created_at FROM submissions ${where}),
        expiring AS (SELECT id FROM affected WHERE created_at <= ?)
      SELECT (SELECT count(*) FROM affected) AS affected,
        (SELECT count(*) FROM expiring) AS expiring,
        (SELECT count(*) FROM attachments WHERE submission_id IN (SELECT id FROM expiring)) AS "expiringAttachments"
    `).get(...values, expiringBefore);
  }

  router.get(route, auth.requireSession, auth.requireFormManager, async (req, res) => {
    const days = await readPolicy(req);
    res.json({ days, ...await impact(scope(req.params.id, days, nowIso())) });
  });

  router.post(route, auth.protectMutation, auth.requireSession, auth.requireFormManager, async (req, res) => {
    const confirmed = parse(applySchema, req.body);
    const result = await transaction(async () => {
      const days = await readPolicy(req, true);
      if (days !== confirmed.days) throw new HttpError(409, "The retention setting changed. Review its impact again.");
      const target = scope(req.params.id, days, nowIso());
      const { expiring, expiringAttachments } = await impact(target);
      if (expiring > confirmed.expiring) throw new HttpError(409, "More submissions would expire. Review the updated count before applying.");
      if (confirmed.expiringAttachments !== undefined && expiringAttachments > confirmed.expiringAttachments) {
        throw new HttpError(409, "More attachments would expire. Review the updated count before applying.");
      }
      const { changes } = await db.prepare(`UPDATE submissions SET expires_at = ${target.expiry} ${target.where}`)
        .run(...target.expiryValues, ...target.values);
      return { updated: changes, expiring };
    });
    res.json(result);
  });

  return router;
}
