import { purgeAccountDeletions } from "./account-security.js";
import { enqueueAccountUsageEmails } from "./account-usage-email.js";
import { analyticsHistoryDays } from "./analytics.js";
import { day, expiredInvitationRetention } from "./config.js";

const drainInterval = 500;
const normalInterval = 60_000;
const defaultBatchSize = 250;

// Table, primary key, expiry column, cutoff, and an optional additional filter and batch size.
const retentionRules = [
  ["codes", "email", "expires_at", "timestamp"],
  ["account_email_changes", "user_id", "expires_at", "timestamp"],
  ["account_security_codes", "user_id, purpose", "expires_at", "timestamp"],
  ["google_sign_in_flows", "state_digest", "expires_at", "timestamp"],
  ["sessions", "digest", "expires_at", "timestamp"],
  ["google_sheets_oauth_states", "state_digest", "expires_at", "timestamp"],
  ["telegram_connection_proofs", "proof_id", "expires_at", "timestamp"],
  ["invitations", "id", "expires_at", "invitations"],
  ["accepted_workspace_invitation_links", "token", "expires_at", "timestamp"],
  ["notification_addresses", "workspace, email", "expires_at", "timestamp", "verified_at IS NULL"],
  ["submission_receipts", "form_id, key_digest", "expires_at", "timestamp"],
  ["form_creation_receipts", "workspace, user_id, request_id", "expires_at", "timestamp"],
  ["demo_submissions", "session_digest", "expires_at", "timestamp"],
  ["rate_limits", "bucket, starts_at", "starts_at", "rate"],
  ["billing_events", "id", "received_at", "billing"],
  ["billing_reconciliation_leases", "subscription_id", "held_until", "reconciliation"],
  ["health_samples", "checked_at", "checked_at", "health"],
  ["support_requests", "id", "created_at", "support"],
  ["usage", "workspace, period", "period", "usage"],
  ["spam_usage", "workspace, period", "period", "usage"],
  ["usage_notifications", "scope, period, kind", "period", "usageNotifications"],
  ["smtp_monthly_usage", "period, category", "period", "usageNotifications"],
  ["analytics_events", "id", "event_day", "formActivity"],
  ["form_activity_daily", "form_id, event_day", "event_day", "formActivity"],
  ["archived_form_activity_daily", "workspace, event_day", "event_day", "formActivity"],
  ["workspace_activity_minutes", "workspace, event_minute", "event_minute", "formActivity"],
  ["submissions", "id", "expires_at", "submissions", null, 16],
];

export function createMaintenance(store, dispatch, { clock = Date.now, keepAlive = false, reportProgress } = {}) {
  const { db } = store;
  const lock = db.dialect === "postgres" ? " FOR UPDATE SKIP LOCKED" : "";
  const retention = retentionRules.map(([table, key, expires, cutoff, filter, limit = defaultBatchSize]) => {
    const comparison = ["timestamp", "submissions", "invitations"].includes(cutoff) ? "<=" : "<";
    const extra = filter ? " AND " + filter : "";
    const statement = db.prepare(`
      DELETE FROM ${table} WHERE (${key}) IN (
        SELECT ${key} FROM ${table} WHERE ${expires} ${comparison} ?${extra}
        ORDER BY ${expires} LIMIT ?${lock}
      )
    `);
    return { cutoff, limit, statement };
  });
  const begin = db.prepare(`
    INSERT INTO worker_progress (role, last_started_at) VALUES ('cleanup', ?)
    ON CONFLICT (role) DO UPDATE SET last_started_at = excluded.last_started_at
    WHERE worker_progress.last_started_at < excluded.last_started_at
  `);
  const succeed = db.prepare(`
    UPDATE worker_progress SET last_succeeded_at = ? WHERE role = 'cleanup'
      AND (last_succeeded_at IS NULL OR last_succeeded_at < ?)
  `);
  const fail = db.prepare(`
    UPDATE worker_progress SET last_failed_at = ? WHERE role = 'cleanup'
      AND (last_failed_at IS NULL OR last_failed_at < ?)
  `);
  let accountCursor = null;
  let timer;
  let pending;
  let started = false;
  let stopped = false;

  async function run() {
    if (stopped) return false;
    const now = clock();
    const utc = new Date(now);
    const cutoff = {
      timestamp: now,
      invitations: now - expiredInvitationRetention,
      rate: now - 2 * day,
      billing: now - 90 * day,
      reconciliation: now - 5 * 60_000,
      health: new Date(now - 90 * day).toISOString(),
      support: new Date(now - 365 * day).toISOString(),
      usage: new Date(now - 1095 * day).toISOString().slice(0, 7),
      usageNotifications: new Date(Date.UTC(utc.getUTCFullYear(), utc.getUTCMonth() - 1, 1)).toISOString().slice(0, 7),
      formActivity: new Date(now - analyticsHistoryDays * day).toISOString().slice(0, 10),
      submissions: utc.toISOString(),
    };
    await begin.run(now);
    let more = false;
    let failure;

    async function attempt(task) {
      try {
        if (await task()) more = true;
      } catch (error) {
        failure ??= error;
      }
    }

    for (const rule of retention) {
      await attempt(async () => {
        const deleted = await rule.statement.run(cutoff[rule.cutoff], rule.limit);
        return deleted.changes === rule.limit;
      });
    }
    await attempt(async () => {
      accountCursor = await purgeAccountDeletions(store, now, accountCursor, undefined, dispatch.syncIdentity);
      return Boolean(accountCursor);
    });
    await attempt(() => enqueueAccountUsageEmails(store, dispatch, utc));
    await attempt(async () => (await dispatch.expire()).more);
    const finished = clock();
    if (failure) {
      await fail.run(finished, finished);
      throw failure;
    }
    await succeed.run(finished, finished);
    return more;
  }

  function schedule(delay) {
    timer = setTimeout(() => {
      pending = run().then(async more => {
        await reportProgress?.("cleanup", true);
        return more;
      }).catch(async () => {
        console.error("Forms4Web could not complete a cleanup pass.");
        await reportProgress?.("cleanup", false);
        return false;
      }).then(more => {
        if (!stopped) schedule(more ? drainInterval : normalInterval);
      }).finally(() => { pending = undefined; });
    }, delay);
    if (!keepAlive) timer.unref();
  }

  function launch() {
    if (started || stopped) return;
    started = true;
    schedule(0);
  }

  async function stop() {
    stopped = true;
    clearTimeout(timer);
    await pending;
  }

  return { launch, run, stop };
}
