import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { WebhookResponseError } from "../src/dispatch.js";
import { createApp } from "../src/server.js";

const origin = "http://127.0.0.1:4173";
const telegramConfig = {
  TELEGRAM_BOT_TOKEN: "123456:Fake_Server_Token",
  TELEGRAM_BOT_USERNAME: "Forms4WebTestBot",
  TELEGRAM_WEBHOOK_SECRET: "f4w_fake_webhook_secret_for_tests_only",
};

async function start(t, { webhookSend, notionFetch, airtableFetch, googleSheets = false, telegram = false, encryptedStorage = true }) {
  const application = createApp(loadConfig({
    NODE_ENV: "test", DATA_PATH: ":memory:", APP_ORIGIN: origin,
    ...(encryptedStorage && { DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64") }),
    ...(googleSheets && { GOOGLE_SHEETS_CLIENT_ID: "test-client-id", GOOGLE_SHEETS_CLIENT_SECRET: "test-client-secret" }),
    ...(telegram && telegramConfig),
  }), { webhookSend, notionFetch, airtableFetch, googleSheetsFetch: () => assert.fail("This test does not contact Google") });
  const { db } = application.store;
  const server = application.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  application.start();
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await application.stop();
  });

  async function call(path, { method, json, cookie, source = origin, headers, body = json && JSON.stringify(json) } = {}) {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method: method || (body ? "POST" : "GET"), redirect: "manual",
      headers: { Origin: source, ...(cookie && { Cookie: cookie }), ...(json && { "Content-Type": "application/json" }), ...headers },
      body,
    });
    const data = res.headers.get("content-type")?.includes("application/json") ? await res.json() : await res.text();
    return { status: res.status, headers: res.headers, data };
  }

  async function auth(email) {
    const request = await call("/auth/request", { json: { email } });
    const verify = await call("/auth/verify", { json: { email, code: request.data.devCode } });
    assert.equal(verify.status, 200);
    return { cookie: verify.headers.get("set-cookie").split(";")[0], workspace: verify.data.workspace.id, userId: verify.data.user.id };
  }

  async function form(cookie, input = {}) {
    const created = await call("/forms", { cookie, json: { name: "Contact form", ...input } });
    assert.equal(created.status, 201);
    return created.data.form;
  }

  const { pack, unpack } = application.store;
  return { call, auth, form, db, pack, unpack, plan: (workspace, plan) => db.prepare("UPDATE workspaces SET plan = ? WHERE id = ?").run(plan, workspace) };
}

async function waitFor(read) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = read();
    if (result) return result;
    await delay(10);
  }
  assert.fail("Timed out waiting for integration delivery");
}

test("Notion stores its connection securely and creates pages for tests and new submissions", async t => {
  const token = "ntn_fixture_first";
  const nextToken = "ntn_fixture_new";
  const source = randomUUID();
  const otherSource = randomUUID();
  const requests = [];
  let pageResponse = 200;
  const { call, auth, form, db, plan } = await start(t, { notionFetch: async (url, options) => {
    requests.push({ url, ...options, body: options.body && JSON.parse(options.body) });
    if (options.method === "GET") {
      if (url.endsWith(otherSource)) return Response.json({ message: `Private details ${token}` }, { status: 404 });
      return Response.json({ object: "data_source", properties: { Subject: { id: "title", type: "title" } } });
    }
    return Response.json({}, { status: pageResponse, headers: { "Retry-After": "300" } });
  } });
  const { cookie, workspace } = await auth("notion-owner@example.test");
  const stranger = await auth("notion-stranger@example.test");
  const record = await form(cookie);
  const path = `/forms/${record.id}/integrations`;
  const input = { format: "notion", notionToken: token, notionDataSourceId: source.replaceAll("-", "").toUpperCase() };
  assert.equal((await call(path, { cookie: stranger.cookie, json: input })).status, 404);
  assert.equal((await call(path, { cookie, json: input })).status, 403);
  plan(workspace, "starter");
  assert.equal((await call(path, { cookie, json: { ...input, url: "https://unrelated.example.test" } })).status, 400);
  assert.equal(requests.length, 0);
  const created = await call(path, { cookie, json: input });
  assert.equal(created.status, 201);
  const [destination] = created.data.destinations;
  assert.deepEqual(destination, { id: destination.id, name: "Notion", format: "notion", enabled: true, active: true,
    hostname: "api.notion.com", dataSourceId: source });
  assert.equal(created.data.used, 1);
  assert.equal(requests[0].url, `https://api.notion.com/v1/data_sources/${source}`);
  assert.equal(requests[0].headers.Authorization, `Bearer ${token}`);
  assert.equal(requests[0].headers["Notion-Version"], "2025-09-03");
  assert.equal(requests[0].redirect, "error");
  const saved = db.prepare("SELECT destination FROM form_webhook_destinations WHERE id = ?").get(destination.id).destination;
  assert.match(saved, /^v1:/);
  assert.ok(!saved.includes(token));

  const destinationPath = `${path}/${destination.id}`;
  const update = json => call(destinationPath, { method: "PATCH", cookie, json });
  const unavailable = await update({ notionDataSourceId: otherSource });
  assert.equal(unavailable.status, 400);
  assert.ok(!JSON.stringify(unavailable.data).includes(token));
  assert.equal((await update({ notionToken: nextToken, notionDataSourceId: source, name: "Tickets" })).status, 200);
  assert.equal(requests.length, 3);
  assert.equal((await update({ notionDataSourceId: source, name: "Notion tickets" })).status, 200);
  assert.equal(requests.length, 3);

  const tests = `${destinationPath}/tests`;
  const requested = await call(tests, { method: "POST", cookie });
  assert.equal(requested.status, 202);
  const job = id => db.prepare("SELECT status, attempts, available_at, lease_token FROM dispatch_jobs WHERE id = ?").get(id);
  await waitFor(() => job(requested.data.id)?.status === "delivered");
  assert.equal((await call(`${tests}/${requested.data.id}`, { cookie })).data.httpStatus, 200);
  const sample = requests[3];
  assert.equal(sample.url, "https://api.notion.com/v1/pages");
  assert.equal(sample.headers.Authorization, `Bearer ${nextToken}`);
  assert.equal(sample.body.properties.title.title[0].text.content, "Forms4Web test");
  assert.match(sample.body.children[0].paragraph.rich_text[0].text.content, /verifies the Forms4Web Notion connection/);

  const submit = message => call("/submit", { json: { access_key: record.accessKey, message } });
  const delivery = id => db.prepare("SELECT id FROM dispatch_jobs WHERE submission_id = ? AND kind = 'webhook'").get(id);
  const response = await submit("Hello @everyone <https://example.test> **text**");
  assert.equal(response.status, 200);
  await waitFor(() => job(delivery(response.data.submissionId)?.id)?.status === "delivered");
  const page = requests[4].body;
  assert.deepEqual(page.parent, { type: "data_source_id", data_source_id: source });
  assert.equal(page.properties.title.title[0].text.content, "New submission for Contact form");
  assert.equal(page.children[0].paragraph.rich_text[0].type, "text");
  const content = page.children[0].paragraph.rich_text[0].text.content;
  assert.ok(content.includes(response.data.submissionId));
  assert.ok(content.endsWith("message: Hello @everyone <https://example.test> **text**"));
  assert.equal(db.prepare("SELECT COUNT(*) AS count FROM submissions").get().count, 1);

  pageResponse = 429;
  const beforeThrottle = Date.now();
  const throttled = await submit("Please retry");
  assert.equal(throttled.status, 200);
  const retry = await waitFor(() => {
    const state = job(delivery(throttled.data.submissionId)?.id);
    return state?.attempts === 1 && state.lease_token === null && state;
  });
  assert.equal(retry.status, "queued");
  assert.ok(retry.available_at >= beforeThrottle + 300_000);

  pageResponse = 503;
  const unknownOutcome = await submit("Potentially accepted");
  assert.equal(unknownOutcome.status, 200);
  const failed = await waitFor(() => {
    const state = job(delivery(unknownOutcome.data.submissionId)?.id);
    return state?.status === "failed" && state;
  });
  assert.equal(failed.attempts, 1);
  assert.equal((await call(`/forms/${record.id}`, { cookie })).data.form.activeIntegrationCount, 1);
  assert.equal((await update({ enabled: false })).status, 200);
  assert.equal((await call(`/forms/${record.id}`, { cookie })).data.form.activeIntegrationCount, 0);
  assert.equal((await call(tests, { method: "POST", cookie })).status, 409);
  const paused = await submit("Stay in the inbox");
  assert.equal(paused.status, 200);
  assert.equal(delivery(paused.data.submissionId), undefined);
  assert.equal((await call(destinationPath, { method: "DELETE", cookie })).status, 200);
  assert.equal((await call(path, { cookie })).data.used, 0);
});

