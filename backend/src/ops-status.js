import { day, loadConfig } from "./config.js";
import { maxDeliveryAttempts } from "./dispatch.js";
import { openRuntimeStore } from "./runtime-store.js";
import { isLocalWorkerReady, workerReadinessKeys } from "./worker-readiness.js";

async function workerReady(config, db) {
  const expected = workerReadinessKeys(config);
  if (!expected.length) throw new Error("An independent worker role is required.");
  const rows = await db.prepare(`
    SELECT role, last_succeeded_at, last_failed_at FROM worker_progress
    WHERE role IN (${expected.map(() => "?").join(", ")})
  `).all(...expected);
  const stale = Date.now() - 5 * 60_000;
  return rows.length === expected.length &&
    rows.every(row => row.last_succeeded_at >= stale && row.last_succeeded_at >= (row.last_failed_at ?? 0));
}

async function summarize(db, config) {
  const now = Date.now();
  const period = new Date(now).toISOString().slice(0, 7);
  const [workers, delivery, recentDelivery, analytics, cleanup, smtpUsage] = await Promise.all([
    db.prepare("SELECT * FROM worker_progress ORDER BY role").all(),
    db.prepare(`
      SELECT kind,
        COUNT(*) AS pending,
        SUM(CASE WHEN available_at <= ? AND expires_at > ? AND attempts < ? THEN 1 ELSE 0 END) AS due,
        MIN(expires_at) AS first_expiration
      FROM dispatch_jobs WHERE finished_at IS NULL GROUP BY kind ORDER BY kind
    `).all(now, now, maxDeliveryAttempts),
    db.prepare(`
      SELECT kind, status, COUNT(*) AS total
      FROM dispatch_jobs WHERE finished_at >= ? GROUP BY kind, status ORDER BY kind, status
    `).all(now - day),
    db.prepare("SELECT COUNT(*) AS pending, MIN(queued_at) AS oldest_at FROM analytics_events").get(),
    db.prepare("SELECT COUNT(*) AS overdue, MIN(expires_at) AS oldest_at FROM submissions WHERE expires_at <= ?")
      .get(new Date(now).toISOString()),
    db.prepare("SELECT category, recipients, attachment_bytes FROM smtp_monthly_usage WHERE period = ? ORDER BY category").all(period),
  ]);
  return {
    observedAt: new Date(now).toISOString(),
    database: db.dialect,
    workers,
    delivery: delivery.map(({ kind, pending, due, first_expiration }) => ({
      kind, pending, due, oldestPendingAgeSeconds: Math.max(0, Math.floor((now - first_expiration + 3 * day) / 1000)),
    })),
    deliveryLast24Hours: recentDelivery,
    smtp: {
      period, usage: smtpUsage,
      notificationRecipientLimit: config.SMTP_MONTHLY_NOTIFICATION_RECIPIENTS ?? null,
      transactionalRecipientLimit: config.SMTP_MONTHLY_TRANSACTIONAL_RECIPIENTS ?? null,
      attachmentByteLimit: config.SMTP_MONTHLY_ATTACHMENT_BYTES ?? null,
    },
    analytics,
    cleanup,
  };
}

let store;
try {
  const [mode, ...extra] = process.argv.slice(2);
  if (extra.length || ![undefined, "--worker", "--container"].includes(mode)) throw new Error("Unsupported operation.");
  if (mode === "--container") {
    const monitor = Boolean(process.env.STATUS_TARGET_ORIGIN);
    if (!monitor && ["delivery", "analytics", "cleanup"].includes(process.env.RUNTIME_ROLE)) {
      if (!await isLocalWorkerReady(loadConfig())) process.exitCode = 1;
    } else {
      const port = monitor ? process.env.STATUS_PORT || 8789 : process.env.PORT || 8787;
      const path = monitor ? "/api/status" : "/api/health";
      const result = await fetch("http://127.0.0.1:" + port + path, { method: "HEAD", signal: AbortSignal.timeout(6000) });
      if (!result.ok) process.exitCode = 1;
    }
  } else {
    const config = loadConfig();
    store = await openRuntimeStore(config);
    if (!mode) {
      console.log(JSON.stringify(await summarize(store.db, config), null, 2));
    } else if (!await workerReady(config, store.db)) {
      process.exitCode = 1;
    }
  }
} catch (error) {
  console.error("Forms4Web could not read worker and queue status" + (error.code ? " (" + error.code + ")" : "") + ".");
  process.exitCode = 1;
} finally {
  await store?.db.close();
}
