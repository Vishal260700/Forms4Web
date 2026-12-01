import { day } from "./config.js";
import { id } from "./primitives.js";
import { activityCalendar } from "./activity-calendar.js";

const batchSize = 128;
const pollInterval = 2000;
const heartbeatInterval = 15_000;
export const analyticsHistoryDays = 400;

function activityWindow(days) {
  const now = Date.now();
  return {
    start: new Date(now - (days - 1) * day).toISOString().slice(0, 10),
    end: new Date(now).toISOString().slice(0, 10),
  };
}

function activityDays(rows) {
  return rows.map(row => ({ date: row.event_day, submissions: Number(row.submissions), spam: Number(row.spam) }));
}

export function createAnalytics(config, store, reportProgress) {
  const { db, transaction } = store;
  let timer;
  let running;
  let stopping = false;
  let lastHeartbeat = 0;

  const insertEvent = db.prepare(`
    INSERT INTO analytics_events (id, form_id, event_day, accepted, queued_at) VALUES (?, ?, ?, ?, ?)
  `);
  const recordMinute = db.prepare(`
    INSERT INTO workspace_activity_minutes (workspace, event_minute, submissions, spam) VALUES (?, ?, ?, ?)
    ON CONFLICT (workspace, event_minute) DO UPDATE SET
      submissions = workspace_activity_minutes.submissions + excluded.submissions,
      spam = workspace_activity_minutes.spam + excluded.spam
  `);

  async function enqueue(formId, workspace, createdAt, accepted) {
    await insertEvent.run(id(), formId, createdAt.slice(0, 10), Number(accepted), Date.now());
    await recordMinute.run(workspace, createdAt.slice(0, 16), Number(accepted), Number(!accepted));
  }

  async function read(formId, days) {
    const { start, end } = activityWindow(days);
    const rows = await db.prepare(`
      SELECT event_day, SUM(submissions) AS submissions, SUM(spam) AS spam FROM (
        SELECT event_day, submissions, spam FROM form_activity_daily WHERE form_id = ? AND event_day BETWEEN ? AND ?
        UNION ALL
        SELECT event_day, accepted, 1 - accepted FROM analytics_events WHERE form_id = ? AND event_day BETWEEN ? AND ?
      ) AS activity
      GROUP BY event_day ORDER BY event_day
    `).all(formId, start, end, formId, start, end);
    return { start, end, days: activityDays(rows) };
  }

  function readBuckets(workspace, calendar, source, values) {
    const { start, end, transfers } = calendar;
    // Existing UTC rollups include all historical activity. Move only the events with recorded minutes.
    if (!transfers.length) return db.prepare(`
      SELECT period, CAST(SUM(submissions) AS BIGINT) AS submissions, CAST(SUM(spam) AS BIGINT) AS spam
      FROM (${source}) AS activity GROUP BY period ORDER BY period
    `).all(...values);
    return db.prepare(`
      WITH moves(start_minute, end_minute, to_period, from_period) AS (
        VALUES ${transfers.map(() => "(?, ?, ?, ?)").join(", ")}
      ), shifted AS (
        SELECT to_period, from_period, SUM(activity.submissions) AS submissions, SUM(activity.spam) AS spam
        FROM moves JOIN workspace_activity_minutes activity
          ON activity.workspace = ? AND activity.event_minute >= start_minute AND activity.event_minute < end_minute
        GROUP BY to_period, from_period
      )
      SELECT period, CAST(SUM(submissions) AS BIGINT) AS submissions, CAST(SUM(spam) AS BIGINT) AS spam
      FROM (
        ${source}
        UNION ALL SELECT to_period, submissions, spam FROM shifted
        UNION ALL SELECT from_period, -submissions, -spam FROM shifted
      ) AS activity
      WHERE period BETWEEN ? AND ?
      GROUP BY period HAVING SUM(submissions) > 0 OR SUM(spam) > 0
      ORDER BY period
    `).all(...transfers.flat(), workspace, ...values, start, end);
  }

  async function readWorkspace(workspace, days, timeZone, asOf = Date.now()) {
    const calendar = activityCalendar(asOf, timeZone, days);
    const { start, end } = calendar;
    const bounds = [workspace, start, end];
    const rows = await readBuckets(workspace, calendar, `
      SELECT activity.event_day AS period, activity.submissions, activity.spam FROM forms
      JOIN form_activity_daily activity ON activity.form_id = forms.id
      WHERE forms.workspace = ? AND activity.event_day BETWEEN ? AND ?
      UNION ALL
      SELECT events.event_day, events.accepted, 1 - events.accepted FROM forms
      JOIN analytics_events events ON events.form_id = forms.id
      WHERE forms.workspace = ? AND events.event_day BETWEEN ? AND ?
      UNION ALL
      SELECT event_day, submissions, spam FROM archived_form_activity_daily
      WHERE workspace = ? AND event_day BETWEEN ? AND ?
    `, [...bounds, ...bounds, ...bounds]);
    return { start, end, days: rows.map(({ period, submissions, spam }) => ({ date: period, submissions, spam })) };
  }

  async function readWorkspaceMonths(workspace, asOf, includeOverview, timeZone) {
    const calendar = activityCalendar(asOf, timeZone, 12, true);
    const filterPeriod = includeOverview || timeZone;
    const filter = filterPeriod ? "AND period BETWEEN ? AND ?" : "";
    const bounds = filterPeriod ? [workspace, calendar.start, calendar.end] : [workspace];
    const rows = await readBuckets(workspace, calendar, `
      SELECT period, count AS submissions, 0 AS spam FROM usage WHERE workspace = ? ${filter}
      UNION ALL
      SELECT period, 0 AS submissions, count AS spam FROM spam_usage WHERE workspace = ? ${filter}
    `, [...bounds, ...bounds]);
    return { activity: rows.slice(-12), ...(timeZone && { activityPeriod: calendar.end }) };
  }

  async function archiveForm(formId, workspace) {
    const { start, end } = activityWindow(analyticsHistoryDays + 1);
    await db.prepare(`
      INSERT INTO archived_form_activity_daily (workspace, event_day, submissions, spam)
      SELECT ?, event_day, SUM(submissions), SUM(spam) FROM (
        SELECT event_day, submissions, spam FROM form_activity_daily WHERE form_id = ? AND event_day BETWEEN ? AND ?
        UNION ALL
        SELECT event_day, accepted, 1 - accepted FROM analytics_events WHERE form_id = ? AND event_day BETWEEN ? AND ?
      ) AS activity
      GROUP BY event_day ORDER BY event_day
      ON CONFLICT (workspace, event_day) DO UPDATE SET
        submissions = archived_form_activity_daily.submissions + excluded.submissions,
        spam = archived_form_activity_daily.spam + excluded.spam
    `).run(workspace, formId, start, end, formId, start, end);
  }

  function flush() {
    return transaction(async () => {
      const lock = db.dialect === "postgres" ? " FOR UPDATE SKIP LOCKED" : "";
      const rows = await db.prepare(`
        SELECT id, form_id, event_day, accepted FROM analytics_events ORDER BY queued_at, id LIMIT ?
      ` + lock).all(batchSize);
      if (!rows.length) return 0;
      const groups = new Map();
      const cutoff = new Date(Date.now() - analyticsHistoryDays * day).toISOString().slice(0, 10);
      for (const row of rows) {
        if (row.event_day < cutoff) continue;
        const key = row.form_id + "/" + row.event_day;
        if (!groups.has(key)) groups.set(key, [row.form_id, row.event_day, 0, 0]);
        groups.get(key)[row.accepted ? 2 : 3]++;
      }
      const keys = [...groups.keys()].sort();
      if (keys.length) {
        await db.prepare(`
          INSERT INTO form_activity_daily (form_id, event_day, submissions, spam) VALUES
          ${keys.map(() => "(?, ?, ?, ?)").join(", ")}
          ON CONFLICT (form_id, event_day) DO UPDATE SET
            submissions = form_activity_daily.submissions + excluded.submissions,
            spam = form_activity_daily.spam + excluded.spam
        `).run(...keys.flatMap(key => groups.get(key)));
      }
      await db.prepare(`DELETE FROM analytics_events WHERE id IN (${rows.map(() => "?").join(", ")})`)
        .run(...rows.map(row => row.id));
      return rows.length;
    });
  }

  async function markProgress(started, succeeded) {
    const finished = Date.now();
    await db.prepare(`
      INSERT INTO worker_progress (role, last_started_at, last_succeeded_at, last_failed_at)
      VALUES ('analytics', ?, ?, ?) ON CONFLICT (role) DO UPDATE SET
        last_started_at = CASE WHEN excluded.last_started_at > worker_progress.last_started_at
          THEN excluded.last_started_at ELSE worker_progress.last_started_at END,
        last_succeeded_at = CASE WHEN worker_progress.last_succeeded_at IS NULL OR excluded.last_succeeded_at > worker_progress.last_succeeded_at
          THEN excluded.last_succeeded_at ELSE worker_progress.last_succeeded_at END,
        last_failed_at = CASE WHEN worker_progress.last_failed_at IS NULL OR excluded.last_failed_at > worker_progress.last_failed_at
          THEN excluded.last_failed_at ELSE worker_progress.last_failed_at END
    `).run(started, succeeded ? finished : null, succeeded ? null : finished);
  }

  async function run() {
    const started = Date.now();
    try {
      // Yield between bounded batches so API traffic and shutdown retain priority.
      for (let batch = 0; batch < 8 && !stopping; batch++) {
        if (await flush() < batchSize) break;
        await new Promise(resolve => setImmediate(resolve));
      }
      if (started - lastHeartbeat >= heartbeatInterval) {
        await markProgress(started, true);
        lastHeartbeat = started;
        await reportProgress?.("analytics", true);
      }
    } catch {
      console.error("Forms4Web could not update submission analytics.");
      await markProgress(started, false).catch(() => {});
      await reportProgress?.("analytics", false);
      lastHeartbeat = 0;
    }
  }

  function launch() {
    if (!["all", "analytics"].includes(config.RUNTIME_ROLE) || timer) return;
    const tick = () => {
      if (stopping || running) return;
      running = run().finally(() => { running = undefined; });
    };
    timer = setInterval(tick, pollInterval);
    if (config.RUNTIME_ROLE === "all") timer.unref();
    tick();
  }

  async function stop() {
    stopping = true;
    clearInterval(timer);
    await running;
  }

  return { enqueue, read, readWorkspace, readWorkspaceMonths, archiveForm, flush, launch, stop };
}
