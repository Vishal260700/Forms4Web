import { createHmac, randomInt } from "node:crypto";
import { addAbortListener } from "node:events";
import { lookup } from "node:dns/promises";
import https from "node:https";
import ipaddr from "ipaddr.js";
import nodemailer from "nodemailer";
import { hasWhiteLabel } from "./billing-entitlements.js";
import { day, plans } from "./config.js";
import { allowsCustomNotification, attachmentInboxNotice, renderAutoresponse, renderNotification } from "./notification-layouts.js";
import { autoresponseContent, effectiveAddresses, savedAddresses } from "./notifications.js";
import { NotionRateLimitError } from "./notion.js";
import { htmlEscape, HttpError, id, month } from "./primitives.js";
import { createSmtpUsage } from "./smtp-usage.js";

const fiveMinutes = 5 * 60_000;
export const maxDeliveryAttempts = 7;
const heartbeatInterval = 15_000;
const defaultLanes = ["email", "sheets", "webhook"];
const jobLane = "CASE kind WHEN 'google-sheets' THEN 'sheets' WHEN 'webhook' THEN 'webhook' ELSE 'email' END";
const recipientRoutes = ["to", "cc", "bcc"];

export class WebhookResponseError extends Error {
  constructor(httpStatus) {
    super("Webhook returned a non-success status.");
    this.httpStatus = httpStatus;
  }
}

function webhookHttpResult(httpStatus) {
  return Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599 ? { httpStatus } : undefined;
}

function estimatedAttachmentBytes(files) {
  return files.reduce((total, { size }) => {
    // Base64 is folded after every 76 characters. Reserve room for each part's headers.
    const base64Bytes = 4 * Math.ceil(size / 3);
    return total + base64Bytes + 2 * Math.ceil(base64Bytes / 76) + 4096;
  }, 0);
}

function estimatedMessageBytes({ text, html }, attachmentBytes) {
  // Reserve space for headers and bound quoted-printable expansion of each body.
  return attachmentBytes + 16_384 + 4 * (Buffer.byteLength(text ?? "") + Buffer.byteLength(html ?? ""));
}

async function sendWebhook(job, isActive) {
  const url = new URL(job.url);
  if (url.protocol !== "https:" || url.port || url.username || url.password) {
    throw new Error("Invalid webhook destination.");
  }
  const deadline = AbortSignal.timeout(12_000);
  const addresses = await new Promise((resolve, reject) => {
    const abort = addAbortListener(deadline, () => reject(deadline.reason));
    lookup(url.hostname, { all: true }).then(resolve, reject).finally(() => abort[Symbol.dispose]());
  });
  if (!addresses.length || addresses.some(address => ipaddr.process(address.address).range() !== "unicast")) {
    throw new Error("Webhook destinations must resolve to public addresses.");
  }
  const address = addresses[0];
  const body = JSON.stringify(job.body);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac("sha256", job.signingSecret).update(timestamp + "." + body).digest("hex");
  if (!await isActive()) return "canceled";
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: "POST",
      agent: false,
      autoSelectFamily: false,
      timeout: 8000,
      signal: deadline,
      headers: {
        ...Object.fromEntries(job.headers ?? []),
        "Content-Type": "application/json",
        "Content-Length": Buffer.byteLength(body),
        "User-Agent": "Forms4Web",
        "X-Forms4Web-Event-ID": job.eventId,
        "X-Forms4Web-Signature": "t=" + timestamp + ",v1=" + signature,
      },
      lookup: (_name, _options, callback) => callback(null, address.address, address.family),
    }, response => {
      response.destroy();
      if (response.statusCode >= 200 && response.statusCode < 300) resolve(response.statusCode);
      else reject(new WebhookResponseError(response.statusCode));
    });
    request.on("timeout", () => request.destroy(new DOMException("Webhook timed out.", "TimeoutError")));
    request.on("error", error => reject(deadline.aborted ? deadline.reason : error));
    request.end(body);
  });
}