test("token-based integrations require encryption before requesting or storing credentials", async t => {
  const noProvider = () => assert.fail("The provider should not be contacted");
  const { auth, call, form, plan } = await start(t, { encryptedStorage: false, notionFetch: noProvider, airtableFetch: noProvider });
  const { cookie, workspace } = await auth("notion-encryption@example.test");
  plan(workspace, "starter");
  const record = await form(cookie);
  const response = await call(`/forms/${record.id}/integrations`, { cookie,
    json: { format: "notion", notionToken: "ntn_fixture_storage", notionDataSourceId: randomUUID() } });
  assert.equal(response.status, 503);
  assert.equal((await call(`/forms/${record.id}/integrations`, { cookie,
    json: { format: "airtable", airtable: { token: "pat_fixture_storage", baseId: "app12345678901234", tableId: "tbl12345678901234" } },
  })).status, 503);
});

test("Airtable validates mapped columns, writes synthetic tests, and retries the same submission record", async t => {
  const token = "pat_fixture.airtable";
  const rotatedToken = "pat_fixture.rotated";
  const baseId = "app12345678901234";
  const tableId = "tbl12345678901234";
  const keyColumnId = "fld12345678901234";
  const payloadColumnId = "fld12345678901235";
  const emailColumnId = "fld12345678901236";
  const requests = [];
  const providerRecords = new Map();
  let nextWriteStatus = 200;
  const { call, auth, form, db, plan } = await start(t, {
    airtableFetch: async (url, { method, headers, redirect, body }) => {
      const document = body && JSON.parse(body);
      requests.push({ url, method, headers, redirect, document });
      if (method === "GET") return Response.json({ tables: [{ id: tableId, fields: [
        { id: keyColumnId, name: "Submission ID", type: "singleLineText" },
        { id: payloadColumnId, name: "Response JSON", type: "multilineText" },
        { id: emailColumnId, name: "Email", type: "singleLineText" },
      ] }] });
      const status = nextWriteStatus;
      nextWriteStatus = 200;
      const [record] = document.records;
      providerRecords.set(record.fields[keyColumnId], record.fields);
      return Response.json({ privateDetails: token }, { status });
    },
  });
  const owner = await auth("airtable-owner@example.test");
  const outsider = await auth("airtable-outsider@example.test");
  const record = await form(owner.cookie);
  const path = `/forms/${record.id}/integrations`;
  const selection = {
    baseId, tableId, submissionColumn: "Submission ID", responseColumn: "Response JSON",
    mappings: [{ source: "email", column: "Email" }],
  };
  const connect = (airtable, options = {}) => call(path, {
    cookie: options.cookie ?? owner.cookie,
    json: { format: "airtable", airtable: { token, ...airtable }, ...options.extra },
  });
  assert.equal((await connect(selection)).status, 403);
  assert.equal((await connect(selection, { cookie: outsider.cookie })).status, 404);
  await plan(owner.workspace, "starter");
  assert.equal((await connect(selection, { extra: { url: "https://elsewhere.example.test" } })).status, 400);
  assert.equal(requests.length, 0);
  assert.equal((await connect({ ...selection, mappings: [{ source: "message", column: keyColumnId }] })).status, 400);

  const connected = await connect(selection);
  assert.equal(connected.status, 201);
  assert.deepEqual(requests[1], {
    method: "GET", url: `https://api.airtable.com/v0/meta/bases/${baseId}/tables`,
    redirect: "error", headers: { Authorization: `Bearer ${token}` }, document: undefined,
  });
  const [destination] = connected.data.destinations;
  assert.deepEqual(destination.airtable, selection);
  assert.equal(destination.active, true);
  assert.equal(connected.data.used, 1);
  assert.ok(!JSON.stringify(connected.data).includes(token));
  const saved = db.prepare("SELECT destination FROM form_webhook_destinations WHERE id = ?").get(destination.id);
  assert.match(saved.destination, /^v1:/);
  assert.ok(!saved.destination.includes(token));
  const destinationPath = `${path}/${destination.id}`;
  const update = json => call(destinationPath, { method: "PATCH", cookie: owner.cookie, json });
  assert.equal((await update({ airtable: { token: rotatedToken } })).status, 200);
  assert.equal((await update({ name: "Intake records", airtable: selection })).status, 200);
  assert.equal(requests.length, 3);
  assert.equal((await update({ format: "json", url: "https://example.test" })).status, 400);
  const tests = destinationPath + "/tests";
  const job = id => db.prepare("SELECT status, attempts, available_at, lease_token FROM dispatch_jobs WHERE id = ?").get(id);
  const submit = fields => call("/submit", { json: { access_key: record.accessKey, ...fields } });
  const delivery = id => db.prepare("SELECT id FROM dispatch_jobs WHERE submission_id = ? AND kind = 'webhook'").get(id);
  const sample = await call(tests, { method: "POST", cookie: owner.cookie });
  assert.equal(sample.status, 202);
  await waitFor(() => job(sample.data.id)?.status === "delivered");
  assert.equal((await call(tests + "/" + sample.data.id, { cookie: owner.cookie })).data.httpStatus, 200);
  assert.equal(requests[3].headers.Authorization, `Bearer ${rotatedToken}`);
  assert.equal(requests[3].url, `https://api.airtable.com/v0/${baseId}/${tableId}`);
  assert.equal(requests[3].method, "PATCH");
  const testFields = providerRecords.get(sample.data.id);
  assert.equal(testFields[emailColumnId], "forms4web-test@example.test");
  assert.equal(JSON.parse(testFields[payloadColumnId]).test, true);
  assert.equal(db.prepare("SELECT count(*) AS count FROM submissions").get().count, 0);

  const fields = { email: "visitor@example.test", message: "New inquiry", topics: ["support", "events"] };
  nextWriteStatus = 503;
  const response = await submit(fields);
  assert.equal(response.status, 200);
  const submissionId = response.data.submissionId;
  const jobId = delivery(submissionId).id;
  await waitFor(() => {
    const row = job(jobId);
    return row.status === "queued" && row.attempts === 1 && row.lease_token === null;
  });
  const firstAttempt = requests[4].document;
  db.prepare("UPDATE dispatch_jobs SET available_at = ? WHERE id = ?").run(Date.now() - 1, jobId);
  const secondTest = await call(tests, { method: "POST", cookie: owner.cookie });
  assert.equal(secondTest.status, 202);
  await waitFor(() => job(secondTest.data.id)?.status === "delivered" && job(jobId)?.status === "delivered");
  assert.equal(job(jobId).attempts, 2);
  assert.deepEqual(requests[5].document, firstAttempt);
  assert.deepEqual(firstAttempt.performUpsert, { fieldsToMergeOn: [keyColumnId] });
  assert.deepEqual(JSON.parse(providerRecords.get(submissionId)[payloadColumnId]).fields, fields);
  assert.equal(providerRecords.get(submissionId)[emailColumnId], fields.email);
  assert.equal(providerRecords.size, 3);

  const oversized = await submit(Object.fromEntries(Array.from({ length: 6 }, (_, index) => [`field${index}`, "a".repeat(17_000)])));
  assert.equal(oversized.status, 200);
  await waitFor(() => job(delivery(oversized.data.submissionId)?.id)?.status === "failed");
  assert.equal(requests.length, 7);
  assert.equal((await call(`/forms/${record.id}/submissions/${oversized.data.submissionId}`, { cookie: owner.cookie })).status, 200);
  assert.equal((await update({ enabled: false })).status, 200);
  assert.equal((await call(tests, { method: "POST", cookie: owner.cookie })).status, 409);
  const paused = await submit({ message: "Keep this in the inbox" });
  assert.equal(delivery(paused.data.submissionId), undefined);
  assert.equal((await call(destinationPath, { method: "DELETE", cookie: owner.cookie })).status, 200);
});

