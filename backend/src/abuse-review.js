import { statSync } from "node:fs";
import { z } from "zod";
import { loadConfig } from "./config.js";
import { HttpError, nowIso, parse } from "./primitives.js";
import { openRuntimeStore } from "./runtime-store.js";

const statuses = ["pending", "in_review", "resolved", "dismissed"];
const usage = `Usage
  npm run abuse:review -- list [${[...statuses, "all"].join("|")}] [offset]
  npm run abuse:review -- show REPORT_ID
  npm run abuse:review -- status REPORT_ID ${statuses.join("|")}`;
const pageSize = 50;
const summary = `report.id, report.created_at AS "createdAt", COALESCE(review.status, 'pending') AS status, review.updated_at AS "updatedAt"`;
const abuseReports = `
  FROM support_requests AS report LEFT JOIN abuse_report_reviews AS review ON review.report_id = report.id
  WHERE report.kind = 'abuse'
`;

async function listReports(db, status, offset) {
  const reports = await db.prepare(`
    SELECT ${summary} ${abuseReports}
    AND (? = 'all' OR COALESCE(review.status, 'pending') = ?)
    ORDER BY report.created_at DESC, report.id DESC LIMIT ? OFFSET ?
  `).all(status, status, pageSize + 1, offset);
  return { reports: reports.slice(0, pageSize), nextOffset: reports.length > pageSize ? offset + pageSize : null };
}

async function findReport(db, reportId, withDetails = false) {
  const report = await db.prepare(`SELECT ${summary}${withDetails ? ", report.details" : ""} ${abuseReports} AND report.id = ?`).get(reportId);
  if (!report) throw new HttpError(404, "No abuse report matches that reference.");
  return report;
}

function setStatus({ db, transaction }, reportId, status) {
  return transaction(async () => {
    const report = await findReport(db, reportId);
    if (report.status === status) return report;
    const updatedAt = nowIso();
    await db.prepare(`
      INSERT INTO abuse_report_reviews (report_id, status, updated_at) VALUES (?, ?, ?)
      ON CONFLICT (report_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at
    `).run(reportId, status, updatedAt);
    return { ...report, status, updatedAt };
  });
}

function reviewCommand(args) {
  const [action, first, second, ...rest] = args;
  if (rest.length) throw new HttpError(400, usage);
  if (action === "list") {
    const status = parse(z.enum([...statuses, "all"]), first ?? "pending");
    const offset = parse(z.string().regex(/^\d+$/).pipe(z.coerce.number().int().nonnegative()), second ?? "0");
    return ({ db }) => listReports(db, status, offset);
  }
  if (action === "show" && first && second === undefined) {
    const reportId = parse(z.uuid(), first);
    return async ({ db, unpack }) => {
      const { details, ...report } = await findReport(db, reportId, true);
      return { ...report, details: unpack(details) };
    };
  }
  if (action === "status" && first && second) {
    const reportId = parse(z.uuid(), first);
    const status = parse(z.enum(statuses), second);
    return store => setStatus(store, reportId, status);
  }
  throw new HttpError(400, usage);
}

const args = process.argv.slice(2);
if (args.length === 1 && ["--help", "-h"].includes(args[0])) {
  console.log(usage);
} else {
  let store;
  try {
    const run = reviewCommand(args);
    const config = loadConfig();
    if (!config.DATABASE_URL && !statSync(config.DATA_PATH, { throwIfNoEntry: false })?.isFile()) {
      throw new HttpError(400, "Set DATA_PATH to the existing deployment database file.");
    }
    store = await openRuntimeStore(config);
    // JSON escapes ASCII control characters. Also escape terminal and bidirectional Unicode controls from report text.
    const output = JSON.stringify(await run(store), null, 2).replace(/[\u007f-\u009f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,
      character => "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"));
    console.log(output);
  } catch (error) {
    console.error(error instanceof HttpError ? error.message : "Could not review abuse reports. Check the deployment database and encryption key.");
    process.exitCode = 1;
  } finally {
    await store?.db.close();
  }
}
