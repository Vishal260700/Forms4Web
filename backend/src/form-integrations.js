import { Router } from "express";
import ipaddr from "ipaddr.js";
import { z } from "zod";
import { createAirtable } from "./airtable.js";
import { createNotion, normalizeNotionDataSourceId } from "./notion.js";
import { cleanInline, consume, digest, HttpError, id, nowIso, parse, webUrl } from "./primitives.js";

const limits = { free: 0, starter: 1, pro: 5, business: 10 };
const webhookTestLifetime = 2 * 60_000;
const fullResponseHint = "Open the submission in Forms4Web for the full response.";
const slackEntities = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
const slackFieldsPerSection = 10;
const slackMaxSections = 48; // Leave room for the heading and overflow note.
const protectedWebhookHeaders = new Set([
  "accept-encoding", "connection", "content-encoding", "content-length", "content-type", "cookie", "expect",
  "forwarded", "host", "keep-alive", "origin", "referer", "set-cookie", "te", "trailer", "transfer-encoding",
  "upgrade", "user-agent", "via", "x-http-method", "x-http-method-override", "x-method-override", "x-real-ip", "true-client-ip",
]);
const protectedHeaderPrefixes = /^(?:cf-connecting-|proxy-|sec-|x-forms4web-|x-forwarded-|x-original-|x-rewrite-)/;
const formats = { json: "JSON webhook", slack: "Slack", discord: "Discord", telegram: "Telegram", notion: "Notion", airtable: "Airtable" };
const tokenConnections = new Set(["notion", "airtable"]);
const columnName = z.string().trim().min(1).max(150);
const airtableSchema = z.strictObject({
  token: z.string().trim().regex(/^[A-Za-z0-9._-]{1,512}$/, "Enter a valid Airtable personal access token.").optional(),
  baseId: z.string().trim().regex(/^app[A-Za-z0-9]{14}$/, "Enter an Airtable base ID.").optional(),
  tableId: z.string().trim().regex(/^tbl[A-Za-z0-9]{14}$/, "Enter an Airtable table ID.").optional(),
  submissionColumn: columnName.optional(),
  responseColumn: columnName.optional(),
  mappings: z.array(z.strictObject({ source: z.string().trim().min(1).max(100), column: columnName })).max(10).optional(),
});
const providerHosts = {
  slack: ["hooks.slack.com", "hooks.slack-gov.com"],
  discord: ["discord.com", "discordapp.com"],
  telegram: ["api.telegram.org"],
};
const destinationSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  format: z.enum(["json", "slack", "discord", "telegram", "notion", "airtable"]).optional(),
  url: z.string().trim().min(1).max(2000).optional(),
  chatId: z.string().trim().max(32).optional(),
  notionToken: z.string().trim().regex(/^[A-Za-z0-9_-]{1,512}$/, "Enter a valid Notion connection token.").optional(),
  notionDataSourceId: z.string().trim().max(36).optional(),
  airtable: airtableSchema.optional(),
  enabled: z.boolean().optional(),
  payloadFormat: z.enum(["event", "fields"]).optional(),
  headers: z.array(z.strictObject({
    name: z.string().trim().regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,63}$/),
    value: z.string().min(1).max(2048).regex(/^[\x20-\x7e]+$/).optional(),
  })).max(10).optional(),
});

export function webhookDestination(url, format, chatId) {
  const target = webUrl(url, { httpsOnly: true });
  if (target.port) throw new HttpError(400, "Webhooks use the default HTTPS port.");
  const hostname = target.hostname.replace(/^\[|\]$/g, "");
  if (hostname === "localhost" || (ipaddr.isValid(hostname) && ipaddr.process(hostname).range() !== "unicast")) {
    throw new HttpError(400, "Webhooks require a public HTTPS endpoint.");
  }
  const hosts = providerHosts[format];
  if (hosts && !hosts.includes(target.hostname)) throw new HttpError(400, "Use the webhook URL from the selected integration.");
  if (format === "telegram" && !/^-?\d{4,24}$|^@[\w]{5,32}$/.test(chatId)) {
    throw new HttpError(400, "A Telegram chat ID is required.");
  }
  return { url: target.href, format, chatId: format === "telegram" ? chatId : "" };
}