test("legacy and named webhook destinations share plan capacity and deliver separately", async t => {
  const outgoing = [];
  const { call, auth, form, db, plan } = await start(t, { webhookSend: job => outgoing.push(job) });
  const { cookie, workspace } = await auth("owner@example.test");
  const free = await form(cookie);
  const path = record => `/forms/${record.id}/integrations`;
  const add = (record, json) => call(path(record), { cookie, json });
  assert.equal((await add(free, { format: "json", url: "https://receiver.example.test/hook" })).status, 403);
  plan(workspace, "pro");
  const record = await form(cookie, { webhookUrl: "https://legacy.example.test/webhook", webhookFormat: "json" });
  assert.equal((await add(record, { format: "slack", url: "https://receiver.example.test/hook" })).status, 400);
  assert.equal((await add(record, { format: "json", url: "https://127.0.0.1/hook" })).status, 400);
  const entries = [
    { name: "First service", format: "json", url: "https://receiver.example.test/secret-path" },
    { name: "Reports Slack", format: "slack", url: "https://hooks.slack.com/services/mock" },
    { name: "Reports Discord", format: "discord", url: "https://discord.com/api/webhooks/mock" },
    { name: "Reports Telegram", format: "telegram", url: "https://api.telegram.org/botMOCK/sendMessage", chatId: "-123456789" },
  ];
  for (const destination of entries) assert.equal((await add(record, destination)).status, 201);
  assert.equal((await add(record, { format: "json", url: "https://receiver.example.test/over-cap" })).status, 409);
  const owner = (await call(path(record), { cookie })).data;
  assert.equal(owner.limit, 5);
  assert.equal(owner.used, 5);
  assert.equal(owner.managedTelegram, false);
  assert.equal(owner.destinations.length, 5);
  assert.ok(owner.destinations.every(destination => destination.hostname && destination.active && !destination.url));
  assert.equal(owner.signingSecret, record.webhookSigningSecret);
  const stored = db.prepare("SELECT destination FROM form_webhook_destinations WHERE name = ?").get("First service");
  assert.match(stored.destination, /^v1:/);
  assert.ok(!stored.destination.includes("secret-path"));

  const other = await auth("other@example.test");
  assert.equal((await call(path(record), { cookie: other.cookie })).status, 404);
  assert.equal((await call(path(record), { cookie, source: "https://other.example.test", json: entries[0] })).status, 403);

  const submitted = await call("/submit", { json: { access_key: record.accessKey, message: "Hello <@everyone>" } });
  assert.equal(submitted.status, 200);
  await waitFor(() => outgoing.length === 5);
  const submissionId = submitted.data.submissionId;
  const [legacy, json, slack, discord, telegram] = outgoing;
  assert.equal(legacy.body.id, submissionId);
  assert.equal(json.eventId, submissionId);
  assert.equal(json.body.event, "submission.created");
  assert.equal(json.signingSecret, owner.signingSecret);
  assert.match(slack.body.text, /&lt;@everyone&gt;/);
  assert.deepEqual(slack.body.blocks, [
    { type: "header", text: { type: "plain_text", text: "🔔 New submission for Contact form" } },
    { type: "section", fields: [{ type: "plain_text", text: "message: Hello &lt;@everyone&gt;" }] },
  ]);
  assert.equal(slack.body.mrkdwn, false);
  assert.equal(slack.body.unfurl_links, false);
  assert.equal(slack.body.unfurl_media, false);
  assert.deepEqual(discord.body.allowed_mentions, { parse: [] });
  assert.deepEqual(discord.body.embeds[0].fields, [{ name: "message", value: "Hello \\<@everyone\\>" }]);
  assert.equal(discord.body.embeds[0].title, "New submission for Contact form");
  assert.equal(new URL(discord.url).searchParams.get("wait"), "true");
  assert.equal(telegram.body.chat_id, "-123456789");
  const inbox = await call(`/forms/${record.id}/submissions/${submissionId}`, { cookie });
  assert.deepEqual(inbox.data.submission.deliveries.map(job => job.name), ["JSON webhook", ...entries.map(entry => entry.name)]);
  assert.equal(new Set(inbox.data.submission.deliveries.map(job => job.id)).size, 5);
});

test("a saved active JSON webhook can receive one synthetic test without a submission", async t => {
  const outbound = [];
  const { call, auth, form, db, unpack, plan } = await start(t, {
    webhookSend: async (job, canSend) => {
      if (!await canSend()) return "canceled";
      outbound.push(job);
    },
  });
  const { cookie, workspace } = await auth("webhook-test@example.test");
  const stranger = await auth("another-workspace@example.test");
  plan(workspace, "pro");
  const record = await form(cookie, { name: "Private customer form", webhookUrl: "https://legacy.example.test/saved-path" });
  const other = await form(cookie);
  const base = `/forms/${record.id}/integrations`;
  const created = await call(base, { cookie, json: { format: "json", url: "https://receiver.example.test/another-path" } });
  const otherTarget = created.data.destinations.find(destination => destination.id !== "legacy");
  const tests = base + "/legacy/tests";
  const post = (path, extra = {}) => call(path, { method: "POST", cookie, ...extra });

  assert.equal((await post(tests, { cookie: undefined })).status, 401);
  assert.equal((await post(tests, { cookie: stranger.cookie })).status, 404);
  assert.equal((await post(tests, { source: "https://wrong.example.test" })).status, 403);
  assert.equal((await post(`${base}/unknown/tests`)).status, 404);

  const started = await post(tests);
  assert.equal(started.status, 202);
  const testId = started.data.id;
  assert.deepEqual(started.data, { id: testId, status: "queued" });
  assert.match(testId, /^[\da-f-]{36}$/);
  const jobRow = () => db.prepare("SELECT * FROM dispatch_jobs WHERE id = ?").get(testId);
  await waitFor(() => jobRow().status === "delivered");
  const job = jobRow();
  assert.equal(job.submission_id, null);
  assert.equal(job.attempts, 1);
  assert.deepEqual(unpack(job.payload), { test: { formId: record.id, destinationId: "legacy" } });
  assert.equal(db.prepare("SELECT count(*) AS count FROM submissions").get().count, 0);
  assert.equal(db.prepare("SELECT count(*) AS count FROM usage").get().count, 0);
  assert.equal(db.prepare("SELECT count(*) AS count FROM dispatch_jobs").get().count, 1);
  assert.equal(outbound.length, 1);
  assert.equal(outbound[0].signingSecret, created.data.signingSecret);
  assert.equal(outbound[0].eventId, testId);
  assert.equal(outbound[0].url, "https://legacy.example.test/saved-path");
  assert.deepEqual(outbound[0].body, {
    event: "webhook.test", id: testId, form: { id: record.id, name: "Webhook test" },
    fields: { message: "This is a Forms4Web test event." }, createdAt: outbound[0].body.createdAt,
  });
  assert.ok(Number.isFinite(Date.parse(outbound[0].body.createdAt)));

  assert.deepEqual((await call(`${tests}/${testId}`, { cookie })).data, { id: testId, status: "delivered" });
  assert.equal((await call(`${tests}/${testId}`, { cookie: stranger.cookie })).status, 404);
  assert.equal((await call(`${base}/${otherTarget.id}/tests/${testId}`, { cookie })).status, 404);
  assert.equal((await call(`/forms/${other.id}/integrations/legacy/tests/${testId}`, { cookie })).status, 404);
  assert.equal((await call(base + "/legacy", { cookie, method: "PATCH", json: { enabled: false } })).status, 200);
  assert.equal((await post(tests)).status, 409);
  assert.equal((await call(base + "/legacy", { cookie, method: "PATCH", json: { enabled: true } })).status, 200);
  plan(workspace, "free");
  assert.equal((await post(tests)).status, 403);
});

test("notification tests use the saved destination and synthetic fields only", async t => {
  const outgoing = [];
  const { call, auth, form, plan, db } = await start(t, {
    telegram: true,
    webhookSend: async (job, canSend) => {
      if (!await canSend()) return "canceled";
      outgoing.push(job);
      if (new URL(job.url).hostname === "discord.com") throw new WebhookResponseError(404);
      return 200;
    },
  });
  const { cookie, workspace } = await auth("notification-testing@example.test");
  plan(workspace, "pro");
  const record = await form(cookie, { name: "Confidential form" });
  const base = `/forms/${record.id}/integrations`;
  const post = (path, json) => call(path, { method: "POST", cookie, json });
  const providers = [
    { format: "slack", url: "https://hooks.slack.com/services/local-fixture" },
    { format: "discord", url: "https://discord.com/api/webhooks/local-fixture?wait=false&thread_id=1234567890" },
    { format: "telegram", url: "https://api.telegram.org/botLOCAL/sendMessage", chatId: "-100765432100" },
  ];
  const destinations = [];
  for (const provider of providers) {
    const saved = await post(base, provider);
    assert.equal(saved.status, 201);
    destinations.push(saved.data.destinations.at(-1));
  }

  const connection = base + "/telegram/connection";
  const issued = await post(connection);
  assert.equal(issued.status, 201);
  const token = new URL(issued.data.groupLink).searchParams.get("startgroup");
  assert.equal((await call("/telegram/webhook", {
    json: { message: { text: `/start ${token}`, from: { id: 123, is_bot: false },
      chat: { id: -100765432200, type: "supergroup", title: "Private Telegram group" } } },
    headers: { "X-Telegram-Bot-Api-Secret-Token": telegramConfig.TELEGRAM_WEBHOOK_SECRET },
  })).status, 204);
  const managed = await post(connection + "/" + issued.data.proofId);
  assert.equal(managed.status, 201);
  destinations.push(managed.data.destinations.at(-1));

  for (const destination of destinations) {
    const tests = `${base}/${destination.id}/tests`;
    const queued = await post(tests);
    assert.equal(queued.status, 202);
    const { id } = queued.data;
    const row = db.prepare("SELECT status FROM dispatch_jobs WHERE id = ?");
    await waitFor(() => row.get(id)?.status !== "queued");
    const terminal = await call(`${tests}/${id}`, { cookie });
    assert.equal(terminal.status, 200);
    const discord = destination.format === "discord";
    assert.deepEqual(terminal.data, { id, status: discord ? "failed" : "delivered", httpStatus: discord ? 404 : 200 });
  }

  assert.equal(outgoing.length, 4);
  const [slack, discord, telegram, bot] = outgoing;
  assert.match(slack.body.text, /Forms4Web test notification/);
  assert.equal(discord.body.embeds[0].title, "Forms4Web test notification");
  const discordUrl = new URL(discord.url);
  assert.equal(discordUrl.searchParams.get("wait"), "true");
  assert.equal(discordUrl.searchParams.get("thread_id"), "1234567890");
  assert.equal(telegram.body.chat_id, "-100765432100");
  assert.equal(bot.body.chat_id, "-100765432200");
  assert.match(bot.body.text, /^Forms4Web test notification\n/);
  assert.equal(bot.url, `https://api.telegram.org/bot${telegramConfig.TELEGRAM_BOT_TOKEN}/sendMessage`);
  for (const job of outgoing) {
    assert.match(JSON.stringify(job.body), /This is a Forms4Web test event/);
    assert.doesNotMatch(JSON.stringify(job.body), /Confidential form|Private Telegram group|notification-testing@example.test/);
  }
  assert.equal(db.prepare("SELECT count(*) AS count FROM submissions").get().count, 0);
  assert.equal(db.prepare("SELECT count(*) AS count FROM usage").get().count, 0);
  plan(workspace, "starter");
  assert.equal((await post(`${base}/${destinations[1].id}/tests`)).status, 409);
  const pause = await call(`${base}/${destinations[0].id}`, { method: "PATCH", cookie, json: { enabled: false } });
  assert.equal(pause.status, 200);
  assert.equal((await post(`${base}/${destinations[0].id}/tests`)).status, 409);
});

