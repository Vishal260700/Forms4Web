import { month } from "./primitives.js";

const unlimited = Number.MAX_SAFE_INTEGER;

export function smtpLimits(config) {
  return {
    notification: config.SMTP_MONTHLY_NOTIFICATION_RECIPIENTS,
    transactional: config.SMTP_MONTHLY_TRANSACTIONAL_RECIPIENTS,
    attachmentBytes: config.SMTP_MONTHLY_ATTACHMENT_BYTES,
  };
}

export function createSmtpUsage(config, db) {
  const limits = smtpLimits(config);
  if (Object.values(limits).every(limit => limit === undefined)) return async () => true;

  const reserve = db.prepare(`
    INSERT INTO smtp_monthly_usage (period, category, recipients, attachment_bytes) VALUES (?, ?, ?, ?)
    ON CONFLICT (period, category) DO UPDATE SET
      recipients = smtp_monthly_usage.recipients + excluded.recipients,
      attachment_bytes = smtp_monthly_usage.attachment_bytes + excluded.attachment_bytes
    WHERE smtp_monthly_usage.recipients <= ? AND smtp_monthly_usage.attachment_bytes <= ?
    RETURNING recipients
  `);
  return async (category, { to, cc, bcc }, attachmentBytes = 0) => {
    const recipients = [to, cc, bcc].flat().filter(Boolean).length;
    const bytes = attachmentBytes * recipients;
    const remainingRecipients = (limits[category] ?? unlimited) - recipients;
    const remainingBytes = (limits.attachmentBytes ?? unlimited) - bytes;
    if (remainingRecipients < 0 || remainingBytes < 0) return false;
    // Reserve each attempt before contacting SMTP. A timeout can happen after the provider accepted it.
    return Boolean(await reserve.get(month(), category, recipients, bytes,
      remainingRecipients, remainingBytes));
  };
}
