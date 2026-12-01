import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import pg from "pg";
import { day, loadConfig } from "../src/config.js";
import { openPostgresStore } from "../src/runtime-store.js";
import { createSmtpUsage } from "../src/smtp-usage.js";
import { createApp, createRuntime } from "../src/server.js";
import { createSubmissionApiThrottle } from "../src/submission-api-throttle.js";

const testDatabaseUrl = process.env.FORMS4WEB_TEST_DATABASE_URL;
const appOrigin = "http://127.0.0.1:4173";

async function waitFor(read) {
  for (let attempt = 0; attempt < 100; attempt++) {
    const result = await read();
    if (result) return result;
    await delay(50);
  }
  assert.fail("Timed out waiting for the PostgreSQL pipeline");
}

test("PostgreSQL replicas share admission, analytics, delivery, and retention", {
  skip: !testDatabaseUrl && "Set FORMS4WEB_TEST_DATABASE_URL to a disposable PostgreSQL database",
  timeout: 20_000,
}, async t => {
  const schema = "forms4web_pipeline_" + randomBytes(12).toString("hex");
  const admin = new pg.Client({ connectionString: testDatabaseUrl, connectionTimeoutMillis: 5000 });
  const servers = [];
  const runtimes = [];
  await admin.connect();
  t.after(async () => {
    try {
      await Promise.all(servers.map(async server => {
        const closed = once(server, "close");
        server.close();
        server.closeAllConnections();
        await closed;
      }));
      await Promise.all(runtimes.map(runtime => runtime.stop()));
    } finally {
      try {
        await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      } finally {
        await admin.end();
      }
    }
  });
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const database = new URL(testDatabaseUrl);
  database.searchParams.set("options", "-c search_path=" + schema);
  const telegramWebhookSecret = randomBytes(32).toString("base64url");
  const apiConfig = loadConfig({
    NODE_ENV: "test",
    APP_ORIGIN: appOrigin,
    DATABASE_URL: database.href,
    DATABASE_POOL_SIZE: "3",
    AUTH_SECRET: randomBytes(32).toString("hex"),
    DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    RUNTIME_ROLE: "api",
    DELIVERY_LANES: "email,webhook",
    TELEGRAM_BOT_TOKEN: "123456:Fake_Server_Token",
    TELEGRAM_BOT_USERNAME: "Forms4WebTestBot",
    TELEGRAM_WEBHOOK_SECRET: telegramWebhookSecret,
  });
  const seed = await openPostgresStore(apiConfig);
  await seed.db.close();
  await admin.query(`DROP TABLE "${schema}".demo_submissions`);
  await admin.query(`DELETE FROM "${schema}".forms4web_migrations WHERE version = 10`);
  await admin.query(`DROP TABLE "${schema}".spam_folder_views`);
  await admin.query(`DELETE FROM "${schema}".forms4web_migrations WHERE version = 15`);
  let cookie;

  async function launchApi() {
    const store = await openPostgresStore(apiConfig);
    const app = createApp(apiConfig, { store });
    runtimes.push(app);
    const server = app.app.listen(0, "127.0.0.1");
    servers.push(server);
    await once(server, "listening");
    app.start();
    const origin = `http://127.0.0.1:${server.address().port}`;
    async function call(path, { json, body, key, method = json || body ? "POST" : "GET", headers: extraHeaders, root = false } = {}) {
      const headers = new Headers({ Origin: appOrigin, ...extraHeaders });
      if (cookie && !path.startsWith("/submit")) headers.set("Cookie", cookie);
      if (json) headers.set("Content-Type", "application/json");
      if (key) headers.set("Idempotency-Key", key);
      const response = await fetch(origin + (root ? "" : "/api") + path, {
        method, headers, body: json ? JSON.stringify(json) : body, signal: AbortSignal.timeout(5000),
      });
      const data = response.headers.get("content-type")?.includes("application/json") ? await response.json() : await response.text();
      return { data, status: response.status, headers: response.headers };
    }
    return { call, store, app };
  }

  async function makeWorker(role, options) {
    const config = { ...apiConfig, RUNTIME_ROLE: role };
    const runtime = createRuntime(config, await openPostgresStore(config), options);
    runtimes.push(runtime);
    return runtime;
  }

  const [first, second] = await Promise.all([launchApi(), launchApi()]);
  const { db } = first.store;
  assert.equal((await db.prepare("SELECT current_schema() AS name").get()).name, schema);
  assert.ok(await db.prepare("SELECT version FROM forms4web_migrations WHERE version = 10").get());
  assert.ok(await db.prepare("SELECT version FROM forms4web_migrations WHERE version = 15").get());
  const demo = await first.call("/demo", { json: { name: "Visitor", message: "Shared database fixture" } });
  assert.equal(demo.status, 201);
  const demoCookie = demo.headers.get("set-cookie").split(";")[0];
  assert.deepEqual((await second.call("/demo", { headers: { Cookie: demoCookie } })).data, demo.data);
  assert.deepEqual((await second.call("/demo")).data, { submission: null });
  assert.match((await db.prepare("SELECT payload FROM demo_submissions").get()).payload, /^v1:/);
  const smtpLimits = { SMTP_MONTHLY_NOTIFICATION_RECIPIENTS: 10, SMTP_MONTHLY_ATTACHMENT_BYTES: 700 };
  const reserves = [db, second.store.db].map(database => createSmtpUsage(smtpLimits, database));
  const mail = { to: "owner@example.test", cc: ["second@example.test"], bcc: ["third@example.test"] };
  const reservations = await Promise.all(Array.from({ length: 10 }, (_, index) =>
    reserves[index % 2]("notification", mail, 100)));
  assert.equal(reservations.filter(Boolean).length, 2);
  assert.equal(await reserves[0]("notification", mail), true);
  assert.equal(await reserves[1]("notification", mail), false);
  assert.deepEqual(await db.prepare("SELECT recipients, attachment_bytes FROM smtp_monthly_usage").get(),
    { recipients: 9, attachment_bytes: 600 });
  const email = "postgres-owner@example.test";
  const challenge = await first.call("/auth/request", { json: { email } });
  assert.equal(challenge.status, 200);
  const verified = await second.call("/auth/verify", { json: { email, code: challenge.data.devCode } });
  assert.equal(verified.status, 200);
  cookie = verified.headers.get("set-cookie").split(";")[0];
  const workspaceId = verified.data.workspace.id;
  const linkedEmailPath = "/workspace/notification-addresses";
  const linkedEmailRequests = await Promise.all([first, second, first].map(async (replica, index) => {
    const alias = `postgres-alias-${index}@example.test`;
    const request = await replica.call(linkedEmailPath + "/request", { json: { email: alias } });
    return { ...request, replica, alias };
  }));
  assert.deepEqual(linkedEmailRequests.map(request => request.status).sort(), [200, 200, 403]);
  const linkedEmailSummary = await second.call(linkedEmailPath);
  assert.deepEqual(linkedEmailSummary.data.addresses, [{ email, member: true }]);
  assert.equal(linkedEmailSummary.data.pending.length, 2);
  const acceptedLinks = linkedEmailRequests.filter(request => request.status === 200);
  const linkedEmailVerifications = await Promise.all(acceptedLinks.map(({ data, replica, alias }) =>
    replica.call(linkedEmailPath + "/verify", { json: { email: alias, code: data.devCode } })));
  assert.deepEqual(linkedEmailVerifications.map(request => request.status), [200, 200]);
  const oldAddress = linkedEmailSummary.data.pending[0];
  const staleRemoval = await second.call(linkedEmailPath, {
    method: "DELETE", json: { email: oldAddress.email, revision: oldAddress.removalRevision },
  });
  assert.equal(staleRemoval.status, 409);
  assert.equal((await first.call(linkedEmailPath)).data.addresses.length, 3);
  const readPlan = () => db.prepare("SELECT plan FROM workspaces WHERE id = ?").get(workspaceId);
  await first.store.transaction(async () => {
    assert.equal((await readPlan()).plan, "free");
    await second.store.db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(workspaceId);
    assert.equal((await readPlan()).plan, "free");
  }, { readOnly: true });
  const dashboard = await first.call("/dashboard?include=overview&workspace=" + workspaceId);
  assert.equal(dashboard.status, 200);
  assert.equal(dashboard.data.usage.limit, 10000);
  assert.equal(dashboard.data.formCount, 0);
  const teamInvite = await first.call("/workspace/invitations", {
    json: { email: "postgres-invitee@example.test", access: "edit" },
  });
  assert.equal(teamInvite.status, 201);
  const priorInvite = teamInvite.data.invitation;
  const invitePath = "/workspace/invitations/" + priorInvite.id;
  const resends = await Promise.all([first, second].map(replica => replica.call(invitePath + "/resend", {
    json: { revision: priorInvite.revision },
  })));
  assert.deepEqual(resends.map(result => result.status).sort(), [201, 409]);
  const renewedInvite = resends.find(result => result.status === 201).data.invitation;
  const staleCancel = await second.call(invitePath, { method: "DELETE", json: { revision: priorInvite.revision } });
  assert.equal(staleCancel.status, 409);
  assert.deepEqual((await first.call("/workspace/members")).data.invitations, [renewedInvite]);
  assert.equal((await second.call(invitePath, { method: "DELETE", json: { revision: renewedInvite.revision } })).status, 200);
  const createRequest = { name: "Concurrent form", workspace: workspaceId, requestId: randomUUID() };
  const [created, repeatedCreate] = await Promise.all([first, second].map(replica => replica.call("/forms", { json: createRequest })));
  assert.equal(created.status, 201, JSON.stringify(created.data));
  assert.equal(repeatedCreate.status, 201, JSON.stringify(repeatedCreate.data));
  assert.equal(repeatedCreate.data.form.id, created.data.form.id);
  const { id: formId, accessKey } = created.data.form;
  const formPath = "/forms/" + formId;
  const secondForm = await second.call("/forms", { json: { name: "Second workspace form" } });
  assert.equal(secondForm.status, 201);
  const otherFormId = secondForm.data.form.id;
  const reordered = await first.call(formPath + "/reorder", { json: { relativeTo: otherFormId, placement: "before" } });
  assert.equal(reordered.status, 200, JSON.stringify(reordered.data));
  assert.deepEqual((await second.call("/forms")).data.forms.map(form => form.id), [formId, otherFormId]);
  const submitPath = "/submit/" + accessKey;
  const destination = await second.call(formPath + "/integrations", {
    json: { name: "Test receiver", format: "json", url: "https://receiver.example.test/forms" },
  });
  assert.equal(destination.status, 201, JSON.stringify(destination.data));

  function submit(instance) {
    const body = new FormData();
    body.append("message", "Private submission");
    body.append("attachment", new Blob(["Private attachment"], { type: "text/plain" }), "sample.txt");
    return instance.call(submitPath, { body, key: "shared-submission" });
  }

  const concurrent = await Promise.all([submit(first), submit(second)]);
  assert.ok(concurrent.every(result => [200, 409].includes(result.status)), JSON.stringify(concurrent));
  const accepted = concurrent.find(result => result.status === 200);
  assert.ok(accepted, JSON.stringify(concurrent));
  const submissionId = accepted.data.submissionId;
  assert.ok(submissionId);
  for (const response of concurrent) {
    if (response.status === 409) assert.equal(response.headers.get("retry-after"), "1");
    else assert.equal(response.data.submissionId, submissionId);
  }
  assert.equal((await submit(second)).data.submissionId, submissionId);

  const filtered = { json: { message: "Filtered submission", botcheck: "filled" }, key: "filtered-submission" };
  for (const instance of [second, first]) {
    const response = await instance.call(submitPath, filtered);
    assert.equal(response.status, 200);
    assert.equal(response.data.submissionId, null);
  }
  assert.deepEqual(await db.prepare("SELECT count FROM usage WHERE workspace = ?").get(workspaceId), { count: 1 });
  assert.deepEqual(await db.prepare("SELECT count FROM spam_usage WHERE workspace = ?").get(workspaceId), { count: 1 });
  const attachment = await db.prepare("SELECT id, size, content FROM attachments WHERE submission_id = ?").get(submissionId);
  assert.match(attachment.content, /^v1:/);
  assert.deepEqual(await db.prepare("SELECT bytes FROM attachment_capacity WHERE scope = ?").get(workspaceId), { bytes: attachment.size });
  const deliveries = () => db.prepare("SELECT kind, status, attempts FROM dispatch_jobs WHERE submission_id = ? ORDER BY kind").all(submissionId);
  assert.deepEqual(await deliveries(), [
    { kind: "submission-email", status: "queued", attempts: 0 },
    { kind: "webhook", status: "queued", attempts: 0 },
  ]);

  const analyticsPath = formPath + "/analytics?days=2";
  const pending = await second.call(analyticsPath);
  assert.equal(pending.status, 200);
  assert.equal(pending.data.days.reduce((sum, row) => sum + row.submissions, 0), 1);
  assert.equal(pending.data.days.reduce((sum, row) => sum + row.spam, 0), 1);
  assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM analytics_events").get()).count, 2);
  const rolledUp = await Promise.all([first.app.analytics.flush(), second.app.analytics.flush()]);
  assert.equal(rolledUp.reduce((a, b) => a + b, 0), 2);
  assert.equal((await db.prepare("SELECT COUNT(*) AS count FROM analytics_events").get()).count, 0);
  assert.deepEqual((await first.call(analyticsPath)).data.days, pending.data.days);

  const webhookEvents = [];
  const options = { webhookSend: job => webhookEvents.push(job.eventId) };
  const workers = await Promise.all([makeWorker("delivery", options), makeWorker("delivery", options)]);
  for (const worker of workers) worker.start();
  const completed = await waitFor(async () => {
    const states = await deliveries();
    return states.every(job => job.status !== "queued") && states;
  });
  assert.deepEqual(completed, [
    { kind: "submission-email", status: "captured", attempts: 1 },
    { kind: "webhook", status: "delivered", attempts: 1 },
  ]);
  assert.deepEqual(webhookEvents, [submissionId]);

  const detail = `${formPath}/submissions/${submissionId}`;
  const download = detail + "/attachments/" + attachment.id;
  assert.equal((await second.call(download)).data, "Private attachment");
  const downloadKey = await first.call("/workspace/api-keys", {
    json: { name: "Scoped file reader", formId, scopes: ["submissions:read"] },
  });
  assert.equal(downloadKey.status, 201);
  const machineDownload = `/v1/submissions/${submissionId}/attachments/${attachment.id}`;
  const readFile = replica => replica.call(machineDownload, { headers: { Authorization: "Bearer " + downloadKey.data.token } });
  const file = await readFile(second);
  assert.equal(file.status, 200);
  assert.equal(file.data, "Private attachment");
  await db.prepare("UPDATE submissions SET expires_at = ? WHERE id = ?").run(new Date(Date.now() - 1000).toISOString(), submissionId);
  assert.equal((await first.call(detail)).status, 404);
  assert.equal((await second.call(download)).status, 404);
  assert.equal((await readFile(second)).status, 404);
  assert.ok(await db.prepare("SELECT id FROM submissions WHERE id = ?").get(submissionId));
  const cleanup = await makeWorker("cleanup");
  cleanup.start();
  await waitFor(async () => !(await db.prepare("SELECT id FROM submissions WHERE id = ?").get(submissionId)));
  assert.deepEqual(await db.prepare("SELECT bytes FROM attachment_capacity WHERE scope = ?").get(workspaceId), { bytes: 0 });
  assert.deepEqual((await second.call(analyticsPath)).data.days, pending.data.days);

  const connection = formPath + "/integrations/telegram/connection";
  const issued = await first.call(connection, { method: "POST" });
  assert.equal(issued.status, 201);
  const startToken = new URL(issued.data.groupLink).searchParams.get("startgroup");
  const prove = (replica, chatId, title) => replica.call("/telegram/webhook", {
    headers: { "X-Telegram-Bot-Api-Secret-Token": telegramWebhookSecret },
    json: { message: {
      text: "/start@forms4webtestbot " + startToken,
      from: { id: 123456789, is_bot: false },
      chat: { id: chatId, type: "supergroup", title },
    } },
  });
  const proofs = await Promise.all([prove(first, -100123456789, "Operations"), prove(second, -100987654321, "Sales")]);
  assert.deepEqual(proofs.map(response => response.status), [204, 204]);
  const selection = connection + "/" + issued.data.proofId;
  const verifiedChat = (await second.call(selection)).data.chat;
  assert.ok(["Operations", "Sales"].includes(verifiedChat.title));
  const confirmations = await Promise.all([first.call(selection, { method: "POST" }), second.call(selection, { method: "POST" })]);
  assert.deepEqual(confirmations.map(response => response.status).sort(), [201, 409]);
  const saved = (await first.call(formPath + "/integrations")).data.destinations.filter(item => item.managed);
  assert.equal(saved.length, 1);
  assert.equal(saved[0].chatTitle, verifiedChat.title);
  assert.equal((await second.call(selection)).status, 404);
  assert.ok(await db.prepare("SELECT version FROM forms4web_migrations WHERE version = 3").get());

  const policyForm = await first.call("/forms", { json: { name: "Apply retention across replicas", retentionDays: 7 } });
  assert.equal(policyForm.status, 201);
  const policyId = policyForm.data.form.id;
  const retentionPath = `/forms/${policyId}/retention`;
  const now = Date.now();
  const dated = days => new Date(now + days * day).toISOString();
  const keptId = randomUUID();
  const removedId = randomUUID();
  const fields = first.store.pack({ message: "Synthetic retention check" });
  const add = db.prepare("INSERT INTO submissions (id, form_id, fields, created_at, expires_at) VALUES (?, ?, ?, ?, ?)");
  await add.run(keptId, policyId, fields, dated(-2), dated(20));
  await add.run(removedId, policyId, fields, dated(-8), dated(20));
  assert.deepEqual((await first.call(retentionPath)).data, { days: 7, affected: 2, expiring: 1, expiringAttachments: 0 });
  const applied = await Promise.all([first, second].map(replica => replica.call(retentionPath, { json: { days: 7, expiring: 1 } })));
  assert.deepEqual(applied.map(apply => apply.status), [200, 200]);
  assert.deepEqual(applied.map(apply => apply.data.updated).sort(), [0, 2]);
  assert.deepEqual(applied.map(apply => apply.data.expiring).sort(), [0, 1]);
  assert.equal((await db.prepare("SELECT expires_at FROM submissions WHERE id = ?").get(keptId)).expires_at, dated(5));
  assert.equal((await second.call(`/forms/${policyId}/submissions/${removedId}`)).status, 404);

  const activityPath = "/dashboard/activity?days=7";
  const dashboardActivity = await first.call(activityPath);
  assert.equal(dashboardActivity.status, 200);
  assert.deepEqual(dashboardActivity.data.days, pending.data.days);
  const localizedActivity = await first.call(activityPath + "&timeZone=Asia%2FKathmandu");
  assert.equal(localizedActivity.status, 200);
  assert.equal(localizedActivity.data.days.reduce((sum, row) => sum + row.submissions, 0), 1);
  assert.equal(localizedActivity.data.days.reduce((sum, row) => sum + row.spam, 0), 1);
  assert.equal((await second.call(formPath, { method: "DELETE" })).status, 200);
  assert.deepEqual((await first.call(activityPath)).data, dashboardActivity.data);
  assert.deepEqual((await first.call(activityPath + "&timeZone=Asia%2FKathmandu")).data, localizedActivity.data);

  const apiKey = await first.call("/workspace/api-keys", {
    json: { name: "Attribution across replicas", formId: policyId, scopes: ["submissions:read", "submissions:write"] },
  });
  assert.equal(apiKey.status, 201);
  const authorization = { Authorization: "Bearer " + apiKey.data.token };
  const attributedRequest = {
    headers: authorization,
    key: "attribution-across-replicas",
    json: { form_id: policyId, fields: { message: "Source example" }, metadata: {
      ip: "203.0.113.42", user_agent: "Synthetic client", site_url: "https://example.test/form?private=example#sample",
    } },
  };
  const attributed = await first.call("/v1/submissions", attributedRequest);
  assert.equal(attributed.status, 201);
  const attributedId = attributed.data.submissionId;
  const location = `/api/v1/submissions/${attributedId}`;
  assert.equal(attributed.headers.get("location"), location);
  const replayed = await second.call("/v1/submissions", attributedRequest);
  assert.equal(replayed.status, 201);
  assert.equal(replayed.headers.get("location"), location);
  assert.deepEqual(replayed.data, attributed.data);
  const storedAttribution = await db.prepare("SELECT attribution FROM submissions WHERE id = ?").get(attributedId);
  assert.match(storedAttribution.attribution, /^v1:/);
  const expectedAttribution = { ip_address: "203.0.113.42", user_agent: "Synthetic client", site_url: "https://example.test/form" };
  assert.deepEqual(first.store.unpack(storedAttribution.attribution), expectedAttribution);
  const retrieved = await second.call(`/v1/submissions/${attributedId}`, { headers: authorization });
  assert.equal(retrieved.status, 200);
  assert.deepEqual(attributed.data.data, { id: attributedId, form_id: policyId, submitted_at: retrieved.data.data.submitted_at });
  assert.deepEqual(retrieved.data.data, {
    id: attributedId, form_id: policyId, submitted_at: retrieved.data.data.submitted_at,
    fields: { message: "Source example" }, attachments: [], ...expectedAttribution,
  });
  assert.ok(await db.prepare("SELECT version FROM forms4web_migrations WHERE version = 5").get());

  const protectedForm = await first.call("/forms", { json: { name: "Protected server integration",
    domains: ["website.example.test"], captchaProvider: "hcaptcha", captchaSecret: "test-secret", captchaSiteKey: "test-public-key",
  } });
  assert.equal(protectedForm.status, 201);
  const protectedId = protectedForm.data.form.id;
  const serverKey = await first.call("/workspace/api-keys", {
    json: { name: "Trusted replica client", formId: protectedId, scopes: ["submissions:write", "submissions:server"] },
  });
  assert.equal(serverKey.status, 201);
  const submitted = await second.call("/v1/submissions", {
    headers: { Authorization: "Bearer " + serverKey.data.token },
    json: { form_id: protectedId, fields: { message: "From the authorized replica client" } },
  });
  assert.equal(submitted.status, 201, JSON.stringify(submitted.data));
  assert.equal((await first.call(`/forms/${protectedId}/submissions`)).data.total, 1);
  const search = await first.call(`/forms/${protectedId}/submissions/search`, { json: { q: "REPLICA CLIENT", field: "message" } });
  assert.equal(search.status, 200, JSON.stringify(search.data));
  assert.deepEqual(search.data.submissions.map(row => row.id), [submitted.data.submissionId]);

  const workspaceKeys = "/workspace/api-keys";
  const currentKeys = (await first.call(workspaceKeys)).data.keys.length;
  for (let slot = currentKeys; slot < 9; slot++) {
    assert.equal((await first.call(workspaceKeys, { json: { name: `Concurrency fixture ${slot}` } })).status, 201);
  }
  const lastKeys = await Promise.all([first, second].map(replica => replica.call(workspaceKeys, { json: { name: "Final workspace key" } })));
  assert.deepEqual(lastKeys.map(result => result.status).sort(), [201, 403]);
  assert.equal((await first.call(`${workspaceKeys}/${serverKey.data.key.id}`, { method: "DELETE" })).status, 200);
  assert.equal((await second.call("/v1/submissions", {
    headers: { Authorization: "Bearer " + serverKey.data.token },
    json: { form_id: protectedId, fields: { message: "Revoked replica client" } },
  })).status, 401);
  const history = (await second.call(workspaceKeys)).data;
  assert.equal(history.keys.length, 9);
  assert.equal(history.revokedKeys[0].id, serverKey.data.key.id);
  assert.ok(await db.prepare("SELECT version FROM forms4web_migrations WHERE version = 8").get());

  let arrival = Date.now() + 60_000;
  const limiterA = createSubmissionApiThrottle(first.store.db, () => arrival);
  const limiterB = createSubmissionApiThrottle(second.store.db, () => arrival);
  const burst = await Promise.allSettled(Array.from({ length: 51 }, (_, index) => (index % 2 ? limiterA : limiterB)()));
  assert.equal(burst.filter(result => result.status === "fulfilled").length, 50);
  assert.equal(burst.find(result => result.status === "rejected")?.reason.retryAfter, 1);
  arrival += 49;
  await assert.rejects(limiterA(), { status: 429 });
  arrival += 1;
  await limiterB();
  await assert.rejects(limiterA(), { status: 429 });
  assert.ok(await db.prepare("SELECT version FROM forms4web_migrations WHERE version = 9").get());
  const machinePath = `/v1/submissions/${attributedId}`;
  for (const replica of [first, second]) {
    const headers = { Authorization: "Bearer " + apiKey.data.token };
    const busy = await replica.call(machinePath, { root: true, headers });
    assert.equal(busy.status, 429);
    assert.equal(busy.data.error.code, "rate_limit_exceeded");
    assert.equal(busy.headers.get("retry-after"), "1");
    assert.equal((await replica.call(machinePath, { headers })).status, 200);
  }

  const protectedInbox = `/forms/${protectedId}/submissions`;
  const selected = [submitted.data.submissionId];
  const outcomes = await Promise.all([first, second].map(replica => replica.call(protectedInbox + "/bulk", {
    json: { action: "spam", folder: "inbox", ids: selected },
  })));
  assert.deepEqual(outcomes.map(result => result.status).sort(), [200, 404]);
  const spamStatus = protectedInbox + "/spam-status";
  const { data: newSpam } = await first.call(spamStatus);
  assert.equal(newSpam.total, 1);
  assert.ok(newSpam.firstNewAt);
  const { data: spamFolder } = await second.call(protectedInbox + "?folder=spam");
  assert.deepEqual((await second.call(spamStatus, { json: { through: spamFolder.observedThrough } })).data,
    { viewedThrough: spamFolder.observedThrough });
  assert.deepEqual((await first.call(spamStatus)).data, { total: 1, firstNewAt: null });
  const exported = await second.call(protectedInbox + ".csv", { json: { folder: "spam", ids: selected, columns: ["field:message"] } });
  assert.equal(exported.data, '"message"\r\n"From the authorized replica client"\r\n');
  assert.deepEqual((await first.call(protectedInbox + "/bulk", { json: { action: "restore", folder: "spam", ids: selected } })).data,
    { changed: 1, outsideHistory: 0 });
  assert.deepEqual((await second.call(spamStatus)).data, { total: 0, firstNewAt: null });

  const newEmail = "postgres-new-address@example.test";
  const emailChange = await first.call("/me/email/request", { json: { email: newEmail } });
  assert.equal(emailChange.status, 200);
  const changed = await second.call("/me/email/verify", { json: {
    email: newEmail, currentCode: emailChange.data.devCurrentCode, newCode: emailChange.data.devNewCode,
  } });
  assert.equal(changed.status, 200);
  assert.equal(changed.data.user.email, newEmail);
});
