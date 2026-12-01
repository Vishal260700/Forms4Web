import { Router } from "express";
import { z } from "zod";
import { checkGlobalStorage } from "./attachment-quota.js";
import { day } from "./config.js";
import { createMaintenance } from "./maintenance.js";
import { consume, emailSchema, HttpError, id, nameSchema, nowIso, parse, webUrl } from "./primitives.js";

const supportSchema = z.object({
  type: z.enum(["support", "help", "contact", "feedback", "abuse", "privacy", "starter"]).default("support"),
  name: nameSchema,
  email: emailSchema,
  subject: z.string().trim().min(1).max(160).default("Forms4Web inquiry"),
  message: z.string().trim().min(5).max(5000),
  website: z.string().trim().max(2000).optional(),
  botcheck: z.union([z.string(), z.boolean()]).optional(),
  considerForBoard: z.boolean().optional(),
});
const sampleInterval = 5 * 60_000;

export function createOperations(config, store, dispatch, protectMutation, reportProgress) {
  const { db, pack, unpack, transaction } = store;
  const router = Router();
  const keepsHouse = config.RUNTIME_ROLE === "cleanup" || (config.RUNTIME_ROLE ?? "all") === "all";
  const maintenance = keepsHouse
    ? createMaintenance(store, dispatch, { keepAlive: config.RUNTIME_ROLE === "cleanup", reportProgress })
    : null;
  let last;
  let timer;
  let pending;
  let stopped = false;

  router.post("/support", protectMutation, async (req, res) => {
    const input = parse(supportSchema, req.body);
    await consume(db, "support-ip:" + req.ip, 8, day);
    if (input.botcheck) return res.status(202).json({ ok: true });
    if (input.type === "abuse" && !input.website) throw new HttpError(400, "Enter the form or site URL.");
    const website = input.website ? webUrl(input.website).href : "";
    await consume(db, "support-email:" + input.email, 4, day);
    const requestId = id();
    const type = input.type === "help" ? "support" : input.type;
    const considerForBoard = type === "feedback" && input.considerForBoard === true;
    const content = { email: input.email, name: input.name, subject: input.subject, message: input.message, website };
    await transaction(async () => {
      await db.prepare("INSERT INTO support_requests (id, kind, details, created_at) VALUES (?, ?, ?, ?)")
        .run(requestId, type, pack(content), nowIso());
      if (considerForBoard) await db.prepare("INSERT INTO feedback_board_candidates (request_id) VALUES (?)").run(requestId);
      if (config.SUPPORT_EMAIL) {
        await dispatch.enqueue("support-email", {
          to: config.SUPPORT_EMAIL, replyTo: content.email, subject: "Forms4Web " + type + " " + requestId,
          text: [content.subject, "From: " + content.name + " <" + content.email + ">", website,
            ...(considerForBoard ? ["The sender agreed to public consideration of an edited summary."] : []), "", content.message].join("\n"),
        }, { supportId: requestId });
      }
    });
    dispatch.kick();
    res.status(202).json({ ok: true, requestId });
  });

  async function history() {
    const rows = await db.prepare(`
      SELECT substr(checked_at, 1, 10) AS date, count(*) AS "observedChecks",
        sum(CASE WHEN status <> 'operational' THEN 1 ELSE 0 END) AS "degradedChecks"
      FROM health_samples GROUP BY date ORDER BY date DESC LIMIT 90
    `).all();
    return rows.reverse().map(row => ({ ...row, status: row.degradedChecks ? "degraded" : "operational" }));
  }

  async function latestHealth() {
    const prior = await db.prepare("SELECT * FROM health_samples ORDER BY checked_at DESC LIMIT 1").get();
    if (!prior || last?.checkedAt >= prior.checked_at) return last;
    return {
      status: prior.status, checkedAt: prior.checked_at,
      services: JSON.parse(prior.services).filter(service => service.id !== "api"),
    };
  }

  router.get("/status", async (_req, res) => {
    const unknown = { status: "unknown", checkedAt: null, services: [] };
    try {
      const [health, observations] = await Promise.all([latestHealth(), history()]);
      res.json({ ...(health ?? unknown), history: observations });
    } catch {
      res.json({ ...(last ?? unknown), status: "degraded", history: [] });
    }
  });

  async function observe() {
    let storage = "operational";
    let email = dispatch.enabled ? "degraded" : "not_configured";
    try {
      await db.prepare("SELECT 1").get();
      checkGlobalStorage(config, 0);
    } catch {
      storage = "degraded";
    }
    if (dispatch.enabled) {
      try {
        email = await dispatch.verify() ? "operational" : "degraded";
      } catch {
        email = "degraded";
      }
    }
    const services = [
      { id: "storage", name: "Submission storage", status: storage },
      { id: "email", name: "Mail server connection", status: email },
    ];
    const status = services.some(service => service.status === "degraded") ? "degraded" : "operational";
    if (stopped) return;
    last = { status, checkedAt: nowIso(), services };
    await db.prepare("INSERT INTO health_samples (checked_at, status, services) VALUES (?, ?, ?) ON CONFLICT DO NOTHING")
      .run(last.checkedAt, status, JSON.stringify(services));
  }

  function probe() {
    if (pending || stopped) return;
    pending = observe()
      .catch(() => console.error("Forms4Web could not save its health observation."))
      .finally(() => { pending = undefined; });
  }

  function launch() {
    if (!keepsHouse || stopped || timer) return;
    maintenance.launch();
    timer = setInterval(probe, sampleInterval);
    timer.unref();
    probe();
  }

  async function stop() {
    stopped = true;
    clearInterval(timer);
    await Promise.all([maintenance?.stop(), pending]);
  }

  async function readSupport() {
    const rows = await db.prepare("SELECT * FROM support_requests ORDER BY created_at DESC LIMIT 100").all();
    return rows.map(row => ({ id: row.id, type: row.kind, details: unpack(row.details), createdAt: row.created_at }));
  }

  return { router, launch, stop, readSupport };
}