export function createDispatch(config, store, googleSheets, formIntegrations, webhookSend = sendWebhook, reportProgress, cognito) {
  const { db, pack, unpack, transaction } = store;
  const role = config.RUNTIME_ROLE ?? "all";
  const delivers = role === "all" || role === "delivery";
  const lanes = config.deliveryLanes ?? defaultLanes;
  const sequence = db.dialect === "postgres" ? "sequence" : "rowid";
  const lockCandidate = db.dialect === "postgres" ? " FOR UPDATE SKIP LOCKED" : "";
  const transport = config.SMTP_HOST ? nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_PORT === 465,
    requireTLS: config.production && config.SMTP_PORT !== 465,
    auth: config.SMTP_USER ? { user: config.SMTP_USER, pass: config.SMTP_PASSWORD } : undefined,
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 12000,
    disableFileAccess: true,
    disableUrlAccess: true,
  }) : null;
  const reserveSmtp = createSmtpUsage(config, db);
  let timer;
  const draining = new Map();
  const lastHeartbeat = new Map();
  let stopped = false;

  const activeJobPredicate = `
    FROM dispatch_jobs AS jobs LEFT JOIN submissions ON submissions.id = jobs.submission_id
    WHERE jobs.id = ? AND jobs.lease_token = ? AND jobs.attempts = ? AND jobs.finished_at IS NULL
      AND jobs.available_at > ? AND jobs.expires_at > ?
      AND (jobs.submission_id IS NULL OR (submissions.id IS NOT NULL AND submissions.spam_at IS NULL
        AND (submissions.expires_at IS NULL OR submissions.expires_at > ?)))
  `;
  const activePayload = db.prepare("SELECT jobs.payload " + activeJobPredicate);
  const active = db.prepare("SELECT 1 " + activeJobPredicate);

  function sendEmail({ senderName, ...details }) {
    if (!transport) return Promise.resolve();
    const from = senderName ? { name: senderName, address: config.SMTP_FROM } : config.SMTP_FROM;
    return transport.sendMail({ ...details, from });
  }

  async function sendVerification(details) {
    if (transport && !await reserveSmtp("transactional", details)) {
      throw new HttpError(503, "Email delivery is temporarily unavailable. Try again shortly.");
    }
    return sendEmail(details);
  }

  async function enqueue(kind, payload, { submissionId = null, supportId = null, expiresIn = 3 * day } = {}) {
    const jobId = id();
    const now = Date.now();
    await db.prepare(`
      INSERT INTO dispatch_jobs (id, kind, payload, submission_id, support_id, available_at, expires_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(jobId, kind, pack(payload), submissionId, supportId, now, now + expiresIn);
    return jobId;
  }

  function claim(lane) {
    const now = Date.now();
    return db.prepare(`
      UPDATE dispatch_jobs SET available_at = ?, attempts = attempts + 1, lease_token = ?
      WHERE id = (SELECT id FROM dispatch_jobs WHERE finished_at IS NULL
        AND available_at <= ? AND expires_at > ? AND attempts < ? AND (${jobLane}) = ?
        ORDER BY available_at, ${sequence} LIMIT 1${lockCandidate})
      RETURNING id, kind, attempts, submission_id, lease_token
    `).get(now + fiveMinutes, id(), now, now, maxDeliveryAttempts, lane);
  }

  function terminalPayload(job, diagnostics) {
    if (job.kind === "webhook" || job.kind === "google-sheets") {
      try {
        const { label, test } = unpack(job.payload);
        if (test) return pack({ test: { formId: test.formId, destinationId: test.destinationId, ...diagnostics } });
        if (typeof label === "string") return pack({ label });
      } catch {
        // A malformed payload should still be retired.
      }
    }
    return "{}";
  }

  async function cancelSubmission(submissionId) {
    const now = Date.now();
    const jobs = await db.prepare(`
      UPDATE dispatch_jobs SET finished_at = ?, status = 'canceled'
      WHERE submission_id = ? AND finished_at IS NULL RETURNING id, kind, payload
    `).all(now, submissionId);
    const scrub = db.prepare("UPDATE dispatch_jobs SET payload = ? WHERE id = ?");
    for (const job of jobs) await scrub.run(terminalPayload(job), job.id);
    return jobs.map(({ kind }) => ({ kind }));
  }

  async function finish(job, status, diagnostics) {
    await transaction(async () => {
      const now = Date.now();
      // A provider can acknowledge a transfer that started before moderation canceled it.
      const acknowledged = status === "delivered" || status === "partial";
      const saved = await db.prepare(`
        UPDATE dispatch_jobs SET finished_at = ?, status = ?, lease_token = NULL
        WHERE id = ? AND lease_token = ? AND attempts = ? AND available_at > ?
          AND (finished_at IS NULL OR (? = 1 AND status = 'canceled'))
        RETURNING kind, payload
      `).get(now, status, job.id, job.lease_token, job.attempts, now, Number(acknowledged));
      if (!saved) return;
      await db.prepare("UPDATE dispatch_jobs SET payload = ? WHERE id = ?").run(terminalPayload(saved, diagnostics), job.id);
      if (job.kind === "submission-email") {
        await db.prepare("UPDATE submissions SET delivery_status = ? WHERE id = ?").run(status, job.submission_id);
      }
    });
  }

  function activeJob(statement, job) {
    const now = Date.now();
    return statement.get(job.id, job.lease_token, job.attempts, now, now, new Date(now).toISOString());
  }

  async function processJob(job) {
    const current = await activeJob(activePayload, job);
    if (!current) {
      await finish(job, "canceled");
      return;
    }
    const isActive = async () => Boolean(await activeJob(active, job));
    const { notification, submissionCopies, ...payload } = unpack(current.payload);
    if (job.kind === "cognito-user" || job.kind === "cognito-workspace") {
      if (!cognito) throw new Error("The Cognito directory is unavailable.");
      await (job.kind === "cognito-user" ? cognito.user(payload.id) : cognito.workspace(payload.id));
      await finish(job, "delivered");
      return;
    }
    if (job.kind === "invitation-email" && payload.invitationId) {
      const invitation = () => db.prepare(`
        SELECT invitations.email, invitations.workspace, workspaces.name, invitations.expires_at,
          links.token, form_editor_invitations.invitation_id IS NOT NULL AS can_edit
        FROM workspace_invitation_links AS links
        JOIN invitations ON invitations.id = links.invitation_id
        JOIN workspaces ON workspaces.id = invitations.workspace
        LEFT JOIN form_editor_invitations ON form_editor_invitations.invitation_id = invitations.id
        WHERE invitations.id = ? AND links.job_id = ? AND invitations.expires_at > ?
      `).get(payload.invitationId, job.id, Date.now());
      const pending = await invitation();
      if (pending) await cognito?.workspace(pending.workspace);
      const currentInvitation = pending && await invitation();
      if (!currentInvitation || !await isActive()) {
        await finish(job, "canceled");
        return;
      }
      const { email, name, token, can_edit: canEdit, expires_at: expires } = currentInvitation;
      const url = config.origin + "/app/invite/" + token;
      const ends = new Date(expires).toISOString().slice(0, 10);
      const access = canEdit ? "form editing" : "view-only";
      const details = {
        to: email, replyTo: config.INVITATION_REPLY_TO, senderName: "Forms4Web",
        messageId: "<" + job.id + "@" + new URL(config.origin).hostname + ">",
        subject: "You’re invited to a Forms4Web workspace",
        text: `You’re invited to join ${name} with ${access} access.\n\n${url}\n\nSign in with this email address to accept. This link expires on ${ends} (UTC).`,
        html: `<h1>Join your workspace</h1><p>You’re invited to <strong>${htmlEscape(name)}</strong> with ${access} access.</p>
          <p><a href="${htmlEscape(url)}">Review invitation</a></p>
          <p>Sign in with this email address to accept. This link expires on ${ends} (UTC).</p>`,
      };
      const sent = await sendVerification(details);
      await finish(job, sent?.rejected?.length ? "failed" : transport ? "delivered" : "captured");
      return;
    }
    if (job.kind === "account-usage") {
      const { userId, workspaceIds, preference, quota, period } = payload;
      const recipient = await db.prepare(`
        SELECT users.email, COALESCE(user_preferences.monthly_email, 0) AS monthly_email
        FROM users LEFT JOIN user_preferences ON user_preferences.user_id = users.id WHERE users.id = ?
      `).get(userId);
      const owned = await db.prepare("SELECT workspace FROM memberships WHERE user_id = ? AND role = 'owner'").all(userId);
      const ownedWorkspaces = new Set(owned.map(row => row.workspace));
      const stillOwns = workspaceIds.every(workspace => ownedWorkspaces.has(workspace));
      const usage = quota && await db.prepare(`
        SELECT usage.count, workspaces.plan FROM usage JOIN workspaces ON workspaces.id = usage.workspace
        WHERE usage.workspace = ? AND usage.period = ?
      `).get(workspaceIds[0], period);
      const reached = !quota || (period === month() && usage && usage.count >= Math.ceil(plans[usage.plan].submissions * quota));
      if (!recipient || !stillOwns || !reached || (preference === "monthlyEmail" && !recipient.monthly_email)) {
        await finish(job, "canceled");
        return;
      }
      for (const key of ["userId", "workspaceIds", "preference", "quota", "period"]) delete payload[key];
      payload.to = recipient.email;
    }
    if (job.kind === "google-sheets") {
      await finish(job, await googleSheets.deliver(payload, job.submission_id, isActive));
      return;
    }
    if (job.kind === "autoresponse") {
      const form = await db.prepare(`
        SELECT forms.settings, forms.name, forms.workspace, forms.recipient_email, workspaces.plan, submissions.fields
        FROM submissions
        JOIN forms ON forms.id = submissions.form_id JOIN workspaces ON workspaces.id = forms.workspace
        WHERE submissions.id = ?
      `).get(job.submission_id);
      const settings = form && unpack(form.settings);
      if (!settings?.autoresponseMessage || !plans[form.plan].autoresponders) {
        await finish(job, "canceled");
        return;
      }
      const { subject, senderName, ...content } = autoresponseContent(settings, unpack(form.fields), form.name);
      const recipients = await effectiveAddresses(db, form.workspace, form.plan, savedAddresses(form.recipient_email, settings), true);
      Object.assign(payload, { subject, senderName, ...renderAutoresponse(content), replyTo: recipients.to[0] });
    }
    if (job.kind === "webhook") {
      const test = job.submission_id === null ? payload.test : null;
      const currentDelivery = () => test
        ? formIntegrations.testDelivery(test, job.id)
        : formIntegrations.delivery(payload, job.submission_id);
      const webhook = await currentDelivery();
      if (!webhook) {
        await finish(job, "skipped");
        return;
      }
      if (webhook.provider) {
        const canSendConnection = async () => {
          const current = await currentDelivery();
          return current?.provider === webhook.provider && await isActive();
        };
        const { status, httpStatus, timedOut } = await formIntegrations.sendConnection[webhook.provider](
          webhook.connection, canSendConnection, Boolean(test),
        );
        await finish(job, status, test ? (timedOut ? { timedOut } : webhookHttpResult(httpStatus)) : undefined);
        return;
      }
      const canSend = async () => {
        const current = await currentDelivery();
        return current?.url === webhook.url && current.signingSecret === webhook.signingSecret && await isActive();
      };
      let result;
      try {
        result = await webhookSend(webhook, canSend);
      } catch (error) {
        if (!test) throw error;
        const diagnostics = error instanceof WebhookResponseError ? webhookHttpResult(error.httpStatus)
          : error?.name === "TimeoutError" ? { timedOut: true } : undefined;
        await finish(job, "failed", diagnostics);
        return;
      }
      await finish(job, result === "canceled" ? "canceled" : "delivered", test ? webhookHttpResult(result) : undefined);
      return;
    }
    let attachments = [];
    let reserved = false;
    if (job.kind === "submission-email") {
      const workspace = await db.prepare(`
        SELECT forms.id AS form_id, forms.workspace, forms.recipient_email, forms.settings, workspaces.plan, submissions.attribution FROM submissions
        JOIN forms ON forms.id = submissions.form_id JOIN workspaces ON workspaces.id = forms.workspace
        WHERE submissions.id = ?
      `).get(job.submission_id);
      if (!workspace) {
        await finish(job, "canceled");
        return;
      }
      const settings = unpack(workspace.settings);
      const configured = savedAddresses(workspace.recipient_email, settings);
      const copies = submissionCopies?.source === "public" && !settings.allowSubmittedCc ? undefined : submissionCopies;
      const currentRoutes = await effectiveAddresses(db, workspace.workspace, workspace.plan, configured, true, { copies });
      const addresses = Object.fromEntries(recipientRoutes.map(route => {
        const intended = Array.isArray(payload[route]) ? payload[route] : [payload[route]];
        return [route, currentRoutes[route].filter(email => intended.includes(email))];
      }));
      if (!addresses.to.length) {
        await finish(job, "canceled");
        return;
      }
      Object.assign(payload, addresses);
      const metadata = notification && workspace.attribution ? unpack(workspace.attribution) : undefined;
      const whiteLabel = notification ? await hasWhiteLabel(config, db, workspace.workspace, workspace.plan) : false;
      const storedFiles = transport || notification?.linkStoredFiles ? await db.prepare(
        "SELECT id, file_name, size FROM attachments WHERE submission_id = ? ORDER BY id",
      ).all(job.submission_id) : [];
      const attachmentLinks = notification?.linkStoredFiles ? storedFiles.map(file => ({
        name: file.file_name,
        url: new URL(`/app/files/${encodeURIComponent(file.id)}?` + new URLSearchParams({
          workspace: workspace.workspace,
        }), config.origin).href,
      })) : [];
      const render = (attachmentsInInbox = false) => renderNotification(
        { ...notification, metadata, attachmentsInInbox, attachmentLinks }, whiteLabel, allowsCustomNotification(workspace.plan),
      );
      if (notification) Object.assign(payload, render());
      const attachmentBytes = estimatedAttachmentBytes(storedFiles);
      if (transport && storedFiles.length && estimatedMessageBytes(payload, attachmentBytes) <= config.SMTP_MESSAGE_MAX_BYTES) {
        if (!await isActive()) {
          await finish(job, "canceled");
          return;
        }
        reserved = await reserveSmtp("notification", payload, attachmentBytes);
      }
      if (reserved) {
        const files = await db.prepare(
          "SELECT file_name, content_type, content FROM attachments WHERE submission_id = ?",
        ).all(job.submission_id);
        attachments = files.map(file => ({
          filename: file.file_name,
          content: Buffer.from(unpack(file.content), "base64"),
          contentType: file.content_type,
        }));
      } else if (storedFiles.length && !attachmentLinks.length) {
        if (notification) {
          Object.assign(payload, render(true));
        } else {
          const inboxUrl = new URL("/app/forms/" + workspace.form_id + "/submissions?" + new URLSearchParams({
            submission: job.submission_id, workspace: workspace.workspace,
          }), config.origin).href;
          payload.text = `${payload.text ?? ""}\n\n${attachmentInboxNotice} Workspace access is required.\n${inboxUrl}`;
          if (payload.html) {
            const footer = `<p><a href="${htmlEscape(inboxUrl)}">${attachmentInboxNotice}</a> Workspace access is required.</p>`;
            payload.html = payload.html.replace(/<\/body\s*>|$/i, closing => footer + closing);
          }
        }
      }
    }
    const category = job.kind === "support-email" || job.kind === "invitation-email" ? "transactional" : "notification";
    if (transport && !reserved && !await reserveSmtp(category, payload)) {
      await finish(job, "failed");
      return;
    }
    if (!await isActive()) {
      await finish(job, "canceled");
      return;
    }
    const result = await sendEmail({
      ...payload,
      messageId: "<" + job.id + "@" + new URL(config.origin).hostname + ">",
      attachments,
    });
    const status = result?.rejected?.length ? "partial" : transport ? "delivered" : "captured";
    await finish(job, status);
  }

  async function markProgress(lane, succeeded) {
    const now = Date.now();
    if (succeeded && now - (lastHeartbeat.get(lane) ?? 0) < heartbeatInterval) return;
    lastHeartbeat.set(lane, succeeded ? now : 0);
    const role = "delivery:" + lane;
    try {
      await db.prepare(`
        INSERT INTO worker_progress (role, last_started_at, last_succeeded_at, last_failed_at)
        VALUES (?, ?, ?, ?) ON CONFLICT (role) DO UPDATE SET
          last_started_at = CASE WHEN excluded.last_started_at > worker_progress.last_started_at
            THEN excluded.last_started_at ELSE worker_progress.last_started_at END,
          last_succeeded_at = CASE WHEN worker_progress.last_succeeded_at IS NULL OR excluded.last_succeeded_at > worker_progress.last_succeeded_at
            THEN excluded.last_succeeded_at ELSE worker_progress.last_succeeded_at END,
          last_failed_at = CASE WHEN worker_progress.last_failed_at IS NULL OR excluded.last_failed_at > worker_progress.last_failed_at
            THEN excluded.last_failed_at ELSE worker_progress.last_failed_at END
      `).run(role, now, succeeded ? now : null, succeeded ? null : now);
    } catch {
      // Heartbeat storage must not interrupt delivery.
    }
    await reportProgress?.(role, succeeded);
  }

  async function deliverWithLease(job) {
    let renewing;
    const extend = db.prepare(`
      UPDATE dispatch_jobs SET available_at = ?
      WHERE id = ? AND lease_token = ? AND attempts = ? AND finished_at IS NULL AND available_at > ? AND expires_at > ?
    `);
    const timer = setInterval(() => {
      if (renewing) return;
      const now = Date.now();
      renewing = extend.run(now + fiveMinutes, job.id, job.lease_token, job.attempts, now, now)
        .catch(() => console.error("Forms4Web could not renew a delivery lease."))
        .finally(() => { renewing = undefined; });
    }, fiveMinutes / 3);
    timer.unref();
    try {
      await processJob(job);
    } finally {
      clearInterval(timer);
      await renewing;
    }
  }

  async function drain(lane) {
    while (!stopped) {
      let job;
      try {
        job = await claim(lane);
      } catch (error) {
        await markProgress(lane, false);
        throw error;
      }
      await markProgress(lane, true);
      if (!job) return;
      try {
        await deliverWithLease(job);
      } catch (error) {
        const integrationTest = (job.kind === "webhook" || job.kind === "google-sheets") && job.submission_id === null;
        if (integrationTest || job.attempts >= maxDeliveryAttempts) {
          await finish(job, "failed");
        } else {
          const now = Date.now();
          const delay = Math.min(day, 60_000 * 2 ** (job.attempts - 1));
          const retryIn = error instanceof NotionRateLimitError ? error.retryAfterMs : 0;
          await db.prepare(`
            UPDATE dispatch_jobs SET available_at = ?, lease_token = NULL
            WHERE id = ? AND lease_token = ? AND attempts = ? AND available_at > ? AND finished_at IS NULL
          `).run(now + Math.max(retryIn, randomInt(delay, delay + Math.floor(delay / 4))), job.id, job.lease_token, job.attempts, now);
        }
      }
    }
  }

  function kick() {
    if (stopped || !delivers) return;
    for (const lane of lanes) {
      if (draining.has(lane)) continue;
      const worker = drain(lane).catch(() => console.error("Forms4Web could not process its delivery queue."))
        .finally(() => draining.delete(lane));
      draining.set(lane, worker);
    }
  }

  function launch() {
    if (timer || stopped || !delivers) return;
    timer = setInterval(kick, 4000);
    if (role === "all") timer.unref();
    kick();
  }

  function expire(batchSize = 100) {
    const now = Date.now();
    return transaction(async () => {
      const failed = await db.prepare(`
        UPDATE dispatch_jobs SET finished_at = ?, status = 'failed', lease_token = NULL
        WHERE id IN (SELECT id FROM dispatch_jobs WHERE finished_at IS NULL
          AND (expires_at <= ? OR (attempts >= ? AND available_at <= ?))
          ORDER BY expires_at, ${sequence} LIMIT ?${lockCandidate})
        RETURNING id, kind, payload, submission_id
      `).all(now, now, maxDeliveryAttempts, now, batchSize);
      const scrub = db.prepare("UPDATE dispatch_jobs SET payload = ? WHERE id = ?");
      const failSubmission = db.prepare("UPDATE submissions SET delivery_status = 'failed' WHERE id = ? AND delivery_status = 'queued'");
      for (const job of failed) {
        await scrub.run(terminalPayload(job), job.id);
        if (job.kind === "submission-email") await failSubmission.run(job.submission_id);
      }
      const { changes: deleted } = await db.prepare(`
        DELETE FROM dispatch_jobs WHERE id IN (SELECT id FROM dispatch_jobs
          WHERE finished_at < ? ORDER BY finished_at, ${sequence} LIMIT ?${lockCandidate})
      `).run(now - 7 * day, batchSize);
      return { failed: failed.length, deleted, more: failed.length === batchSize || deleted === batchSize };
    });
  }

  async function stop() {
    stopped = true;
    clearInterval(timer);
    await Promise.all(draining.values());
    transport?.close();
  }

  return {
    enabled: Boolean(transport),
    syncIdentity: (kind, id) => cognito && enqueue("cognito-" + kind, { id }, { expiresIn: 7 * day }),
    identityPending: userId => cognito?.pending(userId),
    verify: async () => transport ? transport.verify() : false,
    enqueue,
    cancelSubmission,
    kick,
    launch,
    expire,
    stop,
    sendCode: (email, code) => sendVerification({
      to: email,
      subject: "Your Forms4Web sign-in code",
      text: "Your code is " + code + ". It expires in 10 minutes.",
    }),
    sendRecipientCode: (email, code) => sendVerification({
      to: email,
      subject: "Verify a Forms4Web notification address",
      text: "Your notification address code is " + code + ". It expires in 10 minutes.\n\n" +
        "Give the code only to the workspace owner if you agree to receive form submission emails. Ignore this message if you did not expect it.",
    }),
    sendAccountEmailChangeCode: (email, code, current) => sendVerification({
      to: email,
      subject: "Confirm a Forms4Web email change",
      text: "Your code is " + code + ". It expires in 10 minutes. " +
        (current ? "Enter it in your account settings to authorize changing your sign-in email." : "Enter it in your account settings to verify your new sign-in email.") +
        " Ignore this message if you did not request this change.",
    }),
    sendAccountSecurityCode: (email, code, purpose) => sendVerification({
      to: email,
      subject: purpose === "delete" ? "Confirm deletion of your Forms4Web account" : "Confirm a Forms4Web password change",
      text: "Your code is " + code + ". It expires in 10 minutes. Use it only in Forms4Web account settings.",
    }),
    submissionEmail: ({
      to, cc, bcc, replyTo, subject, senderName, preheader, intro, formName, fields, inboxUrl, layout,
      notificationHtml, notificationLogoUrl, submissionCopies, linkStoredFiles,
    }) => ({
      to, cc, bcc, replyTo, subject, senderName, submissionCopies,
      notification: { layout, preheader, intro, formName, fields, inboxUrl, notificationHtml, notificationLogoUrl, linkStoredFiles },
    }),
  };
}
