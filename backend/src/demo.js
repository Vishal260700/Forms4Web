import express from "express";
import { z } from "zod";
import { consume, digest, HttpError, id, parse, randomToken } from "./primitives.js";

const receiptLife = 15 * 60_000;
const rateWindow = 60_000;
const inputSchema = z.strictObject({
  name: z.string().trim().min(1, "Enter a name.").max(80, "Use 80 characters or fewer for the name."),
  message: z.string().trim().min(1, "Enter a message.").max(500, "Use 500 characters or fewer for the message."),
});

export function createDemo(config, { db, pack, unpack }) {
  const router = express.Router();
  const secure = new URL(config.publicOrigin).protocol === "https:";
  const cookieName = secure ? "__Host-forms4web_demo" : "forms4web_demo";
  const cookieOptions = { httpOnly: true, sameSite: "strict", secure, path: "/", maxAge: receiptLife };
  const read = db.prepare("SELECT payload FROM demo_submissions WHERE session_digest = ? AND expires_at > ?");
  const save = db.prepare(`
    INSERT INTO demo_submissions (session_digest, payload, expires_at) VALUES (?, ?, ?)
    ON CONFLICT (session_digest) DO UPDATE SET payload = excluded.payload, expires_at = excluded.expires_at
    RETURNING payload
  `);

  function tokenFrom(req) {
    const cookie = req.get("Cookie")?.split(";").map(value => value.trim())
      .find(value => value.startsWith(cookieName + "="))?.slice(cookieName.length + 1);
    return /^[A-Za-z0-9_-]{43}$/.test(cookie ?? "") ? cookie : null;
  }

  function requireSameOrigin(req, res, next) {
    const origin = req.get("Origin");
    const fetchSite = req.get("Sec-Fetch-Site");
    res.set("Cross-Origin-Resource-Policy", "same-origin");
    if (((req.method === "POST" || origin) && origin !== config.publicOrigin) ||
        fetchSite === "cross-site" || fetchSite === "same-site") {
      throw new HttpError(403, "Open the Forms4Web homepage to use the demo.");
    }
    next();
  }

  async function limitSubmission(req, _res, next) {
    if (!req.is("application/json")) throw new HttpError(415, "Send the demo submission as JSON.");
    await consume(db, "homepage-demo:ip:" + req.ip, 12, rateWindow);
    await consume(db, "homepage-demo:global", 240, rateWindow);
    next();
  }

  router.route("/api/demo")
    .all(requireSameOrigin)
    .get(async (req, res) => {
      const token = tokenFrom(req);
      const row = token ? await read.get(digest(token), Date.now()) : null;
      res.json({ submission: row ? unpack(row.payload) : null });
    })
    .post(limitSubmission, express.json({ limit: "4kb" }), async (req, res) => {
      const fields = parse(inputSchema, req.body);
      const now = Date.now();
      const token = tokenFrom(req) ?? randomToken();
      const submission = { id: id(), ...fields, receivedAt: new Date(now).toISOString() };
      const { payload } = await save.get(digest(token), pack(submission), now + receiptLife);
      res.cookie(cookieName, token, cookieOptions).status(201).json({ submission: unpack(payload) });
    });

  return router;
}