test("webhooks can deliver flat form fields with the signed submission timestamp and matching samples", async t => {
  const outbound = [];
  const { call, auth, form, plan } = await start(t, {
    webhookSend: async (job, canSend) => {
      if (!await canSend()) return "canceled";
      outbound.push(job);
    },
  });
  const { cookie, workspace } = await auth("flat-webhook@example.test");
  plan(workspace, "pro");
  const record = await form(cookie, { webhookUrl: "https://legacy.example.test/receive" });
  const base = `/forms/${record.id}/integrations`;
  const patch = (destination, json) => call(`${base}/${destination}`, { cookie, method: "PATCH", json });

  const legacy = (await call(base, { cookie })).data.destinations[0];
  assert.equal(legacy.payloadFormat, "event");
  assert.equal((await patch(legacy.id, { payloadFormat: "fields" })).data.destinations[0].payloadFormat, "fields");
  assert.equal((await call(base, { cookie, json: {
    format: "slack", url: "https://hooks.slack.com/services/mock", payloadFormat: "fields",
  } })).status, 400);
  const created = await call(base, { cookie, json: {
    format: "json", url: "https://automation.example.test/receive", payloadFormat: "fields",
  } });
  assert.equal(created.status, 201);
  const named = created.data.destinations[1];
  assert.equal(named.payloadFormat, "fields");
  assert.equal((await patch(named.id, { name: "Automation" })).data.destinations[1].payloadFormat, "fields");

  for (const target of [legacy, named]) {
    const test = await call(`${base}/${target.id}/tests`, { cookie, method: "POST" });
    assert.equal(test.status, 202);
    const sample = await waitFor(() => outbound.find(job => job.eventId === test.data.id));
    assert.deepEqual(sample.body, {
      message: "This is a Forms4Web test event.", submittedAt: sample.body.submittedAt, forms4webTest: true,
    });
    assert.ok(Number.isFinite(Date.parse(sample.body.submittedAt)));
    assert.equal(sample.signingSecret, record.webhookSigningSecret);
  }

  const fields = { message: "Customer message", tags: ["sales", "website"], submittedAt: "entered by visitor", forms4webTest: true };
  const submitted = await call("/submit", { json: { access_key: record.accessKey, ...fields } });
  assert.equal(submitted.status, 200);
  const deliveryCount = id => outbound.filter(job => job.eventId === id).length;
  const submissionId = submitted.data.submissionId;
  await waitFor(() => deliveryCount(submissionId) === 2);
  const detail = await call(`/forms/${record.id}/submissions/${submissionId}`, { cookie });
  assert.deepEqual(detail.data.submission.fields, fields);
  for (const job of outbound.filter(item => item.eventId === submissionId)) {
    assert.equal(job.signingSecret, record.webhookSigningSecret);
    assert.deepEqual(job.body, { message: fields.message, tags: fields.tags, submittedAt: detail.data.submission.createdAt });
  }

  assert.equal((await patch(named.id, { payloadFormat: "event" })).data.destinations[1].payloadFormat, "event");
  const replay = await call("/submit", { json: { access_key: record.accessKey, ...fields } });
  await waitFor(() => deliveryCount(replay.data.submissionId) === 2);
  const job = outbound.find(item => item.eventId === replay.data.submissionId && item.url.includes("automation.example.test"));
  assert.equal(job.body.event, "submission.created");
  assert.deepEqual(job.body.fields, fields);
});

test("legacy public embeds accept apikey and keep form credentials and CAPTCHA fields out of deliveries", async t => {
  const outbound = [];
  const { call, auth, form, plan } = await start(t, { webhookSend: job => outbound.push(job) });
  const { cookie, workspace } = await auth("legacy-embed@example.test");
  plan(workspace, "pro");
  const record = await form(cookie, { webhookUrl: "https://receiver.example.test/webhook" });
  const fields = { message: "Contact from an existing embed" };
  const metadata = { apikey: record.accessKey, recaptcha_response: "legacy-challenge-token" };

  const native = await call("/submit", {
    body: new URLSearchParams({ ...fields, ...metadata, "g-recaptcha-response": "current-challenge-token" }),
    headers: { Accept: "text/html" },
  });
  assert.equal(native.status, 303);
  assert.equal(native.headers.get("location"), "/api/submit/success");
  const delivery = await waitFor(() => outbound[0]);
  assert.deepEqual(delivery.body.fields, fields);
  const detail = await call(`/forms/${record.id}/submissions/${delivery.eventId}`, { cookie });
  assert.equal(detail.status, 200);
  assert.deepEqual(detail.data.submission.fields, fields);

  const rejected = await call("/submit", { json: { ...fields, ...metadata, access_key: "unknown-key" } });
  assert.equal(rejected.status, 404);
  const byPath = await call(`/submit/${record.accessKey}`, { json: { ...fields, ...metadata, access_key: "unknown-key" } });
  assert.equal(byPath.status, 200);
  assert.ok(byPath.data.submissionId);

  const protectedForm = await form(cookie, {
    captchaProvider: "recaptcha-v3", captchaSecret: "test-captcha-secret", captchaSiteKey: "test-captcha-site-key",
  });
  const missingChallenge = await call("/submit", { json: { ...fields, ...metadata, apikey: protectedForm.accessKey } });
  assert.equal(missingChallenge.status, 400);
  assert.match(missingChallenge.data.error, /Complete the CAPTCHA challenge/);
});

test("webhook tests recheck the saved destination immediately before sending and do not retry failures", async t => {
  let begin;
  let release;
  const started = new Promise(resolve => { begin = resolve; });
  const blocked = new Promise(resolve => { release = resolve; });
  t.after(release);
  const attempted = [];
  const { call, auth, form, db, plan, unpack } = await start(t, {
    webhookSend: async (job, canSend) => {
      begin();
      await blocked;
      if (!await canSend()) return "canceled";
      attempted.push(job.url);
      throw new Error("Private provider error with URL and raw response body");
    },
  });
  const { cookie, workspace } = await auth("webhook-test-race@example.test");
  plan(workspace, "starter");
  const record = await form(cookie);
  const base = `/forms/${record.id}/integrations`;
  const destination = (await call(base, { cookie, json: { format: "json", url: "https://receiver.example.test/old-path" } })).data.destinations[0];
  const patch = base + "/" + destination.id;
  const tests = patch + "/tests";
  const edited = await call(tests, { cookie, method: "POST" });
  assert.equal(edited.status, 202);
  await started;
  assert.equal((await call(patch, { cookie, method: "PATCH", json: { url: "https://receiver.example.test/new-path" } })).status, 200);
  release();
  const find = db.prepare("SELECT status, attempts, payload, finished_at FROM dispatch_jobs WHERE id = ?");
  await waitFor(() => find.get(edited.data.id).status === "canceled");
  assert.deepEqual(attempted, []);

  const failure = await call(tests, { cookie, method: "POST" });
  assert.equal(failure.status, 202);
  await waitFor(() => find.get(failure.data.id).status === "failed");
  const row = find.get(failure.data.id);
  assert.equal(row.attempts, 1);
  assert.ok(row.finished_at);
  assert.deepEqual(attempted, ["https://receiver.example.test/new-path"]);
  assert.deepEqual(unpack(row.payload), { test: { formId: record.id, destinationId: destination.id } });
  assert.deepEqual((await call(`${tests}/${failure.data.id}`, { cookie })).data, { id: failure.data.id, status: "failed" });
});

test("webhook test results keep the HTTP status or timeout while discarding provider details", async t => {
  const responses = [
    new WebhookResponseError(422),
    new DOMException("Private network details", "TimeoutError"),
    204,
  ];
  responses[0].responseBody = "Private response content";
  const { call, auth, form, db, plan, unpack } = await start(t, {
    webhookSend: async (_job, canSend) => {
      assert.equal(await canSend(), true);
      const response = responses.shift();
      if (response instanceof Error) throw response;
      return response;
    },
  });
  const { cookie, workspace } = await auth("webhook-test-result@example.test");
  plan(workspace, "pro");
  const record = await form(cookie, { webhookUrl: "https://receiver.example.test/private-destination" });
  const tests = `/forms/${record.id}/integrations/legacy/tests`;
  const outcomes = [
    { status: "failed", httpStatus: 422 },
    { status: "failed", timedOut: true },
    { status: "delivered", httpStatus: 204 },
  ];
  const job = db.prepare("SELECT attempts, status, payload FROM dispatch_jobs WHERE id = ?");
  for (const { status, ...diagnostics } of outcomes) {
    const started = await call(tests, { cookie, method: "POST" });
    assert.equal(started.status, 202);
    const { id } = started.data;
    const result = await waitFor(() => {
      const row = job.get(id);
      return row?.status === status && row;
    });
    assert.equal(result.attempts, 1);
    assert.deepEqual(unpack(result.payload), { test: { formId: record.id, destinationId: "legacy", ...diagnostics } });
    const response = await call(`${tests}/${id}`, { cookie });
    assert.equal(response.status, 200);
    assert.deepEqual(response.data, { id, status, ...diagnostics });
  }
  assert.equal(db.prepare("SELECT count(*) AS count FROM submissions").get().count, 0);
});

