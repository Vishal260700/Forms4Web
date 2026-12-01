import { plans } from "./config.js";

function periodBefore(date) {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1, 1)).toISOString().slice(0, 7);
}

const reportMonth = new Intl.DateTimeFormat("en", { month: "long", year: "numeric", timeZone: "UTC" });
const planThresholds = Object.entries(plans).map(([plan, { submissions }]) =>
  `('${plan}', ${Math.ceil(submissions * 0.9)}, ${submissions})`).join(", ");

export async function enqueueAccountUsageEmails({ db, transaction }, dispatch, now = new Date(), limit = 50) {
  if (!dispatch.enabled) return false;
  const current = now.toISOString().slice(0, 7);
  const previous = periodBefore(now);
  const startOfMonth = current + "-01T00:00:00.000Z";
  const { queued, more } = await transaction(async () => {
    const claim = db.prepare("INSERT INTO usage_notifications (scope, period, kind) VALUES (?, ?, ?) ON CONFLICT DO NOTHING");
    let count = 0;

    const reports = await db.prepare(`
      WITH reporting_accounts AS (
        SELECT prefs.user_id FROM user_preferences AS prefs
        WHERE prefs.monthly_email = 1 AND prefs.monthly_email_since < ?
          AND EXISTS (
            SELECT 1 FROM memberships WHERE user_id = prefs.user_id AND role = 'owner'
          )
          AND NOT EXISTS (
            SELECT 1 FROM usage_notifications WHERE scope = prefs.user_id AND period = ? AND kind = 'monthly'
          )
        ORDER BY prefs.user_id LIMIT ?
      )
      SELECT prefs.user_id, workspaces.id AS workspace, workspaces.name, COALESCE(usage.count, 0) AS accepted
      FROM reporting_accounts AS prefs
      JOIN memberships ON memberships.user_id = prefs.user_id AND memberships.role = 'owner'
      JOIN workspaces ON workspaces.id = memberships.workspace
      LEFT JOIN usage ON usage.workspace = workspaces.id AND usage.period = ?
      ORDER BY prefs.user_id, workspaces.name, workspaces.id
    `).all(startOfMonth, previous, limit, previous);
    const byAccount = new Map();
    for (const row of reports) {
      if (!byAccount.has(row.user_id)) byAccount.set(row.user_id, []);
      byAccount.get(row.user_id).push(row);
    }
    const month = reportMonth.format(new Date(previous + "-01T00:00:00Z"));
    for (const [userId, workspaces] of byAccount) {
      const claimed = await claim.run(userId, previous, "monthly");
      if (!claimed.changes) continue;
      await dispatch.enqueue("account-usage", {
        userId,
        preference: "monthlyEmail",
        workspaceIds: workspaces.map(workspace => workspace.workspace),
        subject: "Your Forms4Web usage in " + month,
        text: ["Accepted submissions in " + month, "", ...workspaces.map(row => row.name + " — " + row.accepted + " submissions")].join("\n"),
      });
      count++;
    }

    const usages = await db.prepare(`
      WITH thresholds(plan, near_limit, quota_limit) AS (VALUES ${planThresholds}),
      candidates AS (
        SELECT usage.workspace, usage.count, workspaces.name, memberships.user_id, thresholds.quota_limit,
          CASE WHEN usage.count >= thresholds.quota_limit THEN 'quota-100' ELSE 'quota-90' END AS kind
        FROM usage JOIN workspaces ON workspaces.id = usage.workspace
        JOIN thresholds ON thresholds.plan = workspaces.plan
        JOIN memberships ON memberships.workspace = usage.workspace AND memberships.role = 'owner'
        WHERE usage.period = ? AND usage.count >= thresholds.near_limit
      )
      SELECT * FROM candidates WHERE NOT EXISTS (
        SELECT 1 FROM usage_notifications WHERE scope = candidates.workspace || ':' || candidates.user_id
          AND period = ? AND kind = candidates.kind
      ) ORDER BY workspace, user_id LIMIT ?
    `).all(current, current, limit);
    for (const usage of usages) {
      const full = usage.kind === "quota-100";
      const scope = usage.workspace + ":" + usage.user_id;
      const claimed = await claim.run(scope, current, usage.kind);
      if (!claimed.changes) continue;
      if (full) await claim.run(scope, current, "quota-90");
      await dispatch.enqueue("account-usage", {
        userId: usage.user_id,
        workspaceIds: [usage.workspace],
        quota: full ? 1 : 0.9,
        period: current,
        subject: full ? "This Forms4Web workspace has reached its submission limit" : "This Forms4Web workspace is nearing its submission limit",
        text: usage.name + " has used " + usage.count + " of " + usage.quota_limit + " submissions in the current UTC month. " +
          (full ? "New submissions are paused until usage resets or you upgrade." : "Review Billing & usage to track the remaining allowance."),
      });
      count++;
    }

    return { queued: count, more: byAccount.size === limit || usages.length === limit };
  });
  if (queued > 0) dispatch.kick();
  return more;
}