function webhookHeaders(input, destination, previous) {
  if (destination.format !== "json" || previous?.id === "legacy") {
    if (input !== undefined) throw new HttpError(400, "Custom headers are available for named JSON webhook destinations.");
    return undefined;
  }
  const saved = previous?.format === "json" && previous.url === destination.url ? previous.headers : undefined;
  if (input === undefined) return saved;
  const priorValues = new Map(saved);
  const next = new Map();
  let size = 0;
  for (const header of input) {
    const name = header.name.toLowerCase();
    if (protectedWebhookHeaders.has(name) || protectedHeaderPrefixes.test(name)) {
      throw new HttpError(400, "This webhook header is managed by the service or cannot be overridden.");
    }
    if (next.has(name)) throw new HttpError(400, "Webhook header names must be unique.");
    const value = header.value ?? priorValues.get(name);
    if (!value?.trim()) throw new HttpError(400, "Enter a value for each new header and for any header sent to a changed URL.");
    size += name.length + value.length + 4;
    if (size > 8_192) throw new HttpError(400, "Webhook headers must use at most 8 KB in total.");
    next.set(name, value);
  }
  return next.size ? [...next].sort(([a], [b]) => a.localeCompare(b)) : undefined;
}

function webhookPayloadFormat(input, format, previous) {
  if (format === "json") return (input ?? previous?.payloadFormat) === "fields" ? "fields" : undefined;
  if (input !== undefined) throw new HttpError(400, "Payload format is available for JSON webhooks.");
  return undefined;
}