test("named JSON webhook headers remain encrypted, apply to both event types and never transfer to a different URL", async t => {
  const outgoing = [];
  const { call, auth, form, db, unpack, plan } = await start(t, {
    webhookSend: async (job, canSend) => {
      if (!await canSend()) return "canceled";
      outgoing.push(job);
    },
  });
  const { cookie, workspace } = await auth("headers-owner@example.test");
  plan(workspace, "pro");
  const record = await form(cookie, { webhookUrl: "https://legacy.example.test/hook" });
  const base = `/forms/${record.id}/integrations`;
  const url = "https://receiver.example.test/first";
  const nextUrl = "https://receiver.example.test/second";
  const add = headers => call(base, { cookie, json: { format: "json", url, headers } });
  for (const name of ["Host", "Content-Type", "Content-Length", "Transfer-Encoding", "Cookie", "Proxy-Authorization",
    "X-Forwarded-For", "X-Forms4Web-Event-ID", "X-Forms4Web-Signature", "X-Injected\nOther"]) {
    assert.equal((await add([{ name, value: "fixture-value" }])).status, 400, name);
  }
  assert.equal((await add([{ name: "X-Key", value: "one" }, { name: "x-key", value: "two" }])).status, 400);
  assert.equal((await add([{ name: "Authorization", value: "fixture\r\nX-Injected: yes" }])).status, 400);
  assert.equal((await add([{ name: "Authorization" }])).status, 400);
  assert.equal((await call(base, { cookie, json: { format: "slack", url: "https://hooks.slack.com/services/example", headers: [] } })).status, 400);
  assert.equal((await call(base + "/legacy", { cookie, method: "PATCH", json: { headers: [] } })).status, 400);

  const created = await add([{ name: "X-Account", value: "test-account" }, { name: "Authorization", value: "Bearer fixture-token" }]);
  assert.equal(created.status, 201);
  const target = created.data.destinations.find(destination => destination.id !== "legacy");
  assert.deepEqual(target.headerNames, ["authorization", "x-account"]);
  assert.ok(!JSON.stringify(created.data).includes("fixture-token"));
  assert.ok(!JSON.stringify(created.data).includes("test-account"));
  const stored = () => db.prepare("SELECT version, destination FROM form_webhook_destinations WHERE id = ?").get(target.id);
  const realHeaders = [["authorization", "Bearer fixture-token"], ["x-account", "test-account"]];
  assert.match(stored().destination, /^v1:/);
  assert.ok(!stored().destination.includes("fixture-token"));
  assert.deepEqual(unpack(stored().destination).headers, realHeaders);

  const route = `${base}/${target.id}`;
  const patch = json => call(route, { cookie, method: "PATCH", json });
  const initialVersion = stored().version;
  assert.equal((await patch({ name: "Same endpoint", headers: [{ name: "x-account" }, { name: "authorization" }] })).status, 200);
  assert.equal(stored().version, initialVersion);
  assert.equal((await patch({ url: nextUrl, headers: [{ name: "authorization" }] })).status, 400);
  assert.equal(unpack(stored().destination).url, url);

  const test = await call(route + "/tests", { cookie, method: "POST" });
  assert.equal(test.status, 202);
  assert.equal((await call("/submit", { json: { access_key: record.accessKey, message: "Real fixture data" } })).status, 200);
  await waitFor(() => outgoing.length === 3);
  const addressed = outgoing.filter(job => job.url === url);
  assert.deepEqual(addressed.map(job => job.body.event), ["webhook.test", "submission.created"]);
  assert.deepEqual(addressed.map(job => job.headers), [realHeaders, realHeaders]);
  assert.equal(outgoing.find(job => job.url !== url).headers, undefined);

  assert.equal((await patch({ headers: [{ name: "authorization", value: "Bearer rotated-fixture" }] })).status, 200);
  assert.equal(stored().version, initialVersion + 1);
  assert.deepEqual(unpack(stored().destination).headers, [["authorization", "Bearer rotated-fixture"]]);
  const moved = await patch({ url: nextUrl });
  assert.equal(moved.status, 200);
  assert.equal(stored().version, initialVersion + 2);
  assert.equal(unpack(stored().destination).headers, undefined);
  assert.equal(moved.data.destinations.find(destination => destination.id === target.id).headerNames, undefined);
  assert.equal((await call(route + "/tests", { cookie, method: "POST" })).status, 202);
  await waitFor(() => outgoing.length === 4);
  assert.equal(outgoing[3].url, nextUrl);
  assert.equal(outgoing[3].headers, undefined);
});

test("custom webhook values require encrypted storage", async t => {
  const { call, auth, form, plan } = await start(t, { encryptedStorage: false, webhookSend: () => assert.fail("The test does not send webhooks") });
  const { cookie, workspace } = await auth("encryption-owner@example.test");
  plan(workspace, "starter");
  const record = await form(cookie);
  const base = `/forms/${record.id}/integrations`;
  const endpoint = { format: "json", url: "https://receiver.example.test/hook" };
  const headers = [{ name: "Authorization", value: "fixture" }];
  assert.equal((await call(base, { cookie, json: { ...endpoint, headers } })).status, 503);
  const saved = await call(base, { cookie, json: { ...endpoint, headers: [] } });
  assert.equal(saved.status, 201);
  assert.equal(saved.data.customHeaders, false);
  const destinationPath = `${base}/${saved.data.destinations[0].id}`;
  assert.equal((await call(destinationPath, { cookie, method: "PATCH", json: { headers } })).status, 503);
  assert.equal((await call(destinationPath, { cookie, method: "PATCH", json: { headers: [] } })).status, 200);
});

test("Slack notifications keep field order and an accessible fallback within provider limits", async t => {
  const outgoing = [];
  const { call, auth, form, plan } = await start(t, { webhookSend: job => outgoing.push(job.body) });
  const { cookie, workspace } = await auth("slack-layout@example.test");
  plan(workspace, "starter");
  const record = await form(cookie, { name: "Intake <#C123ABC>" });
  const target = await call(`/forms/${record.id}/integrations`, {
    cookie, json: { format: "slack", url: "https://hooks.slack.com/services/mock" },
  });
  assert.equal(target.status, 201);

  const submit = fields => call("/submit", { json: { access_key: record.accessKey, ...fields } });
  const numbered = Object.fromEntries(Array.from({ length: 14 }, (_, index) => ["Field " + index, "Value " + index]));
  assert.equal((await submit({ ...numbered, "Visit <#C123ABC>": "<!here> & *details*" })).status, 200);
  await waitFor(() => outgoing.length === 1);
  const normal = outgoing[0];
  const [heading, ...sections] = normal.blocks;
  assert.deepEqual(heading, { type: "header", text: { type: "plain_text", text: "🔔 New submission for Intake &lt;#C123ABC&gt;" } });
  assert.deepEqual(sections.map(block => block.fields.length), [10, 5]);
  const displayed = sections.flatMap(block => block.fields);
  assert.deepEqual(displayed.map(field => field.type), Array(15).fill("plain_text"));
  assert.deepEqual(displayed.map(field => field.text), [
    ...Object.entries(numbered).map(([key, value]) => key + ": " + value),
    "Visit &lt;#C123ABC&gt;: &lt;!here&gt; &amp; *details*",
  ]);
  assert.equal(normal.text, [heading.text.text, ...displayed.map(field => field.text)].join("\n"));
  assert.equal(normal.mrkdwn, false);
  assert.equal(normal.link_names, undefined);

  assert.equal((await submit({
    Name: "Mira", First: "😀&<".repeat(1200), Second: "🙂".repeat(2300), Tail: "Hidden overflow",
  })).status, 200);
  await waitFor(() => outgoing.length === 2);
  const long = outgoing[1];
  const [longHeading, ...longSections] = long.blocks;
  const overflow = longSections.pop();
  const lines = longSections.flatMap(block => block.fields).map(field => field.text);
  assert.equal(lines[0], "Name: Mira");
  assert.match(lines[1], /^First: 😀&amp;&lt;/);
  assert.match(lines[1], /…$/);
  assert.match(lines[2], /^Second: 🙂/);
  assert.ok(lines.every(line => line.length <= 2000 && line.isWellFormed()));
  assert.match(overflow.text.text, /Open the submission in Forms4Web/);
  assert.equal(long.text, [longHeading.text.text, ...lines, overflow.text.text].join("\n"));
  assert.ok(long.text.length <= 4000 && long.text.isWellFormed());
  assert.ok(long.blocks.length <= 50);
  assert.doesNotMatch(long.text, /Hidden overflow/);
});

