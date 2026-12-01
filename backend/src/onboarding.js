import { z } from "zod";
import { HttpError, nameSchema, nowIso, parse } from "./primitives.js";

const steps = ["welcome", "workspace", "role", "goal", "source", "volume", "team", "plan", "ready"];
const revisionNumber = z.number().int().nonnegative();
const personalInput = z.strictObject({
  revision: revisionNumber,
  step: z.enum(steps),
  name: nameSchema.optional(),
  role: z.enum(["engineering", "design", "marketing", "operations", "other"]).optional(),
  goal: z.enum(["contact", "feedback", "leads", "registration", "other"]).optional(),
  source: z.enum(["search", "colleague", "social", "community", "other"]).optional(),
  volume: z.enum(["under-250", "250-5000", "over-5000", "unsure"]).optional(),
  team: z.enum(["solo", "small", "large", "unsure"]).optional(),
  plan: z.enum(["free", "starter", "pro", "business"]).optional(),
  complete: z.literal(true).optional(),
});
const joinedInput = z.strictObject({ revision: revisionNumber, joinedWorkspace: z.uuid() });
const input = z.union([personalInput, joinedInput]);

export function createOnboarding(store, syncWorkspace) {
  const { db, transaction } = store;
  const read = db.prepare("SELECT * FROM user_onboarding WHERE user_id = ?");
  const save = db.prepare(`
    UPDATE user_onboarding SET step = ?, draft = ?, revision = revision + 1, completed_at = ?
    WHERE user_id = ? AND revision = ?
  `);
  const activeJoinedWorkspace = db.prepare(`
    SELECT 1 FROM sessions JOIN memberships ON memberships.user_id = sessions.user_id
      AND memberships.workspace = sessions.workspace
    WHERE sessions.digest = ? AND sessions.user_id = ? AND sessions.workspace = ? AND sessions.expires_at > ?
      AND memberships.role = 'member' AND memberships.active = 1
  `);

  function serialize(row) {
    if (!row || row.completed_at) return null;
    return { step: row.step, revision: row.revision, ...JSON.parse(row.draft) };
  }

  async function saveStep(row, step, draft, completedAt) {
    const saved = await save.run(step, draft, completedAt, row.user_id, row.revision);
    if (!saved.changes) throw new HttpError(409, "Setup changed in another tab. Refresh to continue.");
  }

  return {
    async state(userId) {
      return serialize(await read.get(userId));
    },
    start(userId, workspaceId) {
      return db.prepare("INSERT INTO user_onboarding (user_id, personal_workspace) VALUES (?, ?)").run(userId, workspaceId);
    },
    update(actor, payload) {
      const { revision, ...update } = parse(input, payload);
      const { id: userId } = actor;
      return transaction(async () => {
        const row = await read.get(userId);
        if (!row || row.completed_at) return;
        if (row.revision !== revision) throw new HttpError(409, "Setup changed in another tab. Refresh to continue.");
        if ("joinedWorkspace" in update) {
          if (!await activeJoinedWorkspace.get(actor.digest, userId, update.joinedWorkspace, Date.now())) {
            throw new HttpError(409, "Open the invited workspace to finish setup.");
          }
          return saveStep(row, "ready", row.draft, nowIso());
        }
        const { step, complete, ...answers } = update;
        const from = steps.indexOf(row.step);
        const to = steps.indexOf(step);
        if (complete ? step !== "ready" || row.step !== "ready" : Math.abs(from - to) > 1) {
          throw new HttpError(400, "Continue through setup one step at a time.");
        }
        const draft = { ...JSON.parse(row.draft), ...answers };
        if (to > 1 && !draft.name) throw new HttpError(400, "Enter a name for your personal workspace.");
        if (complete) {
          const changed = await db.prepare(`
            UPDATE workspaces SET name = ?
            WHERE id = ? AND name = 'Personal workspace'
              AND EXISTS (SELECT 1 FROM memberships WHERE workspace = workspaces.id AND user_id = ? AND role = 'owner')
          `).run(draft.name, row.personal_workspace, userId);
          if (changed.changes) await syncWorkspace(row.personal_workspace);
        }
        await saveStep(row, step, JSON.stringify(draft), complete ? nowIso() : null);
      });
    },
  };
}