function discordText(value) {
  return String(value).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "")
    .trim().replace(/[\\`*_~|[\]()<>]/g, "\\$&");
}

function limitedDiscordText(text, limit) {
  return text.length <= limit ? text : text.slice(0, limit - 1).toWellFormed() + "…";
}

function discordBody(event, notification) {
  const heading = discordText(notification);
  const title = limitedDiscordText(heading, 256);
  let remaining = 6000 - title.length - fullResponseHint.length;
  let shortened = title.length < heading.length;
  const fields = [];
  for (const [key, value] of Object.entries(event.fields)) {
    const label = discordText(key) || "Field";
    const name = limitedDiscordText(label, 256);
    const limit = Math.min(1024, remaining - name.length);
    if (fields.length === 25 || limit < 1) {
      shortened = true;
      break;
    }
    const text = discordText(Array.isArray(value) ? value.join("\n") : value) || "—";
    const excerpt = limitedDiscordText(text, limit);
    shortened ||= name.length < label.length || excerpt.length < text.length;
    fields.push({ name, value: excerpt });
    remaining -= name.length + excerpt.length;
  }
  return {
    embeds: [{ title, fields, color: 0x7857a6, timestamp: event.createdAt, ...(shortened && { footer: { text: fullResponseHint } }) }],
    allowed_mentions: { parse: [] },
  };
}

function slackExcerpt(value, limit) {
  let text = "";
  let ellipsisPosition = 0;
  for (const character of value.toWellFormed()) {
    const literal = slackEntities[character] ?? character;
    if (text.length + literal.length > limit) return { text: text.slice(0, ellipsisPosition) + "…", shortened: true };
    text += literal;
    if (text.length < limit) ellipsisPosition = text.length;
  }
  return { text, shortened: false };
}

function slackBody(event, notification) {
  const plain = text => ({ type: "plain_text", text });
  const heading = slackExcerpt("🔔 " + cleanInline(notification), 150);
  const blocks = [{ type: "header", text: plain(heading.text) }];
  const lines = [heading.text];
  let shortened = heading.shortened;
  let remaining = 4000 - heading.text.length - fullResponseHint.length - 1;
  let section;
  for (const [key, value] of Object.entries(event.fields)) {
    const label = slackExcerpt(cleanInline(key) || "Field", 256);
    const prefix = label.text + ": ";
    const limit = Math.min(2000, remaining - 1) - prefix.length;
    if (limit < 1 || (blocks.length > slackMaxSections && section?.fields.length === slackFieldsPerSection)) {
      shortened = true;
      break;
    }
    const content = (Array.isArray(value) ? value.join("\n") : String(value))
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim() || "—";
    const excerpt = slackExcerpt(content, limit);
    const line = prefix + excerpt.text;
    if (!section || section.fields.length === slackFieldsPerSection) {
      section = { type: "section", fields: [] };
      blocks.push(section);
    }
    section.fields.push(plain(line));
    lines.push(line);
    remaining -= line.length + 1;
    shortened ||= label.shortened || excerpt.shortened;
  }
  if (shortened) {
    blocks.push({ type: "section", text: plain(fullResponseHint) });
    lines.push(fullResponseHint);
  }
  return { text: lines.join("\n"), blocks, mrkdwn: false, unfurl_links: false, unfurl_media: false };
}

function webhookBody(event, { format, chatId, payloadFormat }) {
  if (format === "json") {
    if (payloadFormat !== "fields") return event;
    const body = { ...event.fields, submittedAt: event.createdAt };
    if (event.event === "webhook.test") body.forms4webTest = true;
    else delete body.forms4webTest;
    return body;
  }
  const notification = event.event === "webhook.test" ? "Forms4Web test notification" : "New submission for " + event.form.name;
  if (format === "discord") return discordBody(event, notification);
  if (format === "slack") return slackBody(event, notification);
  if (format === "telegram") {
    const lines = [notification, ...Object.entries(event.fields).map(([key, value]) => key + ": " + String(value))];
    return { text: lines.join("\n").slice(0, 4000), chat_id: chatId };
  }
  return event;
}

export function createFormIntegrations(store, telegram, { encryptedStorage, notionFetch, airtableFetch } = {}) {
  const { db, pack, unpack, transaction } = store;
  const notion = createNotion(notionFetch);
  const airtable = createAirtable(airtableFetch);
  const managedFor = db.prepare("SELECT * FROM form_webhook_destinations WHERE form_id = ? ORDER BY sequence");
  const findForm = db.prepare(`
    SELECT forms.id, forms.workspace, forms.name, forms.settings, workspaces.plan FROM forms
    JOIN workspaces ON workspaces.id = forms.workspace WHERE forms.id = ?
  `);
  const sheetFor = db.prepare("SELECT id, created_at, status FROM google_sheets_connections WHERE form_id = ?");
  const pendingFor = db.prepare("SELECT 1 FROM google_sheets_oauth_states WHERE form_id = ? AND expires_at > ?");
  const addDestination = db.prepare("INSERT INTO form_webhook_destinations (id, form_id, name, destination, created_at) VALUES (?, ?, ?, ?, ?)");
  const available = destination => !destination.managedBot || telegram.botAvailable(destination.managedBot);
  const deliveryEnabled = destination => destination.enabled && available(destination);

  function deliveryUrl(destination) {
    if (destination.managedBot) return telegram.endpoint();
    if (destination.format !== "discord") return destination.url;
    const url = new URL(destination.url);
    if (!providerHosts.discord.includes(url.hostname)) return destination.url;
    url.searchParams.set("wait", "true");
    return url.href;
  }

  function deliveryRequest(destination, event, signingSecret) {
    if (tokenConnections.has(destination.format)) {
      return { provider: destination.format, connection: { ...destination[destination.format], event } };
    }
    return { url: deliveryUrl(destination), body: webhookBody(event, destination), eventId: event.id, signingSecret,
      ...(destination.headers && { headers: destination.headers }) };
  }

  async function routes(form, includePending = false) {
    const settings = unpack(form.settings);
    const sheet = await sheetFor.get(form.id);
    const destinations = [];
    if (sheet || (includePending && await pendingFor.get(form.id, Date.now()))) {
      destinations.push({ id: sheet?.id || "pending", format: "google-sheets", name: "Google Sheets", createdAt: sheet?.created_at, status: sheet?.status });
    }
    if (settings.webhookUrl) {
      const legacy = {
        url: settings.webhookUrl, format: settings.webhookFormat || "json", chatId: settings.telegramChatId || "",
        revision: settings.webhookRevision,
        payloadFormat: (settings.webhookFormat || "json") === "json" ? settings.webhookPayloadFormat : undefined,
      };
      destinations.push({
        id: "legacy", name: formats[legacy.format], ...legacy,
        version: digest(JSON.stringify(legacy)), enabled: settings.webhookEnabled !== false,
      });
    }
    for (const row of await managedFor.all(form.id)) {
      const details = unpack(row.destination);
      destinations.push({
        id: row.id, name: row.name, ...details, enabled: details.enabled !== false,
        version: row.version, createdAt: row.created_at,
      });
    }
    return destinations;
  }

  async function activeCount(form, sheetsConfigured) {
    const limit = limits[form.plan];
    if (!limit) return 0;
    const included = (await routes(form)).slice(0, limit);
    return included.filter(destination => destination.format === "google-sheets"
      ? sheetsConfigured && destination.status === "active"
      : deliveryEnabled(destination)).length;
  }

  async function requireCapacity(form, includePending = true) {
    const limit = limits[form.plan];
    if (!limit) throw new HttpError(403, "Integrations require a paid plan.");
    if ((await routes(form, includePending)).length >= limit) throw new HttpError(409, "This form has reached its integration limit. Disconnect a destination first.");
  }

  async function canConnectSheet(formId) {
    const form = await findForm.get(formId);
    if (!form) throw new HttpError(404, "Form not found.");
    if (!await sheetFor.get(formId)) await requireCapacity(form, false);
  }

  async function canSendSheet(formId, connectionId) {
    const form = await findForm.get(formId);
    return Boolean(form && (await routes(form)).slice(0, limits[form.plan]).some(destination => destination.id === connectionId));
  }

  async function workspaceForm(req) {
    const form = await findForm.get(req.params.id);
    if (!form || form.workspace !== req.actor.workspace) throw new HttpError(404, "Form not found.");
    return form;
  }

  function hasNotionSettings(input) {
    return input.notionToken !== undefined || input.notionDataSourceId !== undefined;
  }

  function inputConnection(input) {
    if (hasNotionSettings(input) && input.airtable) throw new HttpError(400, "Configure one integration provider at a time.");
    return input.airtable ? "airtable" : hasNotionSettings(input) ? "notion" : null;
  }

  function requireConnectionSettings(format, input) {
    const provider = formats[format];
    if (input.url !== undefined || input.chatId !== undefined || input.payloadFormat !== undefined || input.headers !== undefined) {
      throw new HttpError(400, `Use the ${provider} connection settings for this destination.`);
    }
    if (!encryptedStorage) throw new HttpError(503, `${provider} connections require encrypted storage.`);
  }

  async function validateNotion(form, input, saved) {
    const token = input.notionToken ?? saved?.token;
    if (!token) throw new HttpError(400, "Enter your Notion connection token.");
    const dataSourceId = normalizeNotionDataSourceId(input.notionDataSourceId ?? saved?.dataSourceId);
    if (token === saved?.token && dataSourceId === saved.dataSourceId) return null;
    await consume(db, `notion-connection:${form.workspace}`, 15, 60_000);
    return { token, dataSourceId, titlePropertyId: await notion.validate(token, dataSourceId) };
  }

  async function validateAirtable(form, input, saved) {
    const { token: suppliedToken, ...changes } = input.airtable ?? {};
    const token = suppliedToken ?? saved?.token;
    if (!token) throw new HttpError(400, "Enter your Airtable personal access token.");
    const selection = { mappings: [], ...saved?.selection, ...changes };
    if (!selection.baseId || !selection.tableId || !selection.submissionColumn || !selection.responseColumn) {
      throw new HttpError(400, "Enter the Airtable base, table, submission ID column, and response JSON column.");
    }
    if (token === saved?.token && JSON.stringify(selection) === JSON.stringify(saved.selection)) return null;
    await consume(db, `airtable-connection:${form.workspace}`, 15, 60_000);
    return airtable.validate(token, selection);
  }

  function validateConnection(form, format, input, saved) {
    requireConnectionSettings(format, input);
    return format === "notion" ? validateNotion(form, input, saved) : validateAirtable(form, input, saved);
  }

  async function changingTelegramDestination(form, destinationId) {
    if (!destinationId) return null;
    if (!limits[form.plan]) throw new HttpError(403, "Integrations require a paid plan.");
    const row = await db.prepare("SELECT id, version, destination FROM form_webhook_destinations WHERE form_id = ? AND id = ?")
      .get(form.id, destinationId);
    const details = row && unpack(row.destination);
    if (!details?.managedBot || details.format !== "telegram") throw new HttpError(404, "Managed Telegram destination not found.");
    return { id: row.id, version: row.version, details };
  }

  async function configuration(form, role) {
    const limit = limits[form.plan];
    const destinations = await routes(form, true);
    const included = new Set((await routes(form)).slice(0, limit).map(destination => destination.id));
    return {
      limit, used: destinations.length, managedTelegram: telegram.available, customHeaders: Boolean(encryptedStorage),
      signingSecret: limit && role === "owner" ? unpack(form.settings).webhookSigningSecret : undefined,
      destinations: destinations.filter(destination => destination.format !== "google-sheets").map(destination => {
        const { id, name, url, format, chatId, enabled, managedBot, chatTitle, chatType, headers, payloadFormat } = destination;
        const common = { id, name, format, enabled, active: included.has(id) && deliveryEnabled(destination) };
        if (format === "notion") return { ...common, hostname: "api.notion.com", dataSourceId: destination.notion.dataSourceId };
        if (format === "airtable") return { ...common, hostname: "api.airtable.com", airtable: destination.airtable.selection };
        if (managedBot) return { ...common, hostname: "api.telegram.org", managed: true, available: available(destination), chatTitle, chatType };
        return { ...common, hostname: new URL(url).hostname, chatId,
          ...(format === "json" && { payloadFormat: payloadFormat ?? "event" }),
          ...(headers && { headerNames: headers.map(([key]) => key) }) };
      }),
    };
  }

  function createRouter({ protectMutation, requireSession, requireFormManager }, dispatch) {
    const router = Router();
    const route = "/forms/:id/integrations";
    const telegramConnection = [route + "/telegram/connection", route + "/:destinationId/telegram/connection"];
    const telegramProof = telegramConnection.map(path => path + "/:proofId");
    const testRoute = route + "/:destinationId/tests";
    const view = async req => await configuration(await workspaceForm(req), req.actor.role);
    router.get(route, requireSession, requireFormManager, async (req, res) => res.json(await view(req)));
    router.post(testRoute, protectMutation, requireSession, requireFormManager, async (req, res) => {
      const form = await workspaceForm(req);
      const limit = limits[form.plan];
      if (!limit) throw new HttpError(403, "Integration tests require a paid plan.");
      const destinations = await routes(form);
      const index = destinations.findIndex(item => item.id === req.params.destinationId && item.format !== "google-sheets");
      if (index === -1) throw new HttpError(404, "Integration destination not found.");
      const target = destinations[index];
      if (index >= limit || !target.enabled || !available(target)
          || (!tokenConnections.has(target.format) && !unpack(form.settings).webhookSigningSecret)) {
        throw new HttpError(409, "An active integration destination is required.");
      }
      await consume(db, "webhook-test:" + form.workspace, 5, 60_000);
      const testId = await dispatch.enqueue("webhook", {
        test: { formId: form.id, destinationId: target.id, version: target.version, createdAt: nowIso() },
      }, { expiresIn: webhookTestLifetime });
      dispatch.kick();
      res.status(202).json({ id: testId, status: "queued" });
    });
    router.get(testRoute + "/:testId", requireSession, requireFormManager, async (req, res) => {
      const form = await workspaceForm(req);
      const { testId, destinationId } = req.params;
      const row = await db.prepare(`SELECT payload, status, expires_at FROM dispatch_jobs
        WHERE id = ? AND kind = 'webhook' AND submission_id IS NULL`).get(testId);
      const test = row && unpack(row.payload).test;
      if (!test || test.formId !== form.id || test.destinationId !== destinationId) throw new HttpError(404, "Integration test not found.");
      const status = row.status === "queued" && row.expires_at <= Date.now() ? "failed" : row.status;
      const { httpStatus, timedOut } = test;
      res.json({ id: testId, status,
        ...(Number.isInteger(httpStatus) && httpStatus >= 100 && httpStatus <= 599 && { httpStatus }),
        ...(timedOut === true && { timedOut }),
      });
    });
    router.post(telegramConnection, protectMutation, requireSession, requireFormManager, async (req, res) => {
      const form = await workspaceForm(req);
      const existing = await changingTelegramDestination(form, req.params.destinationId);
      if (!existing) await requireCapacity(form);
      res.status(201).json(await telegram.issue(form.id, req.actor.id, existing));
    });
    router.get(telegramProof, requireSession, requireFormManager, async (req, res) => {
      const form = await workspaceForm(req);
      const existing = await changingTelegramDestination(form, req.params.destinationId);
      res.json(await telegram.status(form.id, req.actor.id, req.params.proofId, existing));
    });
    router.post(telegramProof, protectMutation, requireSession, requireFormManager, async (req, res) => {
      await transaction(async () => {
        const form = await workspaceForm(req);
        const existing = await changingTelegramDestination(form, req.params.destinationId);
        if (!existing) await requireCapacity(form);
        const details = await telegram.consume(form.id, req.actor.id, req.params.proofId, existing);
        if (!existing) {
          await addDestination.run(id(), form.id, details.chatTitle.slice(0, 80), pack({ ...details, format: "telegram", enabled: true }), nowIso());
          return;
        }
        const changed = existing.details.managedBot !== details.managedBot || existing.details.chatId !== details.chatId;
        await db.prepare("UPDATE form_webhook_destinations SET destination = ?, version = version + ? WHERE form_id = ? AND id = ?")
          .run(pack({ ...existing.details, ...details }), Number(changed), form.id, existing.id);
      });
      res.status(req.params.destinationId ? 200 : 201).json(await view(req));
    });
    router.post(route, protectMutation, requireSession, requireFormManager, async (req, res) => {
      const input = parse(destinationSchema.required({ format: true }), req.body);
      const supplied = inputConnection(input);
      if (supplied && supplied !== input.format) throw new HttpError(400, `${formats[supplied]} settings are available for ${formats[supplied]} destinations.`);
      let connection;
      if (tokenConnections.has(input.format)) {
        const form = await workspaceForm(req);
        await requireCapacity(form);
        connection = await validateConnection(form, input.format, input);
      } else if (!input.url) {
        throw new HttpError(400, "Enter a webhook URL.");
      }
      await transaction(async () => {
        const form = await workspaceForm(req);
        await requireCapacity(form);
        const name = cleanInline(input.name || "") || formats[input.format];
        if (connection) {
          await addDestination.run(id(), form.id, name, pack({ format: input.format, [input.format]: connection, enabled: input.enabled ?? true }), nowIso());
          return;
        }
        const details = webhookDestination(input.url, input.format, input.chatId || "");
        const payloadFormat = webhookPayloadFormat(input.payloadFormat, details.format);
        const headers = webhookHeaders(input.headers, details);
        if (headers && !encryptedStorage) throw new HttpError(503, "Custom webhook headers require encrypted storage.");
        await addDestination.run(id(), form.id, name, pack({ ...details, headers, payloadFormat, enabled: input.enabled ?? true }), nowIso());
      });
      res.status(201).json(await view(req));
    });
    router.patch(route + "/:destinationId", protectMutation, requireSession, requireFormManager, async (req, res) => {
      const input = parse(destinationSchema, req.body);
      const targetFor = async form => (await routes(form)).find(destination => destination.id === req.params.destinationId && destination.format !== "google-sheets");
      const supplied = inputConnection(input);
      let checked;
      if (supplied) {
        const form = await workspaceForm(req);
        const previous = await targetFor(form);
        if (!previous) throw new HttpError(404, "Integration not found.");
        if (!limits[form.plan]) throw new HttpError(403, "Integrations require a paid plan.");
        if (previous.format !== supplied || (input.format && input.format !== supplied)) {
          throw new HttpError(400, `${formats[supplied]} settings are available for ${formats[supplied]} destinations.`);
        }
        checked = { version: previous.version, connection: await validateConnection(form, supplied, input, previous[supplied]) };
      }
      await transaction(async () => {
        const form = await workspaceForm(req);
        const previous = await targetFor(form);
        if (!previous) throw new HttpError(404, "Integration not found.");
        if (!limits[form.plan]) throw new HttpError(403, "Integrations require a paid plan.");
        const enabled = input.enabled ?? previous.enabled;
        const format = input.format ?? previous.format;
        if (tokenConnections.has(format) || tokenConnections.has(previous.format)) {
          if (format !== previous.format) throw new HttpError(400, "Create a new destination to change integration providers.");
          requireConnectionSettings(format, input);
          const conflict = `The ${formats[format]} destination changed. Reload and try again.`;
          if (checked && checked.version !== previous.version) throw new HttpError(409, conflict);
          const name = cleanInline(input.name ?? previous.name) || formats[format];
          const changed = Boolean(checked?.connection) || previous.enabled !== enabled;
          const details = { format, [format]: checked?.connection ?? previous[format], enabled };
          const updated = await db.prepare("UPDATE form_webhook_destinations SET name = ?, destination = ?, version = version + ? WHERE id = ? AND version = ?")
            .run(name, pack(details), Number(changed), previous.id, previous.version);
          if (!updated.changes) throw new HttpError(409, conflict);
          return;
        }
        const payloadFormat = webhookPayloadFormat(input.payloadFormat, format, previous);
        if (previous.managedBot) {
          if (input.headers !== undefined) throw new HttpError(400, "Custom headers are available for named JSON webhook destinations.");
          if (input.url !== undefined || input.chatId !== undefined || (input.format && input.format !== "telegram")) {
            throw new HttpError(400, "Use Change chat to verify a different Telegram chat.");
          }
          const name = cleanInline(input.name ?? previous.name) || formats.telegram;
          const { managedBot, chatId, chatTitle, chatType, format } = previous;
          const details = { managedBot, chatId, chatTitle, chatType, format, enabled };
          await db.prepare("UPDATE form_webhook_destinations SET name = ?, destination = ?, version = version + ? WHERE id = ?")
            .run(name, pack(details), Number(previous.enabled !== enabled), previous.id);
          return;
        }
        const details = webhookDestination(input.url ?? previous.url, format, input.chatId ?? previous.chatId);
        const headers = webhookHeaders(input.headers, details, previous);
        if (headers && !encryptedStorage) throw new HttpError(503, "Custom webhook headers require encrypted storage.");
        const changed = previous.url !== details.url || previous.format !== details.format
          || previous.chatId !== details.chatId || previous.enabled !== enabled || previous.payloadFormat !== payloadFormat
          || JSON.stringify(previous.headers) !== JSON.stringify(headers);
        const name = cleanInline(input.name ?? previous.name) || formats[details.format];
        if (previous.id === "legacy") {
          const settings = unpack(form.settings);
          await db.prepare("UPDATE forms SET settings = ? WHERE id = ?").run(pack({
            ...settings,
            webhookUrl: details.url, webhookFormat: details.format, telegramChatId: details.chatId, webhookPayloadFormat: payloadFormat,
            webhookEnabled: enabled, webhookRevision: changed ? id() : settings.webhookRevision,
          }), form.id);
        } else {
          await db.prepare("UPDATE form_webhook_destinations SET name = ?, destination = ?, version = version + ? WHERE id = ?")
            .run(name, pack({ ...details, headers, payloadFormat, enabled }), Number(changed), previous.id);
        }
      });
      res.json(await view(req));
    });
    router.delete(route + "/:destinationId", protectMutation, requireSession, requireFormManager, async (req, res) => {
      await transaction(async () => {
        const form = await workspaceForm(req);
        if (req.params.destinationId === "legacy") {
          const settings = unpack(form.settings);
          if (!settings.webhookUrl) throw new HttpError(404, "Integration not found.");
          await db.prepare("UPDATE forms SET settings = ? WHERE id = ?")
            .run(pack({
              ...settings, webhookUrl: "", webhookFormat: "json", telegramChatId: "", webhookEnabled: true, webhookRevision: id(),
              webhookPayloadFormat: undefined,
            }), form.id);
          return;
        }
        const removed = await db.prepare("DELETE FROM form_webhook_destinations WHERE id = ? AND form_id = ?")
          .run(req.params.destinationId, form.id);
        if (!removed.changes) throw new HttpError(404, "Integration not found.");
      });
      res.json(await view(req));
    });
    return router;
  }

  async function schedule(form, enqueue, googleSheets, submissionId) {
    const limit = limits[form.plan];
    if (!limit) return;
    for (const destination of (await routes(form)).slice(0, limit)) {
      if (destination.format === "google-sheets") {
        await googleSheets.schedule(form.id, destination.id, submissionId, enqueue);
      } else if (deliveryEnabled(destination)) {
        await enqueue("webhook", {
          destinationId: destination.id, version: destination.version, label: destination.name,
          formName: form.name,
        }, { submissionId });
      }
    }
  }

  async function delivery(payload, submissionId) {
    const submission = await db.prepare("SELECT form_id, fields, created_at FROM submissions WHERE id = ?").get(submissionId);
    if (!submission) return null;
    const form = await findForm.get(submission.form_id);
    if (!form || !limits[form.plan]) return null;
    const destinations = (await routes(form)).slice(0, limits[form.plan]);
    const destination = destinations.find(item => item.id === (payload.destinationId || "legacy"));
    if (!destination?.enabled || !available(destination)) return null;
    const { webhookSigningSecret } = unpack(form.settings);
    if (!payload.destinationId) {
      if (destination.revision) return null;
      if (destination.url !== payload.url || webhookSigningSecret !== payload.signingSecret) return null;
      const format = payload.body?.event ? "json" : payload.body?.chat_id ? "telegram" : payload.body?.content ? "discord" : "slack";
      if (format !== destination.format) return null;
      if (destination.format === "telegram" && destination.chatId !== payload.body?.chat_id) return null;
      return { ...payload, url: deliveryUrl(destination) };
    }
    if (destination.version !== payload.version) return null;
    const event = {
      event: "submission.created", id: submissionId, form: { id: form.id, name: payload.formName },
      fields: unpack(submission.fields), createdAt: submission.created_at,
    };
    return deliveryRequest(destination, event, webhookSigningSecret);
  }

  async function testDelivery(test, testId) {
    const form = await findForm.get(test.formId);
    if (!form || !limits[form.plan]) return null;
    const destinations = (await routes(form)).slice(0, limits[form.plan]);
    const destination = destinations.find(item => item.id === test.destinationId && item.format !== "google-sheets");
    const { webhookSigningSecret } = unpack(form.settings);
    if (!destination?.enabled || !available(destination) || destination.version !== test.version
        || (!tokenConnections.has(destination.format) && !webhookSigningSecret)) return null;
    return deliveryRequest(destination, {
      event: "webhook.test", id: testId, form: { id: form.id, name: "Webhook test" },
      fields: {
        ...(destination.format === "airtable" && { name: "Forms4Web test", email: "forms4web-test@example.test" }),
        message: "This is a Forms4Web test event.",
      }, createdAt: test.createdAt,
    }, webhookSigningSecret);
  }

  const sendConnection = { notion: notion.send, airtable: airtable.send };
  return { createRouter, requireCapacity, canConnectSheet, canSendSheet, activeCount, schedule, delivery, testDelivery, sendConnection };
}