test("Discord embeds bound field and total length and direct users to the inbox for oversized responses", async t => {
  const outgoing = [];
  const { call, auth, form, plan } = await start(t, { webhookSend: job => outgoing.push(job.body) });
  const { cookie, workspace } = await auth("discord-embed@example.test");
  plan(workspace, "starter");
  const record = await form(cookie);
  const target = await call(`/forms/${record.id}/integrations`, {
    cookie, json: { format: "discord", url: "https://discord.com/api/webhooks/mock" },
  });
  assert.equal(target.status, 201);

  const submit = fields => call("/submit", { json: { access_key: record.accessKey, ...fields } });
  const numberedFields = (count, value) => Object.fromEntries(Array.from({ length: count }, (_, index) => ["Field " + index, value]));
  assert.equal((await submit(numberedFields(30, ""))).status, 200);
  assert.equal((await submit(numberedFields(8, "😀".repeat(600)))).status, 200);
  await waitFor(() => outgoing.length === 2);
  assert.equal(outgoing[0].embeds[0].fields.length, 25);
  assert.equal(outgoing[0].embeds[0].fields[0].value, "—");
  assert.match(outgoing[1].embeds[0].fields[0].value, /…$/);
  for (const body of outgoing) {
    assert.deepEqual(body.allowed_mentions, { parse: [] });
    const [embed] = body.embeds;
    assert.ok(embed.title.length <= 256);
    assert.match(embed.footer.text, /full response/);
    let characters = embed.title.length + embed.footer.text.length;
    for (const { name, value } of embed.fields) {
      assert.ok(name.length <= 256);
      assert.ok(value.length <= 1024);
      assert.ok(value.isWellFormed());
      characters += name.length + value.length;
    }
    assert.ok(characters <= 6000);
  }
});

test("the Forms4Web bot connects only to the first verified Telegram chat for the form and manager", async t => {
  const outgoing = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const customUrl = "https://api.telegram.org/botCUSTOM/sendMessage";
  const { call, auth, form, db, plan, unpack } = await start(t, {
    telegram: true,
    webhookSend: async job => {
      outgoing.push(job);
      if (job.url === customUrl) await gate;
    },
  });
  const { cookie, workspace } = await auth("managed-telegram@example.test");
  const record = await form(cookie);
  const path = `/forms/${record.id}/integrations`;
  const connection = path + "/telegram/connection";
  const request = (endpoint, options = {}) => call(endpoint, { cookie, method: "POST", ...options });

  assert.equal((await request(connection, { cookie: undefined })).status, 401);
  assert.equal((await request(connection)).status, 403);
  plan(workspace, "pro");
  const otherForm = await form(cookie);
  const other = await auth("unrelated-telegram@example.test");
  assert.equal((await request(connection, { cookie: other.cookie })).status, 404);
  assert.equal((await request(connection, { source: "https://other.example.test" })).status, 403);
  assert.equal((await request(path, { json: { format: "telegram", managed: true, chatId: "-123456789" } })).status, 400);
  assert.equal((await request(connection + "/" + randomUUID(), { json: { chatId: "-123456789" } })).status, 409);

  const issue = async () => {
    const issued = await request(connection);
    assert.equal(issued.status, 201);
    const { proofId, privateLink, groupLink, expiresAt } = issued.data;
    const token = new URL(privateLink).searchParams.get("start");
    assert.equal(new URL(groupLink).searchParams.get("startgroup"), token);
    assert.equal(new URL(privateLink).pathname, "/forms4webtestbot");
    assert.match(token, /^f4w_[\w-]{43}$/);
    assert.ok(expiresAt > Date.now() && expiresAt <= Date.now() + 600_000);
    assert.ok(!JSON.stringify(issued.data).includes(telegramConfig.TELEGRAM_BOT_TOKEN));
    assert.notEqual(db.prepare("SELECT token_digest FROM telegram_connection_proofs WHERE proof_id = ?").get(proofId).token_digest, token);
    return { token, proofId, endpoint: connection + "/" + proofId };
  };
  const prove = (token, { secret = telegramConfig.TELEGRAM_WEBHOOK_SECRET, chatId = -100123456789, type = "supergroup", text } = {}) =>
    call("/telegram/webhook", {
      json: { message: {
        text: text ?? `/start@Forms4WebTestBot ${token}`,
        from: { id: 123456789, is_bot: false },
        chat: { id: chatId, type, title: "Triage team", first_name: "Taylor" },
      } },
      headers: { "X-Telegram-Bot-Api-Secret-Token": secret },
    });

  const replaced = await issue();
  const expired = await issue();
  db.prepare("UPDATE telegram_connection_proofs SET expires_at = ? WHERE proof_id = ?").run(Date.now() - 1, expired.proofId);
  assert.equal((await prove(expired.token)).status, 204);
  assert.equal((await request(expired.endpoint)).status, 409);
  const proof = await issue();
  assert.equal((await prove(replaced.token)).status, 204);
  assert.equal((await prove(proof.token, { secret: "incorrect" })).status, 403);
  assert.equal((await prove(proof.token, { text: `/start@other_bot ${proof.token}` })).status, 204);
  assert.deepEqual((await call(proof.endpoint, { cookie })).data, { chat: null });
  assert.equal((await request(proof.endpoint)).status, 409);
  assert.equal((await prove(proof.token)).status, 204);
  assert.equal((await prove(proof.token, { chatId: -123999 })).status, 204);
  assert.deepEqual((await call(proof.endpoint, { cookie })).data.chat, { type: "supergroup", title: "Triage team" });
  assert.equal((await request(`/forms/${otherForm.id}/integrations/telegram/connection/${proof.proofId}`)).status, 409);
  assert.equal((await call(proof.endpoint, { cookie: other.cookie })).status, 404);
  db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'member')").run(workspace, other.userId);
  assert.equal((await request("/workspace/switch", { cookie: other.cookie, json: { id: workspace } })).status, 200);
  assert.equal((await request(connection, { cookie: other.cookie })).status, 403);
  db.prepare("INSERT INTO form_editor_grants (workspace, user_id) VALUES (?, ?)").run(workspace, other.userId);
  assert.equal((await call(proof.endpoint, { cookie: other.cookie })).status, 404);
  assert.equal((await request(proof.endpoint, { cookie: other.cookie })).status, 409);

  plan(workspace, "free");
  assert.equal((await request(proof.endpoint)).status, 403);
  plan(workspace, "pro");
  const saved = await request(proof.endpoint, { json: { chatId: "-444555666" } });
  assert.equal(saved.status, 201);
  assert.equal(saved.data.managedTelegram, true);
  const destination = saved.data.destinations[0];
  assert.deepEqual(destination, {
    id: destination.id, name: "Triage team", format: "telegram", hostname: "api.telegram.org",
    enabled: true, active: true, managed: true, available: true, chatTitle: "Triage team", chatType: "supergroup",
  });
  assert.equal((await request(proof.endpoint)).status, 409);
  assert.equal((await prove(proof.token)).status, 204);
  assert.equal((await call(proof.endpoint, { cookie })).status, 404);
  const stored = unpack(db.prepare("SELECT destination FROM form_webhook_destinations WHERE id = ?").get(destination.id).destination);
  assert.equal(stored.url, undefined);
  assert.equal(stored.chatId, "-100123456789");
  assert.equal((await request(path + "/" + destination.id, { method: "PATCH", json: { chatId: "-444555666" } })).status, 400);

  const submit = async (message, target = record) => {
    const response = await call("/submit", { json: { access_key: target.accessKey, message } });
    assert.equal(response.status, 200);
    return response.data.submissionId;
  };
  const patch = json => request(path + "/" + destination.id, { method: "PATCH", json });
  const webhookJobs = db.prepare("SELECT payload, status FROM dispatch_jobs WHERE submission_id = ? AND kind = 'webhook'");
  let submitted;
  try {
    const custom = await request(`/forms/${otherForm.id}/integrations`, {
      json: { format: "telegram", url: customUrl, chatId: "-111222333" },
    });
    assert.equal(custom.status, 201);
    await submit("Hold the webhook lane", otherForm);
    await waitFor(() => outgoing.length === 1);
    const queued = await submit("Queued before pause");
    assert.equal((await patch({ name: "Operations chat", enabled: false })).status, 200);
    const paused = await submit("While paused");
    assert.equal(webhookJobs.all(paused).length, 0);
    assert.equal((await patch({ enabled: true })).status, 200);
    submitted = await submit("After resuming");
    release();
    await waitFor(() => webhookJobs.get(queued)?.status === "skipped");
    await waitFor(() => outgoing.length === 2);
  } finally {
    release();
  }
  assert.equal(outgoing[0].url, customUrl);
  assert.equal(outgoing[0].body.chat_id, "-111222333");
  assert.equal(outgoing[1].url, "https://api.telegram.org/bot" + telegramConfig.TELEGRAM_BOT_TOKEN + "/sendMessage");
  assert.equal(outgoing[1].body.chat_id, "-100123456789");
  assert.match(outgoing[1].body.text, /After resuming/);
  const jobs = webhookJobs.all(submitted);
  assert.equal(jobs.length, 1);
  assert.equal(unpack(jobs[0].payload).url, undefined);
  assert.ok(!JSON.stringify(unpack(jobs[0].payload)).includes(telegramConfig.TELEGRAM_BOT_TOKEN));

  const privateProof = await issue();
  assert.equal((await prove(privateProof.token, { chatId: 123456789, type: "private", text: "/start " + privateProof.token })).status, 204);
  plan(workspace, "starter");
  assert.equal((await request(privateProof.endpoint)).status, 409);
  plan(workspace, "pro");
  const privateChat = await request(privateProof.endpoint);
  assert.equal(privateChat.status, 201);
  assert.equal(privateChat.data.destinations[1].chatType, "private");
});

