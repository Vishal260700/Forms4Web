import { Router } from "express";
import { z } from "zod";
import { HttpError, cleanInline, consume, id, nowIso, parse } from "./primitives.js";

const statuses = ["open", "planned", "in_progress", "shipped"];
const statusSchema = z.enum(statuses);
const ideaIdSchema = z.string().uuid();
const publicText = (minimum, maximum) => z.string()
  .transform(value => cleanInline(value).replace(/\s+/gu, " "))
  .pipe(z.string().min(minimum).max(maximum));
const publishSchema = z.object({
  title: publicText(5, 120),
  summary: publicText(12, 1000),
  status: statusSchema.default("open"),
}).strict();
const listSchema = z.object({
  status: z.enum(["all", ...statuses]).default("all"),
  offset: z.coerce.number().int().min(0).default(0),
});
const voteSchema = z.object({ voted: z.boolean() }).strict();
const pageSize = 30;

export function createFeedbackBoard(store, auth) {
  const { db, transaction } = store;
  const router = Router();

  router.get("/feedback/ideas", async (req, res) => {
    const { offset, status } = parse(listSchema, req.query);
    const actor = await auth.readSession(req);
    const rows = await db.prepare(`
      SELECT idea.id, idea.title, idea.summary, idea.status, idea.published_at AS "publishedAt",
        (SELECT count(*) FROM feedback_idea_votes WHERE idea_id = idea.id) AS votes,
        EXISTS(SELECT 1 FROM feedback_idea_votes WHERE idea_id = idea.id AND user_id = ?) AS voted
      FROM feedback_ideas AS idea
      WHERE idea.hidden_at IS NULL AND (? = 'all' OR idea.status = ?)
      ORDER BY idea.published_at DESC, idea.id DESC LIMIT ? OFFSET ?
    `).all(actor?.id ?? null, status, status, pageSize + 1, offset);
    res.json({
      canVote: Boolean(actor),
      ideas: rows.slice(0, pageSize).map(idea => ({ ...idea, voted: Boolean(idea.voted) })),
      nextOffset: rows.length > pageSize ? offset + pageSize : null,
    });
  });

  router.put("/feedback/ideas/:id/vote", auth.protectMutation, auth.requireSession, async (req, res) => {
    const ideaId = parse(ideaIdSchema, req.params.id);
    const { voted } = parse(voteSchema, req.body);
    const user = req.actor.id;
    await consume(db, "feedback-vote:" + user, 60, 60_000);
    const result = await transaction(async () => {
      if (!await db.prepare("SELECT 1 FROM feedback_ideas WHERE id = ? AND hidden_at IS NULL").get(ideaId)) {
        throw new HttpError(404, "This idea could not be found.");
      }
      if (voted) {
        await db.prepare("INSERT INTO feedback_idea_votes (idea_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING").run(ideaId, user);
      } else {
        await db.prepare("DELETE FROM feedback_idea_votes WHERE idea_id = ? AND user_id = ?").run(ideaId, user);
      }
      const { votes } = await db.prepare("SELECT count(*) AS votes FROM feedback_idea_votes WHERE idea_id = ?").get(ideaId);
      return { voted, votes };
    });
    res.json(result);
  });

  return router;
}

export function feedbackModeration(store) {
  const { db, transaction } = store;

  return {
    pending() {
      return db.prepare(`
        SELECT request.id, request.created_at AS "receivedAt"
        FROM feedback_board_candidates AS candidate
        JOIN support_requests AS request ON request.id = candidate.request_id
        WHERE NOT EXISTS (SELECT 1 FROM feedback_ideas WHERE source_request = request.id)
        ORDER BY request.created_at DESC, request.id DESC
      `).all();
    },
    ideas() {
      return db.prepare(`
        SELECT id, title, status, published_at AS "publishedAt", hidden_at AS "hiddenAt"
        FROM feedback_ideas ORDER BY published_at DESC, id DESC
      `).all();
    },
    async publish(uncheckedRequestId, copy) {
      const requestId = parse(ideaIdSchema, uncheckedRequestId);
      const { title, summary, status } = parse(publishSchema, copy);
      const publishedAt = nowIso();
      return transaction(async () => {
        const candidate = await db.prepare(`
          SELECT 1 FROM feedback_board_candidates AS candidate JOIN support_requests AS request ON request.id = candidate.request_id
          WHERE request.id = ? AND request.kind = 'feedback'
        `).get(requestId);
        if (!candidate) throw new HttpError(404, "The feedback request did not opt in to public consideration or is unavailable.");
        const ideaId = id();
        const inserted = await db.prepare(`
          INSERT INTO feedback_ideas (id, source_request, title, summary, status, published_at)
          VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (source_request) DO NOTHING
        `).run(ideaId, requestId, title, summary, status, publishedAt);
        if (!inserted.changes) {
          const existing = await db.prepare("SELECT id FROM feedback_ideas WHERE source_request = ?").get(requestId);
          throw new HttpError(409, "This request has already been published as " + existing.id + ".");
        }
        return { id: ideaId, title, status, publishedAt };
      });
    },
    async setStatus(uncheckedId, uncheckedStatus) {
      const ideaId = parse(ideaIdSchema, uncheckedId);
      const status = parse(statusSchema, uncheckedStatus);
      const changed = await db.prepare("UPDATE feedback_ideas SET status = ? WHERE id = ? RETURNING id, status").get(status, ideaId);
      if (!changed) throw new HttpError(404, "This idea could not be found.");
      return changed;
    },
    async setVisible(uncheckedId, visible) {
      const ideaId = parse(ideaIdSchema, uncheckedId);
      const changed = await db.prepare('UPDATE feedback_ideas SET hidden_at = ? WHERE id = ? RETURNING id, hidden_at AS "hiddenAt"')
        .get(visible ? null : nowIso(), ideaId);
      if (!changed) throw new HttpError(404, "This idea could not be found.");
      return changed;
    },
  };
}
