import { plans } from "./config.js";

export function submissionUsageWindow(asOf = Date.now()) {
  const date = new Date(asOf);
  return {
    period: date.toISOString().slice(0, 7),
    resetsAt: new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)).toISOString(),
  };
}

export async function readSubmissionUsage(db, workspace, plan, asOf) {
  const window = submissionUsageWindow(asOf);
  const row = await db.prepare("SELECT count FROM usage WHERE workspace = ? AND period = ?").get(workspace, window.period);
  return { ...window, used: row?.count ?? 0, limit: plans[plan].submissions };
}