test("changing a managed Telegram chat preserves its slot and never reroutes previously queued submissions", async t => {
  const outgoing = [];
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const { call, auth, form, db, plan } = await start(t, { telegram: true, webhookSend: async job => {
    outgoing.push(job);
    await gate;
  } });
  try {
    const { cookie, workspace } = await auth("change-chat@example.test");
    plan(workspace, "starter");
    const record = await form(cookie);
    const otherForm = await form(cookie);
    const path = `/forms/${record.id}/integrations`;
    const connectionPath = path + "/telegram/connection";
    const post = (path, json) => call(path, { cookie, method: "POST", json });
    const createProof = async (path, chatId, chatTitle) => {
      const issued = await post(path);
      assert.equal(issued.status, 201);
      const token = new URL(issued.data.groupLink).searchParams.get("startgroup");
      const proved = await call("/telegram/webhook", {
        headers: { "X-Telegram-Bot-Api-Secret-Token": telegramConfig.TELEGRAM_WEBHOOK_SECRET },
        json: { message: {
          text: "/start " + token,
          from: { id: 123456789, is_bot: false },
          chat: { id: chatId, type: "supergroup", title: chatTitle },
        } },
      });
      assert.equal(proved.status, 204);
      return { url: path + "/" + issued.data.proofId, id: issued.data.proofId };
    };
    const original = await createProof(connectionPath, -100123456700, "First chat");
    const connected = await post(original.url);
    assert.equal(connected.status, 201);
    const { id: destinationId } = connected.data.destinations[0];
    const destinationPath = path + "/" + destinationId;
    const changePath = destinationPath + "/telegram/connection";
    const patch = json => call(destinationPath, { cookie, method: "PATCH", json });
    assert.equal((await post(connectionPath)).status, 409);
    assert.equal((await post(`/forms/${otherForm.id}/integrations/${destinationId}/telegram/connection`)).status, 404);

    const stale = await createProof(changePath, -100123456701, "Stale chat");
    assert.equal((await call(connectionPath + "/" + stale.id, { cookie })).status, 404);
    const storageId = db.prepare("SELECT proof_id FROM telegram_connection_proofs WHERE form_id = ?").get(record.id).proof_id;
    assert.notEqual(storageId, stale.id);
    assert.equal((await call(connectionPath + "/" + storageId, { cookie })).status, 404);
    assert.equal((await patch({ name: "Team alerts", enabled: false })).status, 200);
    assert.equal((await call(stale.url, { cookie })).status, 404);
    assert.equal((await post(stale.url)).status, 409);

    const paused = await createProof(changePath, -100123456702, "Replacement while paused");
    assert.equal((await post(paused.url, { chatId: "-444555666" })).status, 200);
    const current = (await call(path, { cookie })).data;
    assert.equal(current.used, 1);
    assert.deepEqual(current.destinations[0], {
      id: destinationId, name: "Team alerts", format: "telegram", hostname: "api.telegram.org",
      enabled: false, active: false, managed: true, available: true, chatTitle: "Replacement while paused", chatType: "supergroup",
    });
    assert.equal((await patch({ enabled: true })).status, 200);
    const submit = async message => {
      const result = await call("/submit", { json: { access_key: record.accessKey, message } });
      assert.equal(result.status, 200);
      return result.data.submissionId;
    };
    await submit("Delivery already started");
    await waitFor(() => outgoing.length === 1);
    const queued = await submit("Queued for the prior chat");
    const replacement = await createProof(changePath, -100123456703, "New chat");
    assert.deepEqual((await call(replacement.url, { cookie })).data.chat, { type: "supergroup", title: "New chat" });
    const retries = await Promise.all([post(replacement.url), post(replacement.url)]);
    assert.deepEqual(retries.map(result => result.status).sort(), [200, 409]);
    const latest = (await call(path, { cookie })).data;
    assert.equal(latest.used, 1);
    assert.equal(latest.destinations[0].id, destinationId);
    assert.equal(latest.destinations[0].enabled, true);
    assert.equal(latest.destinations[0].chatTitle, "New chat");
    await submit("Approved for the new chat");
    release();
    const job = db.prepare("SELECT status FROM dispatch_jobs WHERE kind = 'webhook' AND submission_id = ?");
    await waitFor(() => job.get(queued)?.status === "skipped");
    await waitFor(() => outgoing.length === 2);
    assert.deepEqual(outgoing.map(item => item.body.chat_id), ["-100123456702", "-100123456703"]);
    assert.match(outgoing[1].body.text, /Approved for the new chat/);
  } finally {
    release();
  }
});

test("the queue skips changed and over-limit targets without delaying inbound email", async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const delivered = [];
  const { call, auth, form, db, plan } = await start(t, { webhookSend: async job => {
    delivered.push(job.url);
    await gate;
  } });
  try {
    const { cookie, workspace } = await auth("queue@example.test");
    plan(workspace, "pro");
    const record = await form(cookie);
    const path = `/forms/${record.id}/integrations`;
    for (const name of ["First", "Second", "Third"]) {
      const created = await call(path, { cookie, json: { name, url: `https://receiver.example.test/${name}`, format: "json" } });
      assert.equal(created.status, 201);
    }
    const second = (await call(path, { cookie })).data.destinations[1];
    const submitted = await call("/submit", { json: { access_key: record.accessKey, message: "Queued" } });
    assert.equal(submitted.status, 200);
    await waitFor(() => delivered.length === 1);
    await waitFor(() => db.prepare("SELECT delivery_status FROM submissions WHERE id = ?").get(submitted.data.submissionId).delivery_status === "captured");
    assert.equal((await call(`${path}/${second.id}`, { method: "PATCH", cookie, json: { url: "https://new.example.test/changed" } })).status, 200);
    plan(workspace, "starter");
    release();
    await waitFor(() => db.prepare("SELECT count(*) AS count FROM dispatch_jobs WHERE submission_id = ? AND kind = 'webhook' AND status = 'skipped'").get(submitted.data.submissionId).count === 2);
    assert.deepEqual(delivered, ["https://receiver.example.test/First"]);
    assert.deepEqual((await call(path, { cookie })).data.destinations.map(item => item.active), [true, false, false]);
    assert.equal((await call(`${path}/${second.id}`, { method: "DELETE", cookie })).status, 200);
  } finally {
    release();
  }
});

test("a pause and resume also cancel a webhook waiting to start its outbound request", async t => {
  let release;
  const waiting = new Promise(resolve => { release = resolve; });
  const outgoing = [];
  let started = 0;
  const { call, auth, form, db, plan } = await start(t, { webhookSend: async (job, canSend) => {
    if (++started === 1) await waiting;
    if (!await canSend()) return "canceled";
    outgoing.push(job.body.fields.message);
    return 200;
  } });
  try {
    const { cookie, workspace } = await auth("pause-before-request@example.test");
    plan(workspace, "pro");
    const record = await form(cookie);
    const path = `/forms/${record.id}/integrations`;
    const created = await call(path, { cookie, json: { format: "json", url: "https://receiver.example.test/queue" } });
    assert.equal(created.status, 201);
    const { id } = created.data.destinations[0];
    const submit = message => call("/submit", { json: { access_key: record.accessKey, message } });
    const first = await submit("Waiting to send");
    assert.equal(first.status, 200);
    await waitFor(() => started === 1);
    for (const enabled of [false, true]) {
      assert.equal((await call(`${path}/${id}`, { method: "PATCH", cookie, json: { enabled } })).status, 200);
    }
    const second = await submit("Accepted after resuming");
    assert.equal(second.status, 200);
    release();
    const status = db.prepare("SELECT status FROM dispatch_jobs WHERE submission_id = ? AND kind = 'webhook'");
    await waitFor(() => status.get(second.data.submissionId)?.status === "delivered");
    assert.equal(status.get(first.data.submissionId).status, "canceled");
    assert.deepEqual(outgoing, ["Accepted after resuming"]);
  } finally {
    release();
  }
});

