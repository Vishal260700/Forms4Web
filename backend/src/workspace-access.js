import { plans } from "./config.js";

export function formEditingAvailable(plan) {
  return plans[plan].teammateSeats > 0;
}

export async function canManageWorkspaceForms(db, actor) {
  if (actor.role === "owner") return true;
  return formEditingAvailable(actor.plan) && Boolean(await db.prepare(`
    SELECT 1 FROM form_editor_grants WHERE workspace = ? AND user_id = ?
  `).get(actor.workspace, actor.id));
}
