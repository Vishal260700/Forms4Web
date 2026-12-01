import { HttpError } from "./primitives.js";

const intervalMs = 50;
const burst = 50;

export function createSubmissionApiThrottle(db, clock = Date.now) {
  // Each admission advances the shared schedule. An idle bucket can admit a full burst.
  const reserve = db.prepare(`
    INSERT INTO submission_api_throttle (id, next_admission_ms) VALUES (1, ?)
    ON CONFLICT (id) DO UPDATE SET next_admission_ms = CASE
      WHEN submission_api_throttle.next_admission_ms > ? THEN submission_api_throttle.next_admission_ms + ?
      ELSE excluded.next_admission_ms END
    WHERE submission_api_throttle.next_admission_ms <= ?
    RETURNING id
  `);

  return async () => {
    const now = clock();
    const slot = await reserve.get(now + intervalMs, now, intervalMs, now + (burst - 1) * intervalMs);
    if (!slot) {
      const error = new HttpError(429, "The Submissions API is receiving too many requests. Try again shortly.");
      error.retryAfter = 1;
      throw error;
    }
  };
}