test("pausing preserves destinations and resuming delivers only new submissions", async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const outgoing = [];
  const firstUrl = "https://receiver.example.test/first";
  const legacyUrl = "https://receiver.example.test/legacy";
  const slackUrl = "https://hooks.slack.com/services/mock";
  const { call, auth, form, db, pack, unpack, plan } = await start(t, { webhookSend: async job => {
    outgoing.push(job);
    if (job.url === firstUrl) await gate;
  } });
  try {
    const { cookie, workspace } = await auth("pause-integrations@example.test");
    const outsider = await auth("another-pause-workspace@example.test");
    plan(workspace, "pro");
    const blocker = await form(cookie, { webhookUrl: firstUrl });
    const record = await form(cookie, { webhookUrl: legacyUrl });
    const path = `/forms/${record.id}/integrations`;
    const setup = await call(path, { cookie, json: { format: "slack", url: slackUrl } });
    assert.equal(setup.status, 201);
    const managedId = setup.data.destinations[1].id;
    const storage = db.prepare("SELECT destination FROM form_webhook_destinations WHERE id = ?").get(managedId);
    const { enabled: _enabled, ...existingSettings } = unpack(storage.destination);
    db.prepare("UPDATE form_webhook_destinations SET destination = ? WHERE id = ?").run(pack(existingSettings), managedId);
    const list = async () => (await call(path, { cookie })).data;
    const saved = await list();
    assert.deepEqual(saved.destinations.map(({ enabled, active }) => [enabled, active]), [[true, true], [true, true]]);
    const submit = async (target, message) => {
      const response = await call("/submit", { json: { access_key: target.accessKey, message } });
      assert.equal(response.status, 200);
      assert.ok(response.data.submissionId);
      return response.data.submissionId;
    };

    await submit(blocker, "Hold the webhook delivery lane");
    await waitFor(() => outgoing.length === 1);
    const queuedId = await submit(record, "Queued before pausing");
    const oldFormatId = await submit(record, "Queued with an older payload format");
    const oldJob = db.prepare("SELECT id FROM dispatch_jobs WHERE submission_id = ? AND kind = 'webhook' ORDER BY rowid LIMIT 1").get(oldFormatId);
    db.prepare("UPDATE dispatch_jobs SET payload = ? WHERE id = ?").run(pack({
      url: legacyUrl, signingSecret: record.webhookSigningSecret, body: { event: "submission.created" },
    }), oldJob.id);

    const update = (destinationId, json, actor = cookie) => call(`${path}/${destinationId}`, { method: "PATCH", cookie: actor, json });
    assert.equal((await update(managedId, { enabled: false }, outsider.cookie)).status, 404);
    assert.equal((await update("legacy", { enabled: false })).status, 200);
    assert.equal((await update(managedId, { enabled: false })).status, 200);
    assert.equal((await update(managedId, { name: "Team channel" })).status, 200);
    const paused = await list();
    assert.equal(paused.used, saved.used);
    assert.deepEqual(paused.destinations.map(({ enabled, active }) => [enabled, active]), [[false, false], [false, false]]);
    assert.deepEqual(paused.destinations.map(item => item.hostname), saved.destinations.map(item => item.hostname));
    const pausedId = await submit(record, "Accepted while paused");
    const jobCount = db.prepare("SELECT count(*) AS count FROM dispatch_jobs WHERE submission_id = ? AND kind = 'webhook'");
    assert.equal(jobCount.get(pausedId).count, 0);

    assert.equal((await update("legacy", { enabled: true })).status, 200);
    assert.equal((await update(managedId, { enabled: true })).status, 200);
    assert.deepEqual((await list()).destinations.map(({ enabled, active }) => [enabled, active]), [[true, true], [true, true]]);
    await submit(record, "Accepted after resuming");
    release();
    const skipped = db.prepare("SELECT count(*) AS count FROM dispatch_jobs WHERE submission_id IN (?, ?) AND kind = 'webhook' AND status = 'skipped'");
    await waitFor(() => skipped.get(queuedId, oldFormatId).count === 4);
    await waitFor(() => outgoing.length === 3);
    assert.deepEqual(outgoing.map(job => job.url), [firstUrl, legacyUrl, slackUrl]);
    assert.equal(outgoing[1].body.fields.message, "Accepted after resuming");
    assert.match(outgoing[2].body.text, /Accepted after resuming/);
  } finally {
    release();
  }
});

test("marking spam cancels pending delivery and restoring it does not replay the queue", async t => {
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  const outgoing = [];
  const { call, auth, form, db, plan } = await start(t, { webhookSend: async job => {
    outgoing.push(job.url);
    await gate;
  } });
  try {
    const { cookie, workspace } = await auth("spam-queue@example.test");
    plan(workspace, "pro");
    const record = await form(cookie);
    for (const name of ["first", "second"]) {
      const configured = await call(`/forms/${record.id}/integrations`, {
        cookie, json: { name, format: "json", url: `https://receiver.example.test/${name}` },
      });
      assert.equal(configured.status, 201);
    }
    const submitted = await call("/submit", { json: { access_key: record.accessKey, message: "Check the moderation queue" } });
    const submissionId = submitted.data.submissionId;
    assert.ok(submissionId);
    await waitFor(() => outgoing.length === 1);

    const details = `/forms/${record.id}/submissions/${submissionId}`;
    const moved = await call(details, { cookie, method: "PATCH", json: { folder: "spam" } });
    assert.equal(moved.status, 200);
    assert.ok(moved.data.submission.spamAt);
    assert.deepEqual(moved.data.submission.deliveries.map(item => item.status), ["canceled", "canceled"]);
    const restored = await call(details, { cookie, method: "PATCH", json: { folder: "inbox" } });
    assert.equal(restored.status, 200);
    assert.equal(restored.data.submission.spamAt, null);

    release();
    const delivered = db.prepare("SELECT id FROM dispatch_jobs WHERE submission_id = ? AND kind = 'webhook' AND status = 'delivered'");
    await waitFor(() => delivered.get(submissionId));
    const canceled = db.prepare("SELECT finished_at AS finished, attempts FROM dispatch_jobs WHERE submission_id = ? AND kind = 'webhook' AND status = 'canceled'").get(submissionId);
    assert.ok(canceled.finished);
    assert.equal(canceled.attempts, 0);
    assert.deepEqual(outgoing, ["https://receiver.example.test/first"]);
  } finally {
    release();
  }
});

test("a quarantined entry too old for inbox retention stays in spam", async t => {
  const { call, auth, form, db, plan } = await start(t, { webhookSend: () => assert.fail("unexpected delivery") });
  const { cookie, workspace } = await auth("spam-retention@example.test");
  plan(workspace, "pro");
  const record = await form(cookie, { retentionDays: 7 });
  const submitted = await call("/submit", { json: { access_key: record.accessKey, message: "A flagged entry", botcheck: "filled" } });
  assert.equal(submitted.status, 200);
  const match = db.prepare("SELECT id FROM submissions WHERE form_id = ? AND delivery_status = 'quarantined'").get(record.id);
  assert.ok(match);
  const pastDate = new Date(Date.now() - 10 * 86_400_000).toISOString();
  db.prepare("UPDATE submissions SET created_at = ?, spam_at = ? WHERE id = ?").run(pastDate, pastDate, match.id);

  const base = `/forms/${record.id}/submissions`;
  const result = await call(`${base}/${match.id}`, { method: "PATCH", cookie, json: { folder: "inbox" } });
  assert.equal(result.status, 409);
  assert.match(result.data.error, /older than the form's inbox retention window/);
  assert.equal((await call(`${base}?folder=spam`, { cookie })).data.submissions[0].id, match.id);
  assert.equal((await call(base, { cookie })).data.total, 0);
});

test("a pending or connected Google Sheets integration shares the same capacity", async t => {
  const { call, auth, form, db, plan } = await start(t, { googleSheets: true, webhookSend: () => assert.fail("unexpected delivery") });
  const { cookie, workspace } = await auth("sheets@example.test");
  plan(workspace, "starter");
  const record = await form(cookie);
  const path = `/forms/${record.id}/integrations`;
  const oauth = `/forms/${record.id}/google-sheets/authorize`;
  const authorization = await call(oauth, { method: "POST", cookie });
  assert.equal(authorization.status, 200);
  assert.equal((await call(path, { cookie })).data.used, 1);
  assert.equal((await call(`/forms/${record.id}/google-sheets`, { cookie })).data.pending, true);
  const json = { format: "json", url: "https://receiver.example.test/hook" };
  assert.equal((await call(path, { cookie, json })).status, 409);
  assert.equal((await call(`/forms/${record.id}`, { method: "PATCH", cookie, json: { webhookUrl: json.url } })).status, 409);
  const state = new URL(authorization.data.url).searchParams.get("state");
  assert.equal((await call(`/google-sheets/callback?error=access_denied&state=${state}`, { cookie })).status, 303);
  const created = await call(path, { cookie, json });
  assert.equal(created.status, 201);
  assert.equal((await call(oauth, { method: "POST", cookie })).status, 409);
  assert.equal(db.prepare("SELECT count(*) AS count FROM google_sheets_oauth_states").get().count, 0);
  assert.equal((await call(`${path}/${created.data.destinations[0].id}`, { method: "DELETE", cookie })).status, 200);
  db.prepare(`
    INSERT INTO google_sheets_connections (id, form_id, spreadsheet_id, credentials, created_at, next_row, grid_rows)
    VALUES (?, ?, ?, ?, ?, 1, 1000)
  `).run("managed-sheets-id", record.id, "test-spreadsheet-id", "{}", new Date().toISOString());
  assert.equal((await call(path, { cookie })).data.used, 1);
  assert.equal((await call(path, { cookie, json })).status, 409);
});
