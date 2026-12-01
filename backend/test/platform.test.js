import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import Stripe from "stripe";
import { templates } from "../../frontend/src/content/catalog.js";
import { purgeAccountDeletions } from "../src/account-security.js";
import { activityCalendar } from "../src/activity-calendar.js";
import { day, loadConfig } from "../src/config.js";
import { maxDeliveryAttempts } from "../src/dispatch.js";
import { renderNotification } from "../src/notification-layouts.js";
import { createApp } from "../src/server.js";

const appOrigin = "http://127.0.0.1:4173";

async function start(config, providers) {
  const application = createApp(config, providers);
  const server = application.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  application.start();
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  return {
    ...application,
    address: base.slice(0, -4),
    async close() {
      const closing = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closing;
      await application.stop();
    },
    async call(path, { json, cookie, origin, token, method, ...options } = {}) {
      const headers = new Headers(options.headers);
      if (cookie) headers.set("Cookie", cookie);
      if (origin) headers.set("Origin", origin);
      if (token) headers.set("Authorization", "Bearer " + token);
      if (json) headers.set("Content-Type", "application/json");
      const response = await fetch(base + path, {
        ...options,
        method: method ?? (json ? "POST" : "GET"),
        headers,
        body: json ? JSON.stringify(json) : options.body,
      });
      const data = response.headers.get("Content-Type")?.startsWith("application/json") ? await response.json() : await response.text();
      return { response, status: response.status, data };
    },
  };
}

function setup(extra = {}, providers) {
  return start(loadConfig({ NODE_ENV: "test", DATA_PATH: ":memory:", ...extra }), providers);
}
async function signIn(server, email) {
  const request = await server.call("/auth/request", { origin: appOrigin, json: { email } });
  assert.equal(request.status, 200);
  assert.match(request.data.devCode, /^\d{6}$/);
  const verify = await server.call("/auth/verify", { origin: appOrigin, json: { email, code: request.data.devCode } });
  assert.equal(verify.status, 200);
  return { cookie: verify.response.headers.get("Set-Cookie").split(";")[0], account: verify.data, code: request.data.devCode };
}
async function createForm(server, cookie, name, extra) {
  const response = await server.call("/forms", { cookie, origin: appOrigin, json: { name, ...extra } });
  assert.equal(response.status, 201, JSON.stringify(response.data));
  return response.data.form;
}

test("notification presets allow sample previews on Free and preserve saved styles across a downgrade", async t => {
  const server = await setup();
  t.after(() => server.close());
  const { cookie, account } = await signIn(server, "preset-owner@example.test");
  const other = await signIn(server, "preset-outsider@example.test");
  const form = await createForm(server, cookie, "Private preset form");
  const path = "/forms/" + form.id;
  const gallery = path + "/notification-template-preview";
  const save = notificationLayout => server.call(path, { method: "PATCH", cookie, json: { notificationLayout } });
  assert.equal(form.notificationLayout, "summary");

  const premium = ["modern", "elegant", "compact", "bold", "dark", "custom"];
  const rendered = new Set();
  for (const notificationLayout of ["plain", "summary", "letter", "minimal", ...premium]) {
    const preview = await server.call(gallery, { cookie, origin: appOrigin, json: { notificationLayout } });
    assert.equal(preview.status, 200);
    assert.match(preview.data.text, /Sam Patel/);
    assert.doesNotMatch(preview.data.text, /Private preset form/);
    if (notificationLayout === "plain") {
      assert.equal(preview.data.html, undefined);
    } else {
      assert.match(preview.data.html, /Could you send more information\?/);
      assert.doesNotMatch(preview.data.html, /<img|<script|Private preset form/);
      rendered.add(preview.data.html);
    }
  }
  assert.equal(rendered.size, 9);
  assert.equal((await server.call(gallery, { json: { notificationLayout: "dark" } })).status, 401);
  assert.equal((await server.call(gallery, { cookie: other.cookie, json: { notificationLayout: "dark" } })).status, 404);
  assert.equal((await server.call(gallery, { cookie, origin: "https://outside.example.test", json: { notificationLayout: "dark" } })).status, 403);
  assert.equal((await server.call(gallery, { cookie, json: { notificationLayout: "custom", notificationHtml: "<p>Override</p>" } })).status, 400);
  assert.equal((await server.call(path, { cookie })).data.form.notificationLayout, "summary");

  for (const notificationLayout of premium) assert.equal((await save(notificationLayout)).status, 403);
  assert.equal((await save("minimal")).data.form.notificationLayout, "minimal");
  server.store.db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(account.workspace.id);
  for (const notificationLayout of premium.filter(name => name !== "custom")) {
    assert.equal((await save(notificationLayout)).data.form.notificationLayout, notificationLayout);
  }
  const draft = await server.call(path + "/notification-preview", { cookie, json: { sampleFields: [{ name: "<label>", value: "<value>\nSecond line" }] } });
  assert.match(draft.data.html, /&lt;label&gt;.*&lt;value&gt;<br>Second line/);
  assert.doesNotMatch(draft.data.html, /<label>|<value>/);
  server.store.db.prepare("UPDATE workspaces SET plan = 'free' WHERE id = ?").run(account.workspace.id);
  assert.equal((await server.call(path, { cookie })).data.form.notificationLayout, "dark");
  assert.equal((await server.call(path + "/notification-preview", { cookie, json: {} })).data.html, undefined);
  assert.equal((await save("plain")).data.form.notificationLayout, "plain");
});

test("optional passwords require proof and preserve email-code sign-in", async t => {
  const server = await setup();
  t.after(() => server.close());
  const email = "security@example.test";
  const { cookie } = await signIn(server, email);
  const otherSession = await signIn(server, email);
  const path = "/account/security";
  const initial = await server.call(path, { cookie });
  assert.equal(initial.data.hasPassword, false);
  assert.equal((await server.call(path + "/code", {
    cookie, origin: "https://wrong.example.test", json: { purpose: "password" },
  })).status, 403);

  const proof = await server.call(path + "/code", { cookie, json: { purpose: "password" } });
  assert.match(proof.data.devCode, /^\d{6}$/);
  const original = "TestPassword123";
  const replacement = "TestReplacement456";
  assert.equal((await server.call(path, {
    method: "PATCH", cookie: otherSession.cookie, json: { newPassword: original, code: proof.data.devCode },
  })).status, 401);
  const saved = await server.call(path, {
    method: "PATCH", cookie, json: { newPassword: original, code: proof.data.devCode },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.hasPassword, true);
  assert.equal((await server.call("/me", { cookie: otherSession.cookie })).status, 401);
  const login = await server.call("/auth/password", { json: { email, password: original } });
  assert.equal(login.status, 200);
  assert.equal(login.data.user.email, email);
  const passwordCookie = login.response.headers.get("set-cookie").split(";")[0];
  assert.match(login.response.headers.get("set-cookie"), /HttpOnly/);
  assert.notEqual(server.store.db.prepare("SELECT digest FROM account_passwords").get().digest, original);

  const changed = await server.call(path, {
    method: "PATCH", cookie: passwordCookie, json: { currentPassword: original, newPassword: replacement },
  });
  assert.equal(changed.status, 200);
  assert.equal((await server.call("/me", { cookie })).status, 401);
  assert.equal((await server.call("/auth/password", { json: { email, password: original } })).status, 401);
  assert.equal((await server.call("/auth/password", { json: { email, password: replacement } })).status, 200);
  const withCode = await signIn(server, email);
  assert.equal(withCode.account.user.id, login.data.user.id);
});

test("notification introductions retain custom text across modes and match the preview and delivery", async t => {
  const server = await setup({ RUNTIME_ROLE: "api" });
  t.after(() => server.close());
  const { cookie, account } = await signIn(server, "introduction-owner@example.test");
  const form = await createForm(server, cookie, "Introduction preview");
  const path = `/forms/${form.id}`;
  const standard = "The submitted form details are below.";
  const custom = "A message from {field:name}.";
  const save = json => server.call(path, { cookie, origin: appOrigin, method: "PATCH", json });
  const preview = (json = {}) => server.call(`${path}/notification-preview`, { cookie, origin: appOrigin, json });
  const { db, pack, unpack } = server.store;
  const plan = db.prepare("UPDATE workspaces SET plan = ? WHERE id = ?");

  async function queuedIntroduction() {
    const sent = await server.call(`/submit/${form.accessKey}`, { json: { name: "Ada", message: "Hello" } });
    assert.equal(sent.status, 200, JSON.stringify(sent.data));
    const job = db.prepare("SELECT payload FROM dispatch_jobs WHERE submission_id = ? AND kind = 'submission-email'").get(sent.data.submissionId);
    return unpack(job.payload).notification.intro;
  }

  assert.equal(form.notificationIntroMode, "default");
  assert.ok((await preview()).data.text.includes(standard));
  assert.equal(await queuedIntroduction(), standard);
  assert.equal((await save({ notificationIntroMode: "hidden" })).status, 403);
  assert.equal((await preview({ notificationIntro: custom })).status, 403);

  plan.run("starter", account.workspace.id);
  assert.equal((await save({ notificationIntroMode: "custom" })).status, 400);
  const saved = await save({ notificationIntroMode: "custom", notificationIntro: custom });
  assert.equal(saved.status, 200, JSON.stringify(saved.data));
  assert.equal(saved.data.form.notificationIntroMode, "custom");
  assert.ok((await preview()).data.text.includes("A message from Sam Patel."));
  assert.equal(await queuedIntroduction(), "A message from Ada.");

  assert.equal((await preview({ notificationIntroMode: "default" })).data.text.includes(standard), true);
  const hidden = await save({ notificationIntroMode: "hidden" });
  assert.equal(hidden.data.form.notificationIntro, custom);
  assert.doesNotMatch((await preview()).data.text, /submitted form details|A message from/);
  assert.equal(await queuedIntroduction(), "");
  assert.equal((await save({ notificationIntroMode: "default" })).data.form.notificationIntro, custom);
  assert.equal(await queuedIntroduction(), standard);
  assert.equal((await save({ notificationIntroMode: "custom" })).data.form.notificationIntro, custom);

  plan.run("free", account.workspace.id);
  assert.equal((await save({ notificationIntro: "New text after downgrade" })).status, 403);
  assert.equal((await save({ emailGrouping: false })).data.form.notificationIntro, custom);
  assert.equal(await queuedIntroduction(), "A message from Ada.");

  const load = db.prepare("SELECT settings FROM forms WHERE id = ?");
  const update = db.prepare("UPDATE forms SET settings = ? WHERE id = ?");
  const legacy = unpack(load.get(form.id).settings);
  delete legacy.notificationIntroMode;
  update.run(pack(legacy), form.id);
  assert.equal((await server.call(path, { cookie })).data.form.notificationIntroMode, "custom");
  assert.equal(await queuedIntroduction(), "A message from Ada.");
  update.run(pack({ ...legacy, notificationIntro: "" }), form.id);
  assert.equal((await server.call(path, { cookie })).data.form.notificationIntroMode, "hidden");
  assert.equal(await queuedIntroduction(), "");
});

test("scheduled account deletion revokes sign-in and purges only unshared billing-safe workspaces", async t => {
  const server = await setup();
  t.after(() => server.close());
  const email = "deleting-account@example.test";
  const { cookie, account } = await signIn(server, email);
  const other = await signIn(server, "surviving-owner@example.test");
  const privateWorkspace = account.workspace.id;
  const sharedWorkspace = other.account.workspace.id;
  const userId = account.user.id;
  const { db } = server.store;
  const changeBilling = db.prepare("UPDATE workspaces SET stripe_subscription = ? WHERE id = ?");
  const addMember = db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'member')");
  const removeMember = db.prepare("DELETE FROM memberships WHERE workspace = ? AND user_id = ?");
  const path = "/account/security";
  const privateForm = await createForm(server, cookie, "Private");
  const password = "DeleteAccount123";
  const passwordProof = await server.call(path + "/code", { cookie, json: { purpose: "password" } });
  assert.equal((await server.call(path, {
    method: "PATCH", cookie, json: { newPassword: password, code: passwordProof.data.devCode },
  })).status, 200);

  changeBilling.run("sub_pending_account", privateWorkspace);
  assert.match((await server.call(path, { cookie })).data.deletion.blockedReason, /subscription/);
  assert.equal((await server.call(path + "/code", { cookie, json: { purpose: "delete" } })).status, 409);
  changeBilling.run(null, privateWorkspace);
  addMember.run(privateWorkspace, other.account.user.id);
  assert.match((await server.call(path, { cookie })).data.deletion.blockedReason, /team members/);
  removeMember.run(privateWorkspace, other.account.user.id);

  addMember.run(sharedWorkspace, userId);
  const sharedForm = await createForm(server, other.cookie, "Shared form", { recipientEmail: email });
  const proof = await server.call(path + "/code", { cookie, json: { purpose: "delete" } });
  assert.equal(proof.status, 200);
  assert.equal((await server.call(path, {
    method: "DELETE", cookie, json: { email: other.account.user.email, code: proof.data.devCode },
  })).status, 400);
  const scheduled = await server.call(path, { method: "DELETE", cookie, json: { email, code: proof.data.devCode } });
  assert.equal(scheduled.status, 202);
  assert.ok(Math.abs(Date.parse(scheduled.data.purgeAfter) - Date.now() - 30 * 86_400_000) < 1000);
  assert.equal((await server.call("/me", { cookie })).status, 401);
  assert.equal((await server.call("/auth/password", { json: { email, password } })).status, 401);
  assert.equal((await server.call("/auth/request", { json: { email } })).data.devCode, undefined);
  assert.ok(db.prepare("SELECT id FROM forms WHERE id = ?").get(privateForm.id));

  const due = Date.parse(scheduled.data.purgeAfter);
  await purgeAccountDeletions(server.runtimeStore, due - 1);
  assert.ok(db.prepare("SELECT id FROM users WHERE id = ?").get(userId));
  changeBilling.run("sub_late_billing", privateWorkspace);
  await purgeAccountDeletions(server.runtimeStore, due);
  assert.ok(db.prepare("SELECT id FROM users WHERE id = ?").get(userId));
  changeBilling.run(null, privateWorkspace);
  await purgeAccountDeletions(server.runtimeStore, due);
  assert.equal(db.prepare("SELECT id FROM users WHERE id = ?").get(userId), undefined);
  assert.equal(db.prepare("SELECT id FROM forms WHERE id = ?").get(privateForm.id), undefined);
  const retained = await server.call("/forms/" + sharedForm.id, { cookie: other.cookie });
  assert.equal(retained.status, 200);
  assert.equal(retained.data.form.recipientEmail, other.account.user.email);
});

test("forms can be organized and duplicated within the owning workspace", async t => {
  const server = await setup();
  t.after(() => server.close());
  const { cookie } = await signIn(server, "library@example.test");
  const outsider = await signIn(server, "library-outsider@example.test");
  const original = await createForm(server, cookie, "Contact", { domains: ["localhost"], websiteUrl: "localhost" });
  const second = await createForm(server, cookie, "Feedback");
  const outsideForm = await createForm(server, outsider.cookie, "Different workspace");
  const originalPath = "/forms/" + original.id;
  const originalMessage = await server.call("/submit", {
    origin: "http://localhost", json: { access_key: original.accessKey, message: "Keep this in its original inbox" },
  });
  assert.equal(originalMessage.status, 200);

  const renamed = await server.call(originalPath, { method: "PATCH", cookie, json: { name: "Support", starred: true } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.form.name, "Support");
  assert.equal(renamed.data.form.starred, true);
  const copied = await server.call(originalPath + "/duplicate", { cookie, json: {} });
  assert.equal(copied.status, 201);
  const copy = copied.data.form;
  assert.equal(copy.name, "Support (copy)");
  assert.equal(copy.starred, false);
  assert.deepEqual(copy.domains, ["localhost"]);
  assert.equal(copy.websiteUrl, "http://localhost/");
  assert.notEqual(copy.accessKey, original.accessKey);
  assert.notEqual(copy.webhookSigningSecret, original.webhookSigningSecret);
  assert.equal(copy.submissionCount, 0);

  const reorderPath = originalPath + "/reorder";
  const rejected = await server.call(reorderPath, { cookie, json: { relativeTo: outsideForm.id, placement: "before" } });
  assert.equal(rejected.status, 404);
  const moved = await server.call(reorderPath, { cookie, json: { relativeTo: second.id, placement: "before" } });
  assert.equal(moved.status, 200);
  const expected = [copy.id, original.id, second.id];
  assert.deepEqual(moved.data.forms.map(form => form.id), expected);
  assert.deepEqual((await server.call("/forms", { cookie })).data.forms.map(form => form.id), expected);
  assert.equal((await server.call(originalPath + "/duplicate", { cookie: outsider.cookie, json: {} })).status, 404);
});

test("form availability and confirmed removal stay bound to the selected workspace", async t => {
  const server = await setup({ RUNTIME_ROLE: "api" });
  t.after(() => server.close());
  const { cookie, account } = await signIn(server, "form-lifecycle-owner@example.test");
  const outsider = await signIn(server, "form-lifecycle-outsider@example.test");
  const { id, accessKey } = await createForm(server, cookie, "Website support");
  const path = `/forms/${id}`;
  const scoped = workspace => `${path}?workspace=${workspace}`;
  const current = scoped(account.workspace.id);
  const different = scoped(outsider.account.workspace.id);
  const patch = (url, json) => server.call(url, { cookie, method: "PATCH", json });
  const remove = (url, confirmation, session = cookie) => server.call(url, {
    cookie: session, method: "DELETE", json: { confirmation },
  });
  const send = message => server.call("/submit", { json: { access_key: accessKey, message } });
  const original = await send("Before pause");
  assert.equal(original.status, 200);
  assert.equal((await patch(different, { active: false })).status, 409);
  const paused = await patch(current, { active: false, emailGrouping: false });
  assert.equal(paused.status, 200);
  assert.equal(paused.data.form.active, false);
  assert.equal(paused.data.form.emailGrouping, false);
  assert.equal((await send("While paused")).status, 404);
  const whilePaused = await server.call(path + "/submissions", { cookie });
  assert.deepEqual(whilePaused.data.submissions.map(row => row.id), [original.data.submissionId]);
  const resumed = await patch(current, { active: true });
  assert.equal(resumed.data.form.active, true);
  assert.equal(resumed.data.form.emailGrouping, false);
  assert.equal((await send("After resume")).status, 200);

  assert.equal((await remove(different, "Website support")).status, 409);
  assert.equal((await remove(path, "Website support", outsider.cookie)).status, 404);
  assert.equal((await patch(current, { name: "Customer support" })).status, 200);
  assert.equal((await remove(current, "Website support")).status, 409);
  assert.equal((await remove(current, "customer support")).status, 409);
  assert.equal((await remove(current, "")).status, 400);
  assert.equal((await server.call(path + "/submissions", { cookie })).data.total, 2);
  assert.equal((await remove(current, "Customer support")).status, 200);
  assert.equal((await server.call(path, { cookie })).status, 404);
  assert.equal((await send("After deletion")).status, 404);
  assert.equal((await server.call("/dashboard", { cookie })).data.totalSubmissions, 2);
});

test("form creation and duplication retry safely in the workspace shown to the caller", async t => {
  const server = await setup();
  t.after(() => server.close());
  const { cookie, account } = await signIn(server, "form-creation-retry@example.test");
  const workspace = account.workspace.id;
  const requestId = randomUUID();
  const recipient = "workshop-inbox@example.test";
  const create = (changes = {}) => server.call("/forms", { cookie, json: {
    name: "Repair requests", websiteUrl: "workshop.example.test", workspace, requestId,
    recipientEmails: [recipient], templateSlug: "basic-html-contact-form", ...changes,
  } });
  const other = await server.call("/workspace", { cookie, json: { name: "Other workspace" } });
  assert.equal(other.status, 201);
  assert.equal((await create()).status, 412);
  assert.equal((await server.call(`/forms?workspace=${workspace}`, { cookie })).status, 409);
  const addressPath = `/workspace/notification-addresses?workspace=${workspace}`;
  assert.equal((await server.call(addressPath, { cookie })).status, 412);
  assert.equal((await server.call(`/workspace/notification-addresses/request?workspace=${workspace}`, {
    cookie, json: { email: "wrong-workspace@example.test" },
  })).status, 412);
  assert.deepEqual((await server.call("/forms", { cookie })).data.forms, []);
  await server.call("/workspace/switch", { cookie, json: { id: workspace } });

  assert.equal((await create()).status, 400);
  const proof = await server.call(`/workspace/notification-addresses/request?workspace=${workspace}`, { cookie, json: { email: recipient } });
  assert.equal(proof.status, 200);
  const verified = await server.call(`/workspace/notification-addresses/verify?workspace=${workspace}`, { cookie, json: {
    email: recipient, code: proof.data.devCode,
  } });
  assert.equal(verified.status, 200);
  assert.ok(verified.data.addresses.some(address => address.email === recipient));
  assert.equal((await create({ recipientEmails: [recipient, account.user.email] })).status, 403);
  const invalid = await create({ websiteUrl: "ftp://workshop.example.test" });
  assert.equal(invalid.status, 400);
  const [first, retry] = await Promise.all([create(), create()]);
  assert.equal(first.status, 201);
  assert.equal(retry.status, 201);
  const original = first.data.form;
  assert.equal(retry.data.form.id, original.id);
  assert.equal(retry.data.form.accessKey, original.accessKey);
  assert.equal(original.websiteUrl, "https://workshop.example.test/");
  assert.deepEqual(original.recipientEmails, [recipient]);
  assert.equal((await create({ name: "A different intent" })).status, 409);
  assert.equal((await create({ recipientEmails: [account.user.email] })).status, 409);

  const copyRequest = randomUUID();
  const duplicate = (changes = {}) => server.call(`/forms/${original.id}/duplicate`, { cookie, json: {
    name: "Workshop intake", workspace, requestId: copyRequest, ...changes,
  } });
  assert.equal((await duplicate({ requestId })).status, 409);
  const copy = await duplicate();
  assert.equal(copy.status, 201);
  assert.equal(copy.data.form.templateSlug, original.templateSlug);
  assert.deepEqual(copy.data.form.recipientEmails, [recipient]);
  assert.equal((await duplicate()).data.form.id, copy.data.form.id);
  assert.notEqual(copy.data.form.accessKey, original.accessKey);
  assert.deepEqual((await server.call(`/forms?workspace=${workspace}`, { cookie })).data.forms.map(form => form.id), [copy.data.form.id, original.id]);

  assert.equal((await server.call(`/forms/${original.id}`, { cookie, method: "DELETE" })).status, 200);
  assert.equal((await create()).status, 410);
  assert.equal((await duplicate()).data.form.id, copy.data.form.id);
  assert.equal((await server.call(`/forms/${copy.data.form.id}`, { cookie, method: "DELETE" })).status, 200);
  assert.equal((await duplicate()).status, 410);
  assert.deepEqual((await server.call("/forms", { cookie })).data.forms, []);
});

test("reordering a large library preserves migrated ties and writes only changed positions", async t => {
  const server = await setup();
  t.after(() => server.close());
  const { account, cookie } = await signIn(server, "large-library@example.test");
  const { db, pack } = server.store;
  const library = Array.from({ length: 507 }, () => randomUUID());
  const insert = db.prepare(`
    INSERT INTO forms (id, workspace, access_key, name, recipient_email, settings, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  const now = Date.now();
  for (const [position, id] of library.entries()) {
    insert.run(id, account.workspace.id, randomUUID(), `Form ${position}`, account.user.email, pack({}), new Date(now - position).toISOString());
  }
  db.exec(`
    CREATE TEMP TABLE form_order_writes (form_id TEXT);
    CREATE TEMP TRIGGER log_form_order AFTER UPDATE OF sort_order ON forms
    BEGIN INSERT INTO form_order_writes (form_id) VALUES (NEW.id); END;
  `);
  const writes = () => db.prepare("SELECT count(*) AS count FROM form_order_writes").get().count;
  const move = (id, relativeTo, placement) => server.call(`/forms/${id}/reorder`, { cookie, json: { relativeTo, placement } });

  const unchanged = await move(library[0], library[1], "before");
  assert.equal(unchanged.status, 200);
  assert.deepEqual(unchanged.data.forms.map(form => form.id), library);
  assert.equal(writes(), 0);

  const first = library.at(-1);
  const changed = await move(first, library[0], "before");
  assert.equal(changed.status, 200);
  assert.deepEqual(changed.data.forms.map(form => form.id), [first, ...library.slice(0, -1)]);
  assert.equal(writes(), library.length - 1);
  db.exec("DELETE FROM form_order_writes");

  const original = await move(first, library.at(-2), "after");
  assert.equal(original.status, 200);
  assert.deepEqual(original.data.forms.map(form => form.id), library);
  assert.equal(writes(), library.length);
  db.exec("DELETE FROM form_order_writes");

  const neighbors = await move(library[0], library[1], "after");
  assert.equal(neighbors.status, 200);
  assert.deepEqual(neighbors.data.forms.map(form => form.id), [library[1], library[0], ...library.slice(2)]);
  assert.equal(writes(), 2);
});

test("forms with incomplete stored settings use defaults for editing, copying, and submission", async t => {
  const server = await setup();
  t.after(() => server.close());
  const { cookie } = await signIn(server, "stored-settings@example.test");
  const original = await createForm(server, cookie, "Older contact form");
  const { db, pack } = server.store;
  const replaceSettings = db.prepare("UPDATE forms SET settings = ? WHERE id = ?");
  const formPath = "/forms/" + original.id;
  const submit = (key, host = "local.example.test") => server.call("/submit/" + key, {
    origin: "https://" + host, json: { message: "Contact form test" },
  });

  replaceSettings.run(pack({ websiteUrl: "https://local.example.test/contact" }), original.id);
  const submitted = await submit(original.accessKey);
  assert.equal(submitted.status, 200);
  assert.ok(submitted.data.submissionId);

  const copy = await server.call(formPath + "/duplicate", { cookie, json: {} });
  assert.equal(copy.status, 201);
  assert.equal(copy.data.form.websiteUrl, "https://local.example.test/contact");
  assert.ok((await submit(copy.data.form.accessKey)).data.submissionId);

  const edit = (name, starred) => server.call(formPath, { method: "PATCH", cookie, json: { name, starred } });
  const updated = await edit("Renamed older form", true);
  assert.equal(updated.status, 200);
  assert.equal(updated.data.form.captchaProvider, "none");
  assert.equal(updated.data.form.starred, true);

  replaceSettings.run(pack({ domains: ["local.example.test"], captchaProvider: "hcaptcha", captchaSiteKey: "site", captchaSecret: "fixture" }), original.id);
  const protectedForm = await edit("Renamed protected form", false);
  assert.equal(protectedForm.status, 200);
  assert.equal(protectedForm.data.form.captchaProvider, "hcaptcha");
  assert.equal(protectedForm.data.form.hasCaptchaSecret, true);
  assert.equal((await submit(original.accessKey, "other.example.test")).status, 403);
  assert.equal((await submit(original.accessKey)).status, 400);
});

test("stale linked email confirmations cannot cancel a fresh code or a newly verified recipient", async t => {
  const server = await setup();
  t.after(() => server.close());
  const { cookie } = await signIn(server, "linked-owner@example.test");
  const address = "linked-inbox@example.test";
  const path = "/workspace/notification-addresses";
  const request = () => server.call(path + "/request", { cookie, json: { email: address } });
  const remove = revision => server.call(path, { method: "DELETE", cookie, json: { email: address, revision } });

  const first = await request();
  assert.equal(first.status, 200);
  const old = first.data.pending[0];
  assert.equal(old.email, address);
  assert.match(old.removalRevision, /^[a-zA-Z0-9_-]{43}$/);
  const resent = await request();
  assert.equal(resent.status, 200);
  const recent = resent.data.pending[0];
  assert.notEqual(recent.removalRevision, old.removalRevision);
  assert.equal((await remove(old.removalRevision)).status, 409);

  const verified = await server.call(path + "/verify", { cookie, json: { email: address, code: resent.data.devCode } });
  assert.equal(verified.status, 200);
  assert.equal((await remove(recent.removalRevision)).status, 409);
  const summary = await server.call(path, { cookie });
  const linked = summary.data.addresses.find(entry => entry.email === address);
  assert.equal(linked.member, false);
  assert.notEqual(linked.removalRevision, recent.removalRevision);
  assert.deepEqual(summary.data.pending, []);
  const removed = await remove(linked.removalRevision);
  assert.equal(removed.status, 200);
  assert.equal(removed.data.addresses.some(entry => entry.email === address), false);
});

test("a form keeps its selected template when reopened, edited, or duplicated", async t => {
  const server = await setup();
  t.after(() => server.close());
  const { cookie } = await signIn(server, "template-owner@example.test");
  const outsider = await signIn(server, "template-outsider@example.test");
  for (const { title, slug } of templates) {
    const form = await createForm(server, cookie, title, { templateSlug: slug });
    assert.equal(form.templateSlug, slug, title);
  }
  const plain = await createForm(server, cookie, "Plain contact form");
  assert.equal(Object.hasOwn(plain, "templateSlug"), false);
  const rejected = await server.call("/forms", { cookie, json: { name: "Unknown template", templateSlug: "unregistered-template" } });
  assert.equal(rejected.status, 400);

  const templateSlug = "multi-step-nps-form";
  const library = await server.call("/forms", { cookie });
  assert.equal(library.status, 200);
  const { id, accessKey } = library.data.forms.find(form => form.templateSlug === templateSlug);
  const path = `/forms/${id}`;
  const opened = await server.call(path, { cookie });
  assert.equal(opened.data.form.templateSlug, templateSlug);
  const renamed = await server.call(path, { method: "PATCH", cookie, json: { name: "Customer feedback" } });
  assert.equal(renamed.status, 200);
  assert.equal(renamed.data.form.templateSlug, templateSlug);
  const copy = await server.call(path + "/duplicate", { cookie, json: {} });
  assert.equal(copy.status, 201);
  assert.equal(copy.data.form.templateSlug, templateSlug);
  assert.notEqual(copy.data.form.accessKey, accessKey);
  assert.equal((await server.call(path, { cookie: outsider.cookie })).status, 404);
  assert.equal((await server.call(path + "/duplicate", { cookie: outsider.cookie, json: {} })).status, 404);
});

test("spam quarantine separates the inbox, exports, accounting, and workspace access", async t => {
  const server = await setup();
  t.after(() => server.close());
  const { cookie, account } = await signIn(server, "spam-owner@example.test");
  const outsider = await signIn(server, "spam-outsider@example.test");
  const form = await createForm(server, cookie, "Spam test");
  const apiPath = "/forms/" + form.id + "/submissions";
  const submit = fields => server.call("/submit", { json: { access_key: form.accessKey, ...fields } });

  const allowed = await submit({ email: "reader@example.test", message: "A genuine inquiry" });
  assert.equal(allowed.status, 200);
  const ordinaryId = allowed.data.submissionId;
  assert.ok(ordinaryId);
  const trapped = await submit({ message: "Hidden form input posted", botcheck: "filled" });
  assert.equal(trapped.status, 200);
  assert.equal(trapped.data.submissionId, null);
  const checked = await submit({ message: Array(12).fill("https://example.test").join(" ") });
  assert.equal(checked.status, 200);
  assert.equal(checked.data.submissionId, null);

  const inbox = await server.call(apiPath, { cookie });
  assert.equal(inbox.data.total, 1);
  assert.deepEqual(inbox.data.submissions.map(entry => entry.id), [ordinaryId]);
  const spam = await server.call(apiPath + "?folder=spam", { cookie });
  assert.equal(spam.data.total, 2);
  assert.equal(spam.data.spamHistoryDays, 7);
  const honeypot = spam.data.submissions.find(entry => entry.spamReason.includes("Honeypot"));
  assert.ok(honeypot);
  assert.equal(honeypot.deliveryStatus, "quarantined");
  assert.doesNotMatch((await server.call(apiPath + ".csv", { cookie })).data, /Hidden form input/);
  assert.match((await server.call(apiPath + ".csv?folder=spam", { cookie })).data, /Hidden form input/);
  assert.equal((await server.call(apiPath + "?folder=spam", { cookie: outsider.cookie })).status, 404);

  const move = (id, folder) => server.call(apiPath + "/" + id, { cookie, method: "PATCH", json: { folder } });
  assert.equal((await move(ordinaryId, "spam")).status, 200);
  assert.equal((await server.call(apiPath, { cookie })).data.total, 0);
  assert.equal((await move(ordinaryId, "inbox")).data.submission.spamAt, null);
  assert.equal((await server.call(apiPath, { cookie })).data.total, 1);

  server.store.db.prepare("UPDATE submissions SET spam_at = ? WHERE id = ?")
    .run(new Date(Date.now() - 8 * 86_400_000).toISOString(), honeypot.id);
  assert.equal((await server.call(apiPath + "/" + honeypot.id, { cookie })).status, 404);
  assert.equal((await server.call(apiPath + "?folder=spam", { cookie })).data.total, 1);
  server.store.db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(account.workspace.id);
  assert.equal((await server.call(apiPath + "?folder=spam", { cookie })).data.total, 2);
  assert.equal((await move(honeypot.id, "inbox")).status, 200);

  const summary = (await server.call("/dashboard", { cookie })).data;
  assert.equal(summary.totalSubmissions, 1);
  assert.equal(summary.totalSpam, 2);
  assert.equal(summary.activity.at(-1).spam, 2);
  assert.equal((await server.call("/me", { cookie })).data.workspace.submissionsUsed, 1);
  assert.equal((await server.call("/dashboard", { cookie: outsider.cookie })).data.totalSpam, 0);
  server.store.db.prepare("DELETE FROM usage WHERE workspace = ?").run(account.workspace.id);
  server.store.db.prepare("DELETE FROM spam_usage WHERE workspace = ?").run(account.workspace.id);
  assert.deepEqual((await server.call("/dashboard", { cookie })).data, {
    activity: [], totalSubmissions: 1, totalSpam: 2,
  });
});

test("workspace dashboard daily activity applies date boundaries, tenant scope and archive totals", async t => {
  const server = await setup({ RUNTIME_ROLE: "api" });
  t.after(() => server.close());
  const { cookie, account } = await signIn(server, "activity-owner@example.test");
  const outside = await signIn(server, "activity-outside@example.test");
  const first = await createForm(server, cookie, "First activity form");
  const second = await createForm(server, cookie, "Second activity form");
  const unrelated = await createForm(server, outside.cookie, "Outside activity form");
  const { id: workspace } = account.workspace;
  const dashboardOverview = `/dashboard?workspace=${workspace}&include=overview`;
  const overviewForms = (firstCount, secondCount) => [
    { id: second.id, name: second.name, active: true, createdAt: second.createdAt, submissionCount: secondCount },
    { id: first.id, name: first.name, active: true, createdAt: first.createdAt, submissionCount: firstCount },
  ];
  const initialOverview = (await server.call(dashboardOverview, { cookie })).data;
  assert.equal(initialOverview.formCount, 2);
  assert.deepEqual(initialOverview.forms, overviewForms(0, 0));
  const submit = (form, fields) => server.call("/submit", { json: { access_key: form.accessKey, ...fields } });
  assert.equal((await submit(first, { message: "Accepted entry" })).status, 200);
  assert.equal((await submit(first, { message: "Filtered entry", botcheck: "filled" })).status, 200);
  assert.equal(await server.analytics.flush(), 2);
  assert.equal((await submit(second, { message: "Pending rollup" })).status, 200);
  assert.equal((await submit(unrelated, { message: "Another workspace" })).status, 200);
  assert.deepEqual((await server.call(dashboardOverview, { cookie })).data.forms, overviewForms(1, 1));

  const activityPath = "/dashboard/activity";
  const getActivity = (days, user = cookie) => server.call(`${activityPath}?days=${days}`, { cookie: user });
  assert.equal((await server.call(activityPath)).status, 401);
  assert.equal((await getActivity(31)).status, 400);
  const { data: current } = await getActivity(7);
  assert.equal((await server.call(`${activityPath}?days=7&workspace=${workspace}`, { cookie: outside.cookie })).status, 409);
  assert.equal((await server.call(`/dashboard?workspace=${workspace}`, { cookie: outside.cookie })).status, 409);
  assert.equal((await server.call(dashboardOverview, { cookie: outside.cookie })).status, 409);
  assert.deepEqual((await server.call(`${activityPath}?days=7&workspace=${workspace}`, { cookie })).data, current);
  const now = Date.parse(current.end + "T00:00:00Z");
  const date = offset => new Date(now + offset * day).toISOString().slice(0, 10);
  const insert = server.store.db.prepare("INSERT INTO form_activity_daily (form_id, event_day, submissions, spam) VALUES (?, ?, ?, ?)");
  insert.run(first.id, date(-6), 1, 2);
  insert.run(second.id, date(-7), 3, 4);
  insert.run(first.id, date(-29), 5, 6);
  insert.run(first.id, date(-30), 7, 8);
  insert.run(first.id, date(1), 9, 10);
  const today = { date: date(0), submissions: 2, spam: 1 };
  const lastWeek = { date: date(-6), submissions: 1, spam: 2 };
  const week = { start: date(-6), end: date(0), days: [lastWeek, today] };
  const month = { start: date(-29), end: date(0), days: [
    { date: date(-29), submissions: 5, spam: 6 },
    { date: date(-7), submissions: 3, spam: 4 }, lastWeek, today,
  ] };
  assert.deepEqual((await getActivity(7)).data, week);
  assert.deepEqual((await getActivity(30)).data, month);
  const dashboardWeek = await server.call(dashboardOverview + "&days=7", { cookie });
  assert.deepEqual(dashboardWeek.data.dailyActivity, week);
  assert.equal(dashboardWeek.data.totalSubmissions, 2);
  assert.equal(dashboardWeek.data.usage.used, 2);
  assert.equal((await server.call(dashboardOverview + "&days=31", { cookie })).status, 400);
  assert.deepEqual((await getActivity(30, outside.cookie)).data.days, [{ date: date(0), submissions: 1, spam: 0 }]);
  const { data: monthly } = await server.call("/dashboard", { cookie });
  assert.equal(monthly.totalSubmissions, 2);
  assert.equal(monthly.totalSpam, 1);
  for (const form of [first, second]) {
    assert.equal((await server.call(`/forms/${form.id}`, { cookie, method: "DELETE" })).status, 200);
    assert.deepEqual((await getActivity(7)).data, week);
    assert.deepEqual((await getActivity(30)).data, month);
  }
  assert.equal(await server.analytics.flush(), 1);
  assert.deepEqual((await getActivity(7)).data, week);
  assert.deepEqual((await server.call("/dashboard", { cookie })).data, monthly);
  const { data: { usage } } = await server.call(`/dashboard/usage?workspace=${workspace}`, { cookie });
  assert.deepEqual((await server.call(dashboardOverview, { cookie })).data, { ...monthly, usage, formCount: 0, forms: [] });
});

test("dashboard and billing anchor monthly usage to the same UTC period", async t => {
  let now = Date.UTC(2026, 11, 31, 23, 59, 59);
  t.mock.method(Date, "now", () => now);
  const server = await setup({ RUNTIME_ROLE: "api" });
  t.after(() => server.close());
  const { cookie, account } = await signIn(server, "usage-window-owner@example.test");
  const outsider = await signIn(server, "usage-window-other@example.test");
  const { id: workspace } = account.workspace;
  const overview = "/dashboard?include=overview&workspace=" + workspace;
  const usage = "/dashboard/usage?workspace=" + workspace;
  const stats = server.store.db.prepare("INSERT INTO usage (workspace, period, count) VALUES (?, ?, ?)");
  stats.run(workspace, "2025-12", 4);
  stats.run(workspace, "2026-01", 5);
  stats.run(workspace, "2026-12", 7);
  stats.run(workspace, "2027-02", 9);
  stats.run(outsider.account.workspace.id, "2026-12", 40);
  assert.equal((await server.call(usage)).status, 401);
  assert.equal((await server.call(usage, { cookie: outsider.cookie })).status, 409);

  const { data: december } = await server.call(overview, { cookie });
  assert.deepEqual(december.activity.map(({ period }) => period), ["2026-01", "2026-12"]);
  assert.deepEqual(december.usage, { period: "2026-12", resetsAt: "2027-01-01T00:00:00.000Z", used: 7, limit: 250 });
  assert.deepEqual((await server.call(usage, { cookie })).data.usage, december.usage);
  assert.deepEqual((await server.call("/me", { cookie })).data.workspace.submissionUsage, december.usage);

  now += 1_000;
  const { data: january } = await server.call(overview, { cookie });
  assert.deepEqual(january.activity.map(({ period }) => period), ["2026-12"]);
  assert.deepEqual(january.usage, { period: "2027-01", resetsAt: "2027-02-01T00:00:00.000Z", used: 0, limit: 250 });
  assert.deepEqual((await server.call(usage, { cookie })).data.usage, january.usage);
  stats.run(workspace, "2027-01", 2);
  assert.deepEqual((await server.call(overview, { cookie })).data.usage, { ...january.usage, used: 2 });
  assert.deepEqual((await server.call(usage, { cookie })).data.usage, { ...january.usage, used: 2 });
});

test("dashboard moves activity across local day and month boundaries while preserving historical totals", async t => {
  const beforeMidnight = Date.parse("2026-05-31T18:29:59.000Z");
  t.mock.timers.enable({ apis: ["Date"], now: beforeMidnight });
  const server = await setup({ RUNTIME_ROLE: "api" });
  t.after(() => server.close());
  const { cookie, account } = await signIn(server, "local-history@example.test");
  const form = await createForm(server, cookie, "Local activity form");
  const workspace = account.workspace.id;
  const submit = fields => server.call("/submit", { json: { access_key: form.accessKey, ...fields } });
  assert.equal((await submit({ message: "Before local midnight" })).status, 200);
  assert.equal(await server.analytics.flush(), 1);
  t.mock.timers.setTime(beforeMidnight + 1_000);
  assert.equal((await submit({ message: "At local midnight" })).status, 200);
  assert.equal((await submit({ message: "Filtered after midnight", botcheck: "filled" })).status, 200);

  const db = server.store.db;
  await db.prepare("UPDATE usage SET count = count + 3 WHERE workspace = ? AND period = '2026-05'").run(workspace);
  await db.prepare("UPDATE form_activity_daily SET submissions = submissions + 3 WHERE form_id = ? AND event_day = '2026-05-31'").run(form.id);
  const localDays = "/dashboard/activity?days=7&timeZone=Asia%2FKolkata";
  const localMonths = "/dashboard?include=overview&days=7&timeZone=Asia%2FKolkata";
  const dayRows = [
    { date: "2026-05-31", submissions: 4, spam: 0 },
    { date: "2026-06-01", submissions: 1, spam: 1 },
  ];
  assert.deepEqual((await server.call(localDays, { cookie })).data, { start: "2026-05-26", end: "2026-06-01", days: dayRows });
  const { data: summary } = await server.call(localMonths, { cookie });
  assert.deepEqual(summary.dailyActivity, { start: "2026-05-26", end: "2026-06-01", days: dayRows });
  assert.equal(summary.activityPeriod, "2026-06");
  assert.deepEqual(summary.activity, [
    { period: "2026-05", submissions: 4, spam: 0 },
    { period: "2026-06", submissions: 1, spam: 1 },
  ]);
  assert.deepEqual(summary.usage, { period: "2026-05", resetsAt: "2026-06-01T00:00:00.000Z", used: 5, limit: 250 });
  assert.deepEqual((await server.call("/dashboard/activity?days=7&timeZone=America%2FLos_Angeles", { cookie })).data.days,
    [{ date: "2026-05-31", submissions: 5, spam: 1 }]);
  assert.equal((await server.call("/dashboard/activity?timeZone=Invalid%2FZone", { cookie })).status, 400);
  assert.equal(await server.analytics.flush(), 2);
  assert.equal((await server.call(`/forms/${form.id}`, { cookie, method: "DELETE" })).status, 200);
  assert.deepEqual((await server.call(localDays, { cookie })).data.days, dayRows);
});

test("local activity uses the offset on each side of a daylight-saving change", () => {
  const { start, end, transfers } = activityCalendar(Date.parse("2026-03-09T12:00:00Z"), "America/Los_Angeles", 2);
  assert.equal(start, "2026-03-08");
  assert.equal(end, "2026-03-09");
  assert.deepEqual(transfers, [
    ["2026-03-08T00:00", "2026-03-08T08:00", "2026-03-07", "2026-03-08"],
    ["2026-03-09T00:00", "2026-03-09T07:00", "2026-03-08", "2026-03-09"],
    ["2026-03-10T00:00", "2026-03-10T07:00", "2026-03-09", "2026-03-10"],
  ]);
});

test("CSV exports the full folder or only the chosen columns", async t => {
  const server = await setup({ DATA_ENCRYPTION_KEY: Buffer.alloc(32, 8).toString("base64") });
  t.after(() => server.close());
  const { cookie } = await signIn(server, "export-owner@example.test");
  const outsider = await signIn(server, "export-outsider@example.test");
  const form = await createForm(server, cookie, "Export test");
  const base = "/forms/" + form.id + "/submissions";
  const submit = fields => server.call("/submit", { json: { access_key: form.accessKey, ...fields } });
  assert.equal((await submit({ name: "Casey", email: "casey@example.test", score: "=2+2" })).status, 200);
  assert.equal((await submit({ name: "Quarantined", marker: "spam row", botcheck: "filled" })).status, 200);

  const list = await server.call(base + "/export-fields", { cookie });
  assert.deepEqual(list.data.columns.map(column => [column.id, column.selected]), [
    ["meta:created_at", true], ["meta:delivery_status", false],
    ["field:name", true], ["field:email", true], ["field:score", true],
  ]);
  const spamList = await server.call(base + "/export-fields?folder=spam", { cookie });
  assert.deepEqual(spamList.data.columns.map(column => column.id), [
    "meta:created_at", "meta:delivery_status", "field:name", "field:marker",
  ]);
  assert.equal((await server.call(base + "/export-fields", { cookie: outsider.cookie })).status, 404);

  const browserExportOptions = {
    method: "POST", origin: appOrigin,
    body: new URLSearchParams({ folder: "inbox", columns: JSON.stringify(["field:score", "field:name", "field:score"]) }),
  };
  const browserExportPath = base + ".csv?response=frame";
  const browserExport = await server.call(browserExportPath, { ...browserExportOptions, cookie });
  assert.equal(browserExport.status, 200);
  assert.match(browserExport.response.headers.get("Content-Disposition"), /forms4web-submissions\.csv/);
  assert.equal(browserExport.response.headers.get("X-Frame-Options"), "DENY");
  assert.equal(browserExport.data, "\"score\",\"name\"\r\n\"'=2+2\",\"Casey\"\r\n");

  const fullOptions = folder => ({ ...browserExportOptions, body: new URLSearchParams({ folder, mode: "all" }) });
  for (const [folder, filename, matching, excluded] of [
    ["inbox", "forms4web-submissions.csv", "Casey", "spam row"],
    ["spam", "forms4web-spam.csv", "spam row", "Casey"],
  ]) {
    const full = await server.call(browserExportPath, { ...fullOptions(folder), cookie });
    assert.equal(full.status, 200);
    assert.ok(full.response.headers.get("Content-Disposition").includes(filename));
    assert.equal(full.response.headers.get("X-Frame-Options"), "DENY");
    assert.equal(full.data, (await server.call(base + ".csv?folder=" + folder, { cookie })).data);
    assert.match(full.data, /"id","created_at","delivery_status",.*,"fields_json"/);
    assert.ok(full.data.includes(matching));
    assert.ok(!full.data.includes(excluded));
  }
  assert.equal((await server.call(browserExportPath, { ...fullOptions("inbox"), cookie: outsider.cookie })).status, 404);
  const noFullSession = await server.call(browserExportPath, fullOptions("inbox"));
  assert.equal(noFullSession.status, 401);
  assert.match(noFullSession.data, /data-export-error="401">Sign in to continue\./);
  assert.equal((await server.call(browserExportPath, { ...fullOptions("inbox"), cookie, origin: "https://example.test" })).status, 403);

  const missingSession = await server.call(browserExportPath, browserExportOptions);
  assert.equal(missingSession.status, 401);
  assert.equal(missingSession.response.headers.get("X-Frame-Options"), "SAMEORIGIN");
  assert.match(missingSession.response.headers.get("Content-Security-Policy"), /default-src 'none'; frame-ancestors 'self'/);
  assert.match(missingSession.response.headers.get("Content-Type"), /^text\/html/);
  assert.equal(missingSession.response.headers.has("Content-Disposition"), false);
  assert.match(missingSession.data, /data-export-error="401">Sign in to continue\./);
  const invalidFields = await server.call(browserExportPath, {
    ...browserExportOptions, cookie, body: new URLSearchParams({ columns: "unexpected" }),
  });
  assert.equal(invalidFields.status, 400);
  assert.match(invalidFields.data, /data-export-error="400">Choose valid fields to export\./);
  const outsideExport = await server.call(browserExportPath, {
    ...browserExportOptions, cookie, origin: "https://example.test",
  });
  assert.equal(outsideExport.status, 403);
  assert.equal(outsideExport.response.headers.get("X-Frame-Options"), "DENY");
  assert.equal(typeof outsideExport.data.error, "string");

  const spam = await server.call(base + ".csv", { cookie, json: { folder: "spam", columns: ["field:marker"] } });
  assert.equal(spam.data, "\"marker\"\r\n\"spam row\"\r\n");
  assert.equal((await server.call(base + ".csv", { cookie, json: { columns: [] } })).status, 400);
  assert.equal((await server.call(base + ".csv", { cookie, origin: "https://example.test", json: { columns: ["field:name"] } })).status, 403);
  assert.match((await server.call(base + ".csv", { cookie })).data, /fields_json/);

  const sameTime = new Date(Date.now() - 10_000).toISOString();
  const insert = server.store.db.prepare("INSERT INTO submissions (id, form_id, fields, created_at) VALUES (?, ?, ?, ?)");
  for (let index = 0; index < 55; index++) {
    const name = "Batch entry " + index;
    insert.run("batch-" + String(index).padStart(2, "0"), form.id, server.store.pack({ name }), sameTime);
  }
  const paged = await server.call(base + ".csv", { cookie, json: { columns: ["field:name"] } });
  assert.deepEqual(paged.data.trimEnd().split("\r\n"), [
    "\"name\"", "\"Casey\"", ...Array.from({ length: 55 }, (_, index) => "\"Batch entry " + (54 - index) + "\""),
  ]);
  const pagedFull = await server.call(browserExportPath, { ...fullOptions("inbox"), cookie });
  const fullLines = pagedFull.data.trimEnd().split("\r\n");
  assert.equal(fullLines.length, 57);
  assert.match(fullLines.at(-1), /Batch entry 0/);
});

test("filtered CSV exports match mailbox search across pages and preserve its date order", async t => {
  const server = await setup({ RUNTIME_ROLE: "api", DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
  t.after(() => server.close());
  const { account, cookie } = await signIn(server, "filtered-csv@example.test");
  const form = await createForm(server, cookie, "Filtered export");
  const base = `/forms/${form.id}/submissions`;
  const { db, pack } = server.store;
  const now = Date.now();
  const date = days => new Date(now + days * day).toISOString();
  const insert = db.prepare(`INSERT INTO submissions (id, form_id, fields, created_at, expires_at, spam_at, delivery_status)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const add = (id, fields, { created = -2, expires = 30, spam = null, status = "delivered" } = {}) =>
    insert.run(id, form.id, pack(fields), date(created), date(expires), spam === null ? null : date(spam), status);
  for (let index = 0; index < 55; index++) {
    add(`matching-${String(index).padStart(2, "0")}`, { name: `Match ${index}`, message: "Résumé target" });
  }
  add("wrong-field", { name: "Wrong field", message: "Other", outsideOnly: "Résumé target" });
  add("failed", { name: "Failed delivery", message: "Résumé target" }, { status: "failed" });
  add("older", { name: "Outside dates", message: "Résumé target" }, { created: -9 });
  add("expired", { name: "Expired", message: "Résumé target" }, { expires: -1 });
  add("spam-first", { name: "Flagged first", message: "Résumé target" }, { created: -5, spam: -4, status: "quarantined" });
  add("spam-second", { name: "Flagged second", message: "Résumé target" }, { created: -10, spam: -1, status: "quarantined" });
  add("old-spam", { name: "Flagged outside dates", message: "Résumé target" }, { created: -12, spam: -9, status: "quarantined" });

  const filters = { sort: "oldest", days: 7, delivery: "delivered", q: "  RE\u0301SUME\u0301 target  ", field: "message" };
  const page = await server.call(base + "/search", { cookie, json: { ...filters, limit: 1, offset: 51 } });
  assert.equal(page.status, 200);
  assert.equal(page.data.total, 55);
  assert.deepEqual(page.data.submissions.map(row => row.id), ["matching-51"]);

  const downloadPath = base + `.csv?response=frame&workspace=${account.workspace.id}`;
  const columns = ["field:name", "meta:delivery_status"];
  const hiddenForm = new URLSearchParams({ folder: "inbox", columns: JSON.stringify(columns), filters: JSON.stringify(filters) });
  const selected = await server.call(downloadPath, { method: "POST", origin: appOrigin, cookie, body: hiddenForm });
  assert.equal(selected.status, 200);
  assert.deepEqual(selected.data.trimEnd().split("\r\n"), [
    '"name","Delivery status"', ...Array.from({ length: 55 }, (_, index) => `"Match ${index}","delivered"`),
  ]);

  const download = json => server.call(downloadPath, { cookie, json });
  const matching = await download({ mode: "all", filters });
  assert.equal(matching.status, 200);
  assert.equal(matching.data.trimEnd().split("\r\n").length, 56);
  assert.doesNotMatch(matching.data, /outsideOnly|Expired/);
  const full = await download({ mode: "all" });
  assert.equal(full.status, 200);
  assert.match(full.data, /outsideOnly/);
  assert.doesNotMatch(full.data, /Expired|Flagged/);

  const spam = await download({ folder: "spam", columns: ["field:name"], filters: { ...filters, delivery: "quarantined" } });
  assert.equal(spam.status, 200);
  assert.equal(spam.data, '"name"\r\n"Flagged first"\r\n"Flagged second"\r\n');
  assert.equal((await download({ columns, filters: { offset: 1 } })).status, 400);
  assert.equal((await download({ columns, filters: { field: "message" } })).status, 400);
  assert.equal((await server.call(base + `.csv?workspace=${randomUUID()}`, { cookie, json: { columns, filters } })).status, 409);
  assert.equal((await server.call(base + `/export-fields?workspace=${randomUUID()}`, { cookie })).status, 409);
});

test("selected submission export and moderation enforce the current folder as a batch", async t => {
  const server = await setup({ RUNTIME_ROLE: "api", DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
  t.after(() => server.close());
  const { account, cookie } = await signIn(server, "bulk-submissions-owner@example.test");
  const member = await signIn(server, "bulk-submissions-reader@example.test");
  const form = await createForm(server, cookie, "Inbox batch actions", { retentionDays: 30 });
  const otherForm = await createForm(server, cookie, "Unrelated form");
  const workspace = account.workspace.id;
  const base = `/forms/${form.id}/submissions`;
  const { db, pack } = server.store;
  const asOf = Date.now();
  const date = days => new Date(asOf + day * days).toISOString();
  const seed = db.prepare("INSERT INTO submissions (id, form_id, fields, created_at, delivery_status, expires_at, spam_at) VALUES (?, ?, ?, ?, ?, ?, ?)");
  const add = (id, name, { formId = form.id, created = -1, status = "delivered", expires = 40, spamAt = null } = {}) => {
    seed.run(id, formId, pack({ name }), date(created), status, date(expires), spamAt);
    return id;
  };
  const first = (await server.call("/submit", { json: { access_key: form.accessKey, name: "First" } })).data.submissionId;
  assert.ok(first);
  const second = add(randomUUID(), "Second");
  const other = add(randomUUID(), "Another form", { formId: otherForm.id });
  const expired = add(randomUUID(), "Expired", { expires: -1 });
  const quarantined = add("quarantined-a", "Quarantined", { status: "quarantined", spamAt: date(-1) });
  const pastRetention = add("quarantined-z", "Past retention", { created: -35, status: "quarantined", spamAt: date(-1) });
  const outsideHistory = add(randomUUID(), "Outside visible history", { created: -35, spamAt: date(-1) });
  const csvPath = base + `.csv?workspace=${workspace}`;
  const bulkPath = base + `/bulk?workspace=${workspace}`;
  const row = id => db.prepare("SELECT spam_at, delivery_status FROM submissions WHERE id = ?").get(id);
  const queue = id => db.prepare("SELECT status FROM dispatch_jobs WHERE submission_id = ? AND kind = 'submission-email'").get(id).status;
  const download = (ids, options = {}, session = cookie) => server.call(csvPath, {
    cookie: session, json: { ids, columns: ["field:name"], ...options },
  });
  const moderate = (action, folder, ids, session = cookie) => server.call(bulkPath, { cookie: session, json: { action, folder, ids } });

  const chosen = await server.call(csvPath + "&response=frame", { cookie, origin: appOrigin, method: "POST", body: new URLSearchParams({
    folder: "inbox", ids: JSON.stringify([second, first, second]), columns: JSON.stringify(["field:name"]),
  }) });
  assert.equal(chosen.status, 200);
  assert.equal(chosen.data, '"name"\r\n"Second"\r\n"First"\r\n');
  for (const unavailable of [other, expired, quarantined, randomUUID()]) {
    const stale = await download([first, unavailable]);
    assert.equal(stale.status, 404);
    assert.equal(stale.response.headers.has("Content-Disposition"), false);
    assert.equal((await moderate("delete", "inbox", [first, unavailable])).status, 404);
    assert.equal(row(first).spam_at, null);
  }
  assert.equal((await download([first], { filters: { days: 7 } })).status, 400);
  assert.equal((await download([])).status, 400);
  assert.equal((await moderate("restore", "inbox", [first])).status, 400);

  db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'member')").run(workspace, member.account.user.id);
  assert.equal((await server.call("/workspace/switch", { cookie: member.cookie, json: { id: workspace } })).status, 200);
  assert.equal((await download([first], {}, member.cookie)).status, 200);
  assert.equal((await moderate("spam", "inbox", [first], member.cookie)).status, 403);
  assert.equal((await server.call(base + `/bulk?workspace=${randomUUID()}`, { cookie, json: { action: "spam", ids: [first] } })).status, 409);

  assert.equal(queue(first), "queued");
  const mark = await moderate("spam", "inbox", [first, second, first]);
  assert.deepEqual(mark.data, { changed: 2, outsideHistory: 0 });
  assert.equal(row(first).spam_at, row(second).spam_at);
  assert.equal(queue(first), "canceled");
  assert.equal(row(first).delivery_status, "canceled");
  assert.equal((await download([first])).status, 404);
  assert.equal((await download([second, first], { folder: "spam" })).data, '"name"\r\n"Second"\r\n"First"\r\n');

  assert.equal((await moderate("restore", "spam", [quarantined, pastRetention])).status, 409);
  assert.equal(row(quarantined).spam_at, date(-1));
  assert.equal(row(quarantined).delivery_status, "quarantined");
  const restored = await moderate("restore", "spam", [first, second, quarantined, outsideHistory]);
  assert.deepEqual(restored.data, { changed: 4, outsideHistory: 1 });
  assert.equal(row(quarantined).delivery_status, "restored");
  assert.equal(queue(first), "canceled");

  const attachment = randomUUID();
  db.prepare("INSERT INTO attachments (id, submission_id, workspace, file_name, content_type, size, content) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(attachment, first, workspace, "fixture.txt", "text/plain", 1, pack("QQ=="));
  assert.deepEqual((await moderate("delete", "inbox", [first, second])).data, { changed: 2, outsideHistory: 0 });
  assert.equal(row(first), undefined);
  assert.equal(row(second), undefined);
  assert.ok(row(other));
  assert.ok(row(quarantined));
  assert.equal(db.prepare("SELECT id FROM attachments WHERE id = ?").get(attachment), undefined);
});

test("spam counts respect retention and folder visits are private to each viewer and form", async t => {
  const server = await setup({ RUNTIME_ROLE: "api" });
  t.after(() => server.close());
  const { account, cookie } = await signIn(server, "spam-status-owner@example.test");
  const teammate = await signIn(server, "spam-status-teammate@example.test");
  const outsider = await signIn(server, "spam-status-outsider@example.test");
  const form = await createForm(server, cookie, "Spam status");
  const otherForm = await createForm(server, cookie, "Separate spam status");
  const workspace = account.workspace.id;
  const path = `/forms/${form.id}/submissions`;
  const statusPath = path + "/spam-status";
  const { db, pack } = server.store;
  const now = Date.now();
  const date = days => new Date(now + days * day).toISOString();
  const insert = db.prepare(`INSERT INTO submissions (id, form_id, fields, created_at, spam_at, expires_at, delivery_status)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  function add({ formId = form.id, created = -2, flagged, expires = 30 } = {}) {
    const id = randomUUID();
    insert.run(id, formId, pack({ message: "Spam notice fixture" }), date(created), flagged === undefined ? null : date(flagged),
      date(expires), flagged === undefined ? "delivered" : "quarantined");
    return id;
  }
  const older = add({ flagged: -2 });
  const newer = add({ created: -45, flagged: -1 });
  const incoming = add();
  add({ flagged: -8 });
  add({ flagged: -1, expires: -0.5 });
  add({ flagged: 1 });
  add({ formId: otherForm.id, flagged: -1 });

  const status = (session = cookie, url = statusPath) => server.call(url, { cookie: session });
  const view = (through, session = cookie) => server.call(statusPath + `?workspace=${workspace}`, { cookie: session, json: { through } });
  assert.deepEqual((await status()).data, { total: 2, firstNewAt: date(-2) });
  assert.equal((await status(outsider.cookie)).status, 404);
  assert.equal((await view(date(-2), outsider.cookie)).status, 409);
  assert.equal((await server.call(statusPath, { cookie: outsider.cookie, json: { through: date(-2) } })).status, 404);
  assert.equal((await server.call(statusPath, { cookie, origin: "https://outside.example.test", json: { through: date(-2) } })).status, 403);
  assert.equal((await view("bad timestamp")).status, 400);

  const firstVisit = await server.call(path + "?folder=spam", { cookie });
  assert.deepEqual(firstVisit.data.submissions.map(row => row.id), [newer, older]);
  assert.deepEqual((await status()).data, { total: 2, firstNewAt: date(-2) });
  assert.deepEqual((await view(date(-2))).data, { viewedThrough: date(-2) });
  assert.deepEqual((await status()).data, { total: 2, firstNewAt: date(-1) });

  const moved = await server.call(`${path}/${incoming}`, { cookie, method: "PATCH", json: { folder: "spam" } });
  assert.ok(moved.data.submission.spamAt > firstVisit.data.observedThrough);
  const marked = await view(firstVisit.data.observedThrough);
  assert.deepEqual(marked.data, { viewedThrough: firstVisit.data.observedThrough });
  assert.deepEqual((await status()).data, { total: 3, firstNewAt: moved.data.submission.spamAt });
  assert.deepEqual((await view(date(-2))).data, marked.data);
  assert.deepEqual((await status()).data, { total: 3, firstNewAt: moved.data.submission.spamAt });
  const secondVisit = await server.call(path + "/search", { cookie, json: { folder: "spam", q: "fixture" } });
  assert.equal((await view(secondVisit.data.observedThrough)).status, 200);
  assert.deepEqual((await status()).data, { total: 3, firstNewAt: null });
  assert.deepEqual((await status(cookie, `/forms/${otherForm.id}/submissions/spam-status`)).data, { total: 1, firstNewAt: date(-1) });

  db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'member')").run(workspace, teammate.account.user.id);
  assert.equal((await server.call("/workspace/switch", { cookie: teammate.cookie, json: { id: workspace } })).status, 200);
  assert.deepEqual((await status(teammate.cookie)).data, { total: 3, firstNewAt: date(-2) });
  assert.equal((await view(secondVisit.data.observedThrough, teammate.cookie)).status, 200);
  assert.deepEqual((await status(teammate.cookie)).data, { total: 3, firstNewAt: null });
  assert.equal((await server.call(`/forms/${form.id}`, { method: "DELETE", cookie })).status, 200);
  assert.equal(db.prepare("SELECT count(*) AS total FROM spam_folder_views WHERE form_id = ?").get(form.id).total, 0);
});

test("dashboard history filters retained submissions consistently across forms, inbox, and CSV", async t => {
  const server = await setup({ DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
  t.after(() => server.close());
  const { account, cookie } = await signIn(server, "dashboard-history@example.test");
  const form = await createForm(server, cookie, "Extended storage");
  const formPath = "/forms/" + form.id;
  const base = formPath + "/submissions";
  const now = Date.now();
  const date = days => new Date(now + days * day).toISOString();
  const { db, pack } = server.store;
  const insert = db.prepare("INSERT INTO submissions (id, form_id, fields, created_at, expires_at, spam_at) VALUES (?, ?, ?, ?, ?, ?)");
  const add = (age, fields, expiry, spamAt = null) => {
    const submissionId = randomUUID();
    insert.run(submissionId, form.id, pack(fields), date(-age), date(expiry), spamAt);
    return submissionId;
  };
  const recent = add(1, { message: "Visible inbox row" }, 730);
  const older = add(45, { old_field: "Visible after upgrade" }, 730);
  const archived = add(400, { archive_field: "Retained archive row" }, 730);
  const spam = add(45, { spam_field: "Recently marked spam" }, 730, date(-1));
  add(2, { expired_field: "Expired row" }, -1);
  const get = path => server.call(path, { cookie });

  const inbox = await get(base);
  assert.equal(inbox.status, 200);
  assert.deepEqual(inbox.data.submissions.map(row => row.id), [recent]);
  assert.equal(inbox.data.total, 1);
  assert.equal(inbox.data.folderTotal, 1);
  assert.equal((await get(formPath)).data.form.submissionCount, 1);
  assert.equal((await get("/forms")).data.forms[0].submissionCount, 1);
  assert.equal((await get(base + "/" + older)).status, 404);
  assert.equal((await server.call(base + "/" + older, { method: "DELETE", cookie })).status, 404);
  assert.ok(db.prepare("SELECT 1 FROM submissions WHERE id = ?").get(older));
  assert.equal((await get(base + "/" + spam)).status, 200);
  assert.deepEqual((await get(base + "?folder=spam")).data.submissions.map(row => row.id), [spam]);
  assert.deepEqual((await get(base + "/export-fields")).data.columns.map(column => column.id), [
    "meta:created_at", "meta:delivery_status", "field:message",
  ]);
  assert.doesNotMatch((await get(base + ".csv")).data, /old_field|archive_field|expired_field|spam_field/);
  const selected = await server.call(base + ".csv", { cookie, json: { columns: ["field:old_field"] } });
  assert.equal(selected.data, '"old_field"\r\n""\r\n');

  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(account.workspace.id);
  assert.equal((await get(formPath)).data.form.submissionCount, 2);
  assert.deepEqual((await get(base)).data.submissions.map(row => row.id), [recent, older]);
  assert.match((await get(base + ".csv")).data, /Visible after upgrade/);
  assert.equal((await get(base + "/" + older)).status, 200);
  assert.equal((await get(base + "/" + archived)).status, 404);
  const { data: { token } } = await server.call("/workspace/api-keys", { cookie, json: { name: "Read retained submissions" } });
  assert.deepEqual((await server.call("/v1" + base, { token })).data.submissions.map(row => row.id), [recent, older, archived]);
  assert.equal((await server.call("/v1" + formPath, { token })).data.form.submissionCount, 3);
  assert.equal((await server.call("/v1" + base + "/" + archived, { token })).status, 200);

  db.prepare("UPDATE workspaces SET plan = 'free' WHERE id = ?").run(account.workspace.id);
  const restored = await server.call(base + "/" + spam, { cookie, method: "PATCH", json: { folder: "inbox" } });
  assert.equal(restored.status, 200);
  assert.equal(restored.data.submission.spamAt, null);
  assert.equal(restored.data.inDashboardHistory, false);
  assert.equal((await get(base + "/" + spam)).status, 404);
});

test("inbox sorting and filters apply before pagination and preserve the folder total", async t => {
  const server = await setup();
  t.after(() => server.close());
  const { cookie } = await signIn(server, "filter-owner@example.test");
  const form = await createForm(server, cookie, "Filter test");
  const submit = message => server.call("/submit", { json: { access_key: form.accessKey, message } });
  const older = (await submit("Older entry")).data.submissionId;
  const recent = (await submit("Recent entry")).data.submissionId;
  server.store.db.prepare("UPDATE submissions SET created_at = ?, delivery_status = 'failed' WHERE id = ?")
    .run(new Date(Date.now() - 10 * 86_400_000).toISOString(), older);
  const base = "/forms/" + form.id + "/submissions";

  const chronological = await server.call(base + "?sort=oldest&limit=1", { cookie });
  assert.equal(chronological.data.submissions[0].id, older);
  assert.equal(chronological.data.total, 2);
  const newest = await server.call(base + "?limit=1", { cookie });
  assert.equal(newest.data.submissions[0].id, recent);

  const lastWeek = await server.call(base + "?days=7", { cookie });
  assert.deepEqual(lastWeek.data.submissions.map(entry => entry.id), [recent]);
  assert.equal(lastWeek.data.total, 1);
  assert.equal(lastWeek.data.folderTotal, 2);
  const failed = await server.call(base + "?delivery=failed", { cookie });
  assert.deepEqual(failed.data.submissions.map(entry => entry.id), [older]);
  const none = await server.call(base + "?days=7&delivery=failed", { cookie });
  assert.equal(none.data.total, 0);
  assert.equal(none.data.folderTotal, 2);
  assert.equal((await server.call(base + "?sort=unsupported", { cookie })).status, 400);
});

test("inbox search scans retained fields across pages and respects folder, filters, and workspace access", async t => {
  const server = await setup({ DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
  t.after(() => server.close());
  const { cookie } = await signIn(server, "full-search@example.test");
  const other = await signIn(server, "other-search@example.test");
  const form = await createForm(server, cookie, "Full inbox search");
  const base = `/forms/${form.id}/submissions`;
  const { db, pack } = server.store;
  const now = Date.now();
  const date = (days, seconds = 0) => new Date(now + days * day + seconds * 1000).toISOString();
  const add = db.prepare(`INSERT INTO submissions (id, form_id, fields, created_at, expires_at, spam_at, delivery_status)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  for (let index = 0; index < 105; index++) {
    add.run(randomUUID(), form.id, pack({ message: "Other enquiry" }), date(-1), date(10), null, "queued");
  }
  const newest = randomUUID();
  const earliest = randomUUID();
  const marked = randomUUID();
  add.run(newest, form.id, pack({ company: "Café Studio" }), date(-2), date(10), null, "delivered");
  add.run(earliest, form.id, pack({ notes: ["Follow up", "CAFE\u0301 account"] }), date(-8), date(10), null, "failed");
  add.run(randomUUID(), form.id, pack({ company: "Café archive" }), date(-40), date(10), null, "delivered");
  add.run(randomUUID(), form.id, pack({ company: "Café expired" }), date(-5), date(0, -1), null, "delivered");
  add.run(marked, form.id, pack({ company: "Café spam" }), date(-6), date(10), date(-3), "quarantined");
  add.run(randomUUID(), form.id, pack({ company: "Café old spam" }), date(-10), date(10), date(-9), "quarantined");

  const search = (filters = {}, options = {}) => server.call(base + "/search", {
    cookie, origin: appOrigin, json: { q: "  ＣＡＦÉ  ", ...filters }, ...options,
  });
  const first = await search({ limit: 1 });
  assert.equal(first.status, 200);
  assert.equal(first.response.headers.get("cache-control"), "no-store");
  assert.deepEqual(first.data.submissions.map(row => row.id), [newest]);
  assert.equal(first.data.total, 2);
  assert.equal(first.data.folderTotal, 107);
  assert.deepEqual((await search({ limit: 1, offset: 1 })).data.submissions.map(row => row.id), [earliest]);
  assert.deepEqual((await search({ sort: "oldest" })).data.submissions.map(row => row.id), [earliest, newest]);
  const notes = await search({ field: "notes", limit: 1 });
  assert.equal(notes.data.total, 1);
  assert.deepEqual(notes.data.submissions.map(row => row.id), [earliest]);
  assert.deepEqual((await search({ field: "company" })).data.submissions.map(row => row.id), [newest]);
  assert.equal((await search({ field: "message" })).data.total, 0);
  assert.equal((await search({ days: 7, delivery: "failed" })).data.total, 0);
  assert.deepEqual((await search({ delivery: "delivered" })).data.submissions.map(row => row.id), [newest]);
  assert.deepEqual((await search({ folder: "spam" })).data.submissions.map(row => row.id), [marked]);
  assert.deepEqual((await search({ folder: "spam", field: "company" })).data.submissions.map(row => row.id), [marked]);
  assert.equal((await search({ field: "" })).status, 400);
  assert.equal((await search({ q: " " })).status, 400);
  assert.equal((await search({}, { origin: "https://outside.example.test" })).status, 403);
  assert.equal((await search({}, { cookie: other.cookie })).status, 404);
  assert.equal((await search({}, { cookie: undefined })).status, 401);
});

test("form editors can send a named setup test while public CAPTCHA and domain policies still apply", async t => {
  const server = await setup();
  t.after(() => server.close());
  const email = "setup-test-owner@example.test";
  const { cookie } = await signIn(server, email);
  const outsider = await signIn(server, "setup-test-outsider@example.test");
  const form = await createForm(server, cookie, "Restricted site", {
    domains: ["site.example.test"], captchaProvider: "hcaptcha",
    captchaSecret: "test-secret", captchaSiteKey: "test-site-key",
  });
  const formPath = "/forms/" + form.id;
  const path = formPath + "/test-submission";
  const sample = { message: "Confirm delivery from setup." };
  assert.equal((await server.call(path, { json: sample })).status, 401);
  assert.equal((await server.call(path, { cookie: outsider.cookie, json: sample })).status, 404);
  assert.equal((await server.call(path, { cookie, origin: "https://site.example.test", json: sample })).status, 403);
  assert.equal((await server.call(path, { cookie, json: { ...sample, email: "other@example.test" } })).status, 400);
  assert.equal((await server.call("/submit", { json: { ...sample, access_key: form.accessKey } })).status, 403);
  assert.equal((await server.call("/submit", { origin: "https://site.example.test", json: { ...sample, access_key: form.accessKey } })).status, 400);

  const result = await server.call(path, { cookie, origin: appOrigin, json: sample });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  const { submission } = (await server.call(formPath + "/submissions/" + result.data.submissionId, { cookie })).data;
  assert.deepEqual(submission.fields, { name: "Form setup test", email, subject: "Forms4Web test submission", ...sample });
  assert.equal((await server.call("/me", { cookie })).data.workspace.submissionsUsed, 1);
  assert.equal((await server.call(formPath, { method: "PATCH", cookie, json: { active: false } })).status, 200);
  assert.equal((await server.call(path, { cookie, json: sample })).status, 404);
});

test("submission delivery snapshot is private, respects retention, and tracks active jobs", async t => {
  const server = await setup({ RUNTIME_ROLE: "api", DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
  t.after(() => server.close());
  const { cookie } = await signIn(server, "delivery-snapshot-owner@example.test");
  const outsider = await signIn(server, "delivery-snapshot-outsider@example.test");
  const form = await createForm(server, cookie, "Delivery snapshot");
  const otherForm = await createForm(server, cookie, "Same workspace, different form");
  const { db, pack } = server.store;
  const now = Date.now();
  const retryTime = now + 60_000;
  const insertSubmission = db.prepare(`
    INSERT INTO submissions (id, form_id, fields, created_at, expires_at, spam_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const addSubmission = (age, expires, spamAt = null) => {
    const id = randomUUID();
    insertSubmission.run(id, form.id, pack({ message: "private submission text" }),
      new Date(now - age * day).toISOString(), new Date(now + expires * day).toISOString(), spamAt);
    return id;
  };
  const submissionId = addSubmission(1, 1);
  const insertJob = db.prepare(`
    INSERT INTO dispatch_jobs (id, kind, payload, submission_id, available_at, expires_at, attempts, lease_token, status, finished_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const addJob = (kind, { attempts = 0, availableAt = now, lease = null, label, status = "queued" } = {}) => {
    const job = { id: randomUUID(), kind, status, attempts };
    const payload = pack({ to: "private-recipient@example.test", body: "private delivery payload", label });
    insertJob.run(job.id, kind, payload, submissionId, availableAt, now + day, attempts, lease,
      status, status === "queued" ? null : now);
    return job;
  };
  const email = addJob("submission-email");
  const webhook = {
    ...addJob("webhook", { attempts: 1, availableAt: retryTime, label: "Scheduled destination" }),
    name: "Scheduled destination",
  };
  const sheets = addJob("google-sheets", { attempts: maxDeliveryAttempts, availableAt: retryTime, lease: "private-sheets-lease" });
  const autoresponse = addJob("autoresponse", { attempts: 1, status: "delivered" });
  const path = (id, formId = form.id) => `/forms/${formId}/submissions/${id}/delivery`;
  const get = id => server.call(path(id), { cookie });
  assert.equal((await server.call(path(submissionId))).status, 401);
  assert.equal((await server.call(path(submissionId), { cookie: outsider.cookie })).status, 404);
  assert.equal((await server.call(path(submissionId, otherForm.id), { cookie })).status, 404);
  assert.equal((await get(addSubmission(45, 1))).status, 404);
  assert.equal((await get(addSubmission(1, -1))).status, 404);
  assert.equal((await get(addSubmission(45, 1, new Date(now - 8 * day).toISOString()))).status, 404);
  const availableUntil = new Date(now + day).toISOString();
  assert.deepEqual((await get(addSubmission(1, 1))).data, { deliveryStatus: "queued", spamAt: null, availableUntil, pending: false, deliveries: [] });

  const initial = await get(submissionId);
  assert.equal(initial.status, 200);
  assert.equal(initial.response.headers.get("cache-control"), "no-store");
  assert.deepEqual(initial.data, {
    deliveryStatus: "queued", spamAt: null, availableUntil, pending: true,
    deliveries: [
      { ...email, phase: "queued" },
      { ...webhook, phase: "retrying", retryAt: new Date(retryTime).toISOString() },
      { ...sheets, phase: "sending" },
      autoresponse,
    ],
  });
  const detail = await server.call(`/forms/${form.id}/submissions/${submissionId}`, { cookie });
  assert.deepEqual(detail.data.submission.deliveries, [webhook, sheets, autoresponse]);

  db.prepare("UPDATE dispatch_jobs SET attempts = 1, lease_token = ?, available_at = ? WHERE id = ?")
    .run("private-email-lease", retryTime, email.id);
  db.prepare("UPDATE dispatch_jobs SET lease_token = ?, available_at = ? WHERE id = ?")
    .run("expired-webhook-lease", now - 1, webhook.id);
  db.prepare("UPDATE dispatch_jobs SET available_at = ? WHERE id = ?").run(now - 1, sheets.id);
  assert.deepEqual((await get(submissionId)).data.deliveries, [
    { ...email, attempts: 1, phase: "sending" }, { ...webhook, phase: "retrying" }, { ...sheets, phase: "finalizing" }, autoresponse,
  ]);

  const finish = db.prepare("UPDATE dispatch_jobs SET status = ?, finished_at = ?, lease_token = NULL WHERE id = ?");
  finish.run("delivered", now, email.id);
  finish.run("failed", now, webhook.id);
  db.prepare("UPDATE submissions SET delivery_status = 'delivered' WHERE id = ?").run(submissionId);
  const finalizing = (await get(submissionId)).data;
  assert.equal(finalizing.pending, true);
  assert.equal(finalizing.deliveries.find(job => job.id === sheets.id).phase, "finalizing");
  finish.run("failed", now, sheets.id);
  const spamAt = new Date(now).toISOString();
  db.prepare("UPDATE submissions SET spam_at = ? WHERE id = ?").run(spamAt, submissionId);
  assert.deepEqual((await get(submissionId)).data, {
    deliveryStatus: "delivered", spamAt, availableUntil, pending: false,
    deliveries: [{ ...email, status: "delivered", attempts: 1 }, { ...webhook, status: "failed" }, { ...sheets, status: "failed" }, autoresponse],
  });
});

test("signup, native form submission, isolation, safe CSV, and key rotation", async t => {
  const server = await setup();
  t.after(() => server.close());
  assert.equal((await server.call("/me")).status, 401);
  const first = await signIn(server, "owner@example.test");
  assert.equal(first.account.workspace.plan, "free");
  assert.equal(first.account.workspace.submissionLimit, 250);
  assert.equal((await server.call("/auth/verify", { json: { email: "owner@example.test", code: first.code } })).status, 401);
  assert.equal((await server.call("/workspace", {
    method: "PATCH", cookie: first.cookie, origin: "https://untrusted.example", json: { name: "Cross origin" },
  })).status, 403);
  const form = await createForm(server, first.cookie, "Contact", { domains: ["example.test"], redirectUrl: "https://example.test/thanks" });
  const other = await signIn(server, "other@example.test");
  assert.equal((await server.call("/forms/" + form.id, { cookie: other.cookie })).status, 404);
  assert.equal((await server.call("/submit", { origin: "https://untrusted.example", json: { access_key: form.accessKey, message: "wrong origin" } })).status, 403);
  const skip = await server.call("/submit", { origin: "https://example.test", json: { access_key: form.accessKey, botcheck: "on" } });
  assert.equal(skip.data.submissionId, null);

  const cross = await server.call("/submit/" + form.accessKey, { origin: "https://example.test", method: "OPTIONS" });
  assert.equal(cross.status, 204);
  assert.equal(cross.response.headers.get("Access-Control-Allow-Origin"), "*");
  const submission = await server.call("/submit/" + form.accessKey, {
    json: { email: "visitor@example.test", message: "=1+2", multiselect: ["x", "y"] },
    origin: "https://example.test",
  });
  assert.equal(submission.status, 200);
  assert.equal(submission.data.success, true);
  assert.ok(submission.data.submissionId);

  const native = await server.call("/submit", {
    method: "POST", origin: "https://example.test",
    redirect: "manual", headers: { Accept: "text/html" },
    body: new URLSearchParams({ access_key: form.accessKey, message: "native", redirect: "https://untrusted.example/" }),
  });
  assert.equal(native.status, 303);
  assert.equal(native.response.headers.get("Location"), "https://example.test/thanks");

  const list = await server.call("/forms/" + form.id + "/submissions", { cookie: first.cookie });
  assert.equal(list.data.total, 2);
  assert.deepEqual(list.data.submissions.find(item => item.id === submission.data.submissionId).fields, {
    email: "visitor@example.test", message: "=1+2", multiselect: ["x", "y"],
  });
  const csv = await server.call("/forms/" + form.id + "/submissions.csv", { cookie: first.cookie });
  assert.equal(csv.status, 200);
  assert.ok(csv.data.includes('"\'=1+2"'));
  assert.equal((await server.call("/me", { cookie: first.cookie })).data.workspace.submissionsUsed, 2);
  const rotated = await server.call("/forms/" + form.id + "/rotate-key", { method: "POST", cookie: first.cookie });
  assert.equal(rotated.status, 200);
  assert.notEqual(rotated.data.form.accessKey, form.accessKey);
  const rejected = await server.call("/submit/" + form.accessKey, { origin: "https://example.test", json: { message: "stale" } });
  assert.equal(rejected.status, 404);
  await server.call("/auth/logout", { cookie: first.cookie, method: "POST" });
  assert.equal((await server.call("/me", { cookie: first.cookie })).status, 401);
});

test("native form redirects from submitted fields require per-form opt-in and the submitting HTTPS origin", async t => {
  const server = await setup();
  t.after(() => server.close());
  const { cookie } = await signIn(server, "redirect-owner@example.test");
  const source = "https://site.example.test";
  const fallback = "https://confirmation.example.test/thanks";
  const thanks = source + "/thanks?lang=en#complete";
  const form = await createForm(server, cookie, "Named confirmation page", { redirectUrl: fallback });
  const submit = "/submit/" + form.accessKey;
  const configure = json => server.call("/forms/" + form.id, { method: "PATCH", cookie, origin: appOrigin, json });

  async function native(redirect, { origin, referer } = {}) {
    const response = await server.call(submit, {
      method: "POST", origin, redirect: "manual",
      headers: { Accept: "text/html", ...(referer ? { Referer: referer } : {}) },
      body: new URLSearchParams({ message: "Thank-you page example", redirect }),
    });
    return { status: response.status, location: response.response.headers.get("Location") };
  }

  assert.equal(form.allowSubmittedRedirect, false);
  assert.deepEqual(await native(thanks, { origin: source }), { status: 303, location: fallback });
  assert.equal((await configure({ allowSubmittedRedirect: true })).data.form.allowSubmittedRedirect, true);
  assert.deepEqual(await native(thanks, { origin: source }), { status: 303, location: thanks });
  assert.deepEqual(await native(thanks, { referer: source + "/contact" }), { status: 303, location: thanks });
  for (const redirect of ["/thanks", "https://another.example.test/thanks", source + ":8443/thanks", "http://site.example.test/thanks"]) {
    assert.deepEqual(await native(redirect, { origin: source }), { status: 303, location: fallback });
  }
  assert.deepEqual(await native(thanks, { origin: "null", referer: source + "/contact" }), { status: 303, location: fallback });
  assert.deepEqual(await native(thanks), { status: 303, location: fallback });

  const json = await server.call(submit, { origin: source, headers: { Accept: "text/html" }, json: { message: "JSON result", redirect: thanks } });
  assert.equal(json.status, 200);
  assert.ok(json.data.submissionId);
  const inbox = (await server.call("/forms/" + form.id + "/submissions", { cookie })).data;
  assert.deepEqual(inbox.submissions.find(row => row.id === json.data.submissionId).fields, { message: "JSON result" });
  assert.ok(inbox.submissions.every(row => !Object.hasOwn(row.fields, "redirect")));

  assert.equal((await configure({ domains: ["site.example.test"] })).status, 200);
  assert.equal((await native("https://another.example.test/thanks", { origin: "https://another.example.test" })).status, 403);
  assert.equal((await configure({ allowSubmittedRedirect: false, redirectUrl: "" })).status, 200);
  assert.deepEqual(await native(thanks, { origin: source }), { status: 303, location: "/api/submit/success" });
});

test("native form success redirects to a generic GET page with no repeat submission", async t => {
  const server = await setup();
  t.after(() => server.close());
  const { cookie } = await signIn(server, "native-redirect@example.test");
  const form = await createForm(server, cookie, "Contact", { domains: ["example.test"] });
  const origin = "https://example.test";
  const submitted = { access_key: form.accessKey, message: "Private visitor text", redirect: "https://untrusted.example/" };
  const native = { method: "POST", origin, redirect: "manual", headers: { Accept: "text/html" } };
  const submit = redirect => server.call("/submit", {
    ...native, redirect, headers: { ...native.headers, "Idempotency-Key": "native-retry" }, body: new URLSearchParams(submitted),
  });

  const accepted = await submit("manual");
  assert.equal(accepted.status, 303);
  assert.equal(accepted.response.headers.get("Location"), "/api/submit/success");
  assert.equal(accepted.response.headers.get("Access-Control-Allow-Origin"), "*");

  const retry = await submit("follow");
  assert.equal(retry.status, 200);
  assert.equal(retry.response.redirected, true);
  assert.equal(new URL(retry.response.url).pathname, "/api/submit/success");
  assert.match(retry.data, /<h1>Thanks for reaching out<\/h1>/);
  assert.doesNotMatch(retry.data, /Private visitor text|untrusted\.example/);

  const refresh = await server.call("/submit/success?message=ignored-query-value");
  assert.equal(refresh.status, 200);
  assert.equal(refresh.response.headers.get("Cache-Control"), "no-store");
  assert.equal(refresh.data, retry.data);

  const spam = await server.call(`/submit/${form.accessKey}`, {
    ...native, body: new URLSearchParams({ botcheck: "on", message: "Hidden spam text" }),
  });
  assert.equal(spam.status, accepted.status);
  assert.equal(spam.response.headers.get("Location"), accepted.response.headers.get("Location"));
  assert.equal(spam.data, accepted.data);
  assert.equal((await server.call("/me", { cookie })).data.workspace.submissionsUsed, 1);
  assert.equal((await server.call(`/forms/${form.id}/submissions?folder=spam`, { cookie })).data.total, 1);

  const rejected = await server.call("/submit", {
    ...native, origin: "https://untrusted.example", body: new URLSearchParams(submitted),
  });
  assert.equal(rejected.status, 403);
  assert.equal(rejected.response.headers.get("Location"), null);
  assert.match(rejected.data, /<h1>Your message could not be sent<\/h1>/);

  const ajax = await server.call("/submit", {
    ...native, headers: { Accept: "application/json" }, body: new URLSearchParams(submitted),
  });
  assert.equal(ajax.status, 200);
  assert.equal(ajax.response.headers.get("Location"), null);
  assert.equal(ajax.data.success, true);
  assert.ok(ajax.data.submissionId);
});

test("paid team invitations, attachments, and scoped revokeable read API", async t => {
  const key = randomBytes(32).toString("base64");
  const server = await setup({ DATA_ENCRYPTION_KEY: key });
  t.after(() => server.close());
  const { cookie, account } = await signIn(server, "paid@example.test");
  const unauthorized = await server.call("/workspace/api-keys", { cookie, json: { name: "Integration" } });
  assert.equal(unauthorized.status, 403);
  server.store.db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(account.workspace.id);
  const form = await createForm(server, cookie, "Uploads");
  const differentForm = await createForm(server, cookie, "Other");
  const invitation = await server.call("/workspace/invitations", { cookie, json: { email: "teammate@example.test" } });
  assert.equal(invitation.status, 201);
  const member = await signIn(server, "teammate@example.test");
  const invitationToken = new URL(invitation.data.invitation.url).pathname.split("/").at(-1);
  const team = await server.call("/workspace/join", { cookie: member.cookie, json: { id: invitationToken } });
  assert.equal(team.data.workspace.role, "member");
  assert.equal((await server.call("/forms", { cookie: member.cookie })).data.forms.length, 2);
  assert.equal((await server.call("/forms/" + form.id, { method: "DELETE", cookie: member.cookie })).status, 403);

  const multipart = new FormData();
  multipart.append("access_key", form.accessKey);
  multipart.append("message", "private content");
  multipart.append("attachment", new Blob(["test body"], { type: "text/plain" }), "report.txt");
  const submitted = await server.call("/submit", { method: "POST", body: multipart });
  assert.equal(submitted.status, 200, JSON.stringify(submitted.data));
  const submissionId = submitted.data.submissionId;
  const detail = await server.call("/forms/" + form.id + "/submissions/" + submissionId, { cookie });
  assert.equal(detail.status, 200);
  assert.equal(detail.data.submission.attachments.length, 1);
  assert.ok(server.store.db.prepare("SELECT fields FROM submissions WHERE id = ?").get(submissionId).fields.startsWith("v1:"));
  const result = await server.call("/forms/" + form.id + "/submissions/" + submissionId + "/attachments/" + detail.data.submission.attachments[0].id, { cookie });
  assert.equal(result.status, 200);
  assert.equal(result.data, "test body");
  assert.match(result.response.headers.get("Content-Disposition"), /attachment; filename="?report\.txt"?/);

  const created = await server.call("/workspace/api-keys", { cookie, json: { name: "Integration", formId: form.id } });
  assert.equal(created.status, 201);
  const { token, key: readKey } = created.data;
  assert.match(token, /^f4w_/);
  assert.notEqual(server.store.db.prepare("SELECT secret_digest FROM read_api_keys WHERE id = ?").get(readKey.id).secret_digest, token);
  const machine = await server.call("/v1/forms", { token });
  assert.deepEqual(machine.data.forms.map(item => item.id), [form.id]);
  assert.equal(machine.data.forms[0].accessKey, undefined);
  assert.equal((await server.call("/v1/forms/" + differentForm.id, { token })).status, 404);
  assert.equal((await server.call("/v1/forms/" + form.id + "/submissions?limit=1&from=2020-01-01T00:00:00Z", { token })).data.total, 1);
  assert.equal((await server.call("/workspace/api-keys/" + readKey.id, { method: "DELETE", cookie })).status, 200);
  assert.equal((await server.call("/v1/forms", { token })).status, 401);
});

test("attachment quota is conserved across concurrent tenants and cascade deletion", async t => {
  const server = await setup({ GLOBAL_ATTACHMENT_STORAGE_BYTES: "10" });
  t.after(() => server.close());
  const one = await signIn(server, "storage-one@example.test");
  const two = await signIn(server, "storage-two@example.test");
  server.store.db.prepare("UPDATE workspaces SET plan = 'pro'").run();
  const a = await createForm(server, one.cookie, "First upload");
  const b = await createForm(server, two.cookie, "Second upload");
  const upload = form => {
    const fields = new FormData();
    fields.append("file", new Blob(["six!!!"]), "file.txt");
    return server.call("/submit/" + form.accessKey, { method: "POST", body: fields });
  };
  const [first, second] = await Promise.all([upload(a), upload(b)]);
  assert.deepEqual([first.status, second.status].sort(), [200, 503]);
  const [winner, owner, other, otherOwner] = first.status === 200 ? [a, one, b, two] : [b, two, a, one];
  const readWorkspace = async actor => (await server.call("/me", { cookie: actor.cookie })).data.workspace;
  assert.equal((await readWorkspace(owner)).attachmentStorageUsed, 6);
  assert.equal((await readWorkspace(owner)).attachmentStorageLimit, 5_000_000_000);
  assert.equal((await readWorkspace(otherOwner)).attachmentStorageUsed, 0);

  const quota = server.store.db.prepare("UPDATE attachment_capacity SET bytes = ? WHERE scope = ?");
  quota.run(4_999_999_999, owner.account.workspace.id);
  assert.equal((await upload(winner)).status, 413);
  quota.run(6, owner.account.workspace.id);
  assert.equal((await server.call("/forms/" + winner.id, { method: "DELETE", cookie: owner.cookie })).status, 200);
  assert.equal((await readWorkspace(owner)).attachmentStorageUsed, 0);
  assert.equal((await upload(other)).status, 200);
  assert.equal((await readWorkspace(otherOwner)).attachmentStorageUsed, 6);
});

test("a downgrade preserves CAPTCHA until its owner clears the protected settings", async t => {
  const server = await setup();
  t.after(() => server.close());
  const { cookie, account } = await signIn(server, "downshift@example.test");
  server.store.db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(account.workspace.id);
  const form = await createForm(server, cookie, "Protected", {
    captchaProvider: "turnstile", captchaSecret: "placeholder", autoresponseMessage: "We received your message.",
  });
  server.store.db.prepare("UPDATE workspaces SET plan = 'free' WHERE id = ?").run(account.workspace.id);
  const submit = () => server.call("/submit/" + form.accessKey, { json: { message: "payload" } });
  assert.equal((await submit()).status, 400);
  const disable = await server.call("/forms/" + form.id, { method: "PATCH", cookie, json: {
    captchaProvider: "none", captchaSecret: "", autoresponseMessage: "",
  } });
  assert.equal(disable.status, 200, JSON.stringify(disable.data));
  assert.equal(disable.data.form.hasCaptchaSecret, false);
  assert.equal((await submit()).status, 200);
});

test("SQLite persists submissions and support requests and reports measured service health", async t => {
  const folder = await mkdtemp(join(tmpdir(), "forms4web-test-"));
  const dataPath = join(folder, "forms.sqlite");
  t.after(() => rm(folder, { recursive: true, force: true }));
  const config = loadConfig({ NODE_ENV: "test", DATA_PATH: dataPath, MIN_FREE_STORAGE_BYTES: "0" });
  const initial = await start(config);
  try {
    const { cookie } = await signIn(initial, "persist@example.test");
    const form = await createForm(initial, cookie, "Persist");
    initial.store.db.prepare("INSERT INTO usage (workspace, period, count) VALUES ((SELECT workspace FROM forms WHERE id = ?), ?, 249)")
      .run(form.id, new Date().toISOString().slice(0, 7));
    const results = await Promise.all(Array.from({ length: 3 }, () =>
      initial.call("/submit/" + form.accessKey, { json: { message: "Persist this submission" } })));
    assert.deepEqual(results.map(item => item.status).sort(), [200, 429, 429]);
    const support = await initial.call("/support", {
      json: { type: "privacy", name: "Visitor", email: "visitor@example.test", message: "A privacy request" },
    });
    assert.equal(support.status, 202);
    assert.match(support.data.requestId, /^[\w-]{36}$/);
    assert.equal((await initial.call("/status")).data.services.find(service => service.id === "email").status, "not_configured");
    initial.store.db.exec(`
      DROP INDEX forms_library_order;
      ALTER TABLE forms DROP COLUMN starred;
      ALTER TABLE forms DROP COLUMN sort_order;
      PRAGMA user_version = 2;
    `);
  } finally {
    await initial.close();
  }

  const restarted = await start(config);
  t.after(() => restarted.close());
  const { cookie } = await signIn(restarted, "persist@example.test");
  const forms = await restarted.call("/forms", { cookie });
  const form = forms.data.forms[0];
  assert.equal(form.submissionCount, 1);
  assert.equal(form.starred, false);
  assert.equal((await restarted.call("/forms/" + form.id, { method: "PATCH", cookie, json: { starred: true } })).data.form.starred, true);
  assert.equal((await restarted.operations.readSupport())[0].type, "privacy");
  assert.ok((await restarted.call("/status")).data.history[0].observedChecks >= 1);
});

test("handles invalid keys, auth lockout, and unconfigured billing", async t => {
  const server = await setup();
  t.after(() => server.close());
  assert.equal((await server.call("/submit/" + randomUUID(), { json: { message: "No form" } })).status, 404);
  const email = "lock@example.test";
  const request = await server.call("/auth/request", { json: { email } });
  const code = request.data.devCode;
  const mismatch = code === "000000" ? "000001" : "000000";
  for (let index = 0; index < 5; index++) {
    assert.equal((await server.call("/auth/verify", { json: { email, code: mismatch } })).status, 401);
  }
  assert.equal((await server.call("/auth/verify", { json: { email, code } })).status, 401);
  const { cookie } = await signIn(server, "checkout@example.test");
  assert.equal((await server.call("/billing/checkout", { cookie, json: { plan: "pro", interval: "month" } })).status, 503);
});

test("configured email sends verification, routed submissions, and support messages through SMTP", async t => {
  const emails = [];
  const envelopes = [];
  const smtpMessageMaxBytes = 64_000;
  const smtp = createServer(connection => {
    connection.setEncoding("utf8");
    connection.write("220 Test SMTP\r\n");
    let received = "";
    let body = null;
    let recipients = [];
    connection.on("data", chunk => {
      received += chunk;
      const lines = received.split("\r\n");
      received = lines.pop();
      for (const line of lines) {
        if (body !== null) {
          if (line === ".") {
            emails.push(body.join("\r\n"));
            envelopes.push(recipients);
            body = null;
            connection.write("250 Accepted\r\n");
          } else {
            body.push(line);
          }
        } else if (line === "DATA") {
          body = [];
          connection.write("354 Enter data\r\n");
        } else if (line === "QUIT") {
          connection.end("221 Bye\r\n");
        } else {
          if (line.startsWith("MAIL FROM:")) recipients = [];
          if (line.startsWith("RCPT TO:")) recipients.push(line);
          connection.write("250 OK\r\n");
        }
      }
    });
  });
  smtp.listen(0, "127.0.0.1");
  await once(smtp, "listening");
  const server = await setup({
    SMTP_HOST: "127.0.0.1", SMTP_PORT: String(smtp.address().port),
    SMTP_MESSAGE_MAX_BYTES: String(smtpMessageMaxBytes),
    SMTP_MONTHLY_ATTACHMENT_BYTES: "10000",
    SMTP_MONTHLY_NOTIFICATION_RECIPIENTS: "100",
    SMTP_MONTHLY_TRANSACTIONAL_RECIPIENTS: "20",
    SMTP_FROM: "service@example.test", SUPPORT_EMAIL: "support@example.test",
  });
  t.after(async () => {
    await server.close();
    smtp.close();
  });
  const email = "smtp-owner@example.test";
  const requested = await server.call("/auth/request", { json: { email } });
  assert.deepEqual(requested.data, { ok: true });
  const code = emails[0].match(/Your code is (\d{6})/)[1];
  const verify = await server.call("/auth/verify", { json: { email, code } });
  assert.equal(verify.status, 200);
  const cookie = verify.response.headers.get("Set-Cookie").split(";")[0];
  const form = await createForm(server, cookie, "Local SMTP test");
  await server.call("/submit/" + form.accessKey, { json: { message: "mail contents" } });
  await server.call("/support", { json: { name: "Visitor", email: "visitor@example.test", message: "support contents" } });
  async function waitForEmail(count) {
    const deadline = Date.now() + 2000;
    while (emails.length < count && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 15));
    assert.equal(emails.length, count);
    return emails[count - 1];
  }
  await waitForEmail(3);
  assert.equal(emails.length, 3);
  assert.ok(emails.some(message => message.includes("mail contents")));
  assert.ok(emails.some(message => message.includes("support contents")));
  const inbox = await server.call("/forms/" + form.id + "/submissions", { cookie });
  assert.equal(inbox.data.submissions[0].deliveryStatus, "delivered");

  const addresses = "/workspace/notification-addresses";
  const firstRecipient = "linked-recipient@example.test";
  const copyRecipient = "linked-copy@example.test";
  const formPath = "/forms/" + form.id;
  const getAddresses = () => server.call(addresses, { cookie });
  const update = json => server.call(formPath, { method: "PATCH", cookie, origin: appOrigin, json });
  assert.equal((await update({ recipientEmails: [firstRecipient] })).status, 400);
  assert.equal((await server.call(addresses, { cookie: undefined })).status, 401);
  assert.equal((await server.call(addresses + "/request", { cookie, origin: "https://untrusted.example", json: { email: firstRecipient } })).status, 403);
  assert.equal((await getAddresses()).data.linkedLimit, 2);
  assert.equal((await update({ notificationLayout: "custom", notificationHtml: "<p>{{message}}</p>" })).status, 403);

  async function linkAddress(address) {
    const request = await server.call(addresses + "/request", { cookie, origin: appOrigin, json: { email: address } });
    assert.equal(request.data.ok, true);
    assert.equal(request.data.devCode, undefined);
    const message = emails.at(-1);
    assert.ok(message.includes(address));
    const addressCode = message.match(/notification address code is (\d{6})/)[1];
    const verifyAddress = code => server.call(addresses + "/verify", { cookie, origin: appOrigin, json: { email: address, code } });
    assert.equal((await verifyAddress(addressCode === "000000" ? "999999" : "000000")).status, 401);
    assert.equal((await verifyAddress(addressCode)).status, 200);
    assert.equal((await verifyAddress(addressCode)).status, 401);
  }

  await linkAddress(firstRecipient);
  await linkAddress(copyRecipient);
  assert.equal((await getAddresses()).data.addresses.length, 3);
  assert.equal((await server.call(addresses + "/request", { cookie, json: { email: "third-linked@example.test" } })).status, 403);
  assert.equal((await update({ recipientEmails: [email, firstRecipient] })).status, 403);
  server.store.db.prepare("UPDATE workspaces SET plan = 'starter' WHERE id = ?").run(verify.data.workspace.id);
  assert.equal((await getAddresses()).data.recipientLimit, 3);
  assert.equal((await update({ recipientEmails: [email, firstRecipient], ccEmails: [firstRecipient] })).status, 400);
  const updated = await update({
    recipientEmails: [email, firstRecipient], ccEmails: [copyRecipient],
    notificationSubject: "New inquiry from {{name}}",
    notificationSenderName: "Website team",
    notificationIntro: "This is a message from {{form.name}}.",
    notificationLayout: "summary",
  });
  assert.equal(updated.status, 200, JSON.stringify(updated.data));
  assert.deepEqual(updated.data.form.recipientEmails, [email, firstRecipient]);
  assert.equal(updated.data.form.notificationLayout, "summary");

  const preview = await server.call(formPath + "/notification-preview", { cookie, json: {
    notificationSubject: "Preview from {field:name}", notificationLayout: "letter",
  } });
  assert.equal(preview.status, 200);
  assert.equal(preview.data.subject, "Preview from Sam Patel");
  assert.deepEqual(preview.data.suggestedFields, [{ name: "name", value: "Sam Patel" }]);
  assert.equal(preview.data.senderName, "Website team");
  assert.equal(preview.data.senderAddress, "service@example.test");
  assert.deepEqual(preview.data.to, [email, firstRecipient]);
  assert.deepEqual(preview.data.cc, [copyRecipient]);
  assert.deepEqual(preview.data.bcc, []);
  assert.equal(preview.data.replyTo, "sam@example.com");
  assert.match(preview.data.html, /Could you send more information\?/);
  assert.equal((await server.call(formPath, { cookie })).data.form.notificationLayout, "summary");
  const samplePreview = await server.call(formPath + "/notification-preview", { cookie, json: {
    notificationSubject: "Preview from {field:first_name}", notificationIntro: "Hello {field:first_name}", notificationLayout: "letter",
    sampleFields: [{ name: "first_name", value: "<Avery>" }, { name: "name", value: "Alternate sample" }],
  } });
  assert.equal(samplePreview.status, 200);
  assert.equal(samplePreview.data.subject, "Preview from <Avery>");
  assert.deepEqual(samplePreview.data.suggestedFields, [{ name: "first_name", value: "<Avery>" }]);
  assert.match(samplePreview.data.html, /Hello &lt;Avery&gt;/);
  assert.match(samplePreview.data.html, /Alternate sample/);
  const emailsBeforePreview = emails.length;
  const draftRecipients = await server.call(formPath + "/notification-preview", { cookie, json: {
    recipientEmails: [copyRecipient], ccEmails: [email], bccEmails: [firstRecipient], emailGrouping: false,
    sampleFields: [{ name: "name", value: "Riley" }, { name: "email", value: "visitor@example.test" }],
  } });
  assert.equal(draftRecipients.status, 200);
  assert.deepEqual(draftRecipients.data.to, [copyRecipient]);
  assert.deepEqual(draftRecipients.data.cc, [email]);
  assert.deepEqual(draftRecipients.data.bcc, [firstRecipient]);
  assert.equal(draftRecipients.data.replyTo, "visitor@example.test");
  assert.equal(draftRecipients.data.subject, "New inquiry from Riley [a1b2c3d4]");
  const afterPreview = (await server.call(formPath, { cookie })).data.form;
  assert.deepEqual(afterPreview.recipientEmails, [email, firstRecipient]);
  assert.deepEqual(afterPreview.ccEmails, [copyRecipient]);
  assert.deepEqual(afterPreview.bccEmails, []);
  assert.equal(afterPreview.emailGrouping, true);
  assert.equal(emails.length, emailsBeforePreview);
  assert.equal((await server.call(formPath + "/notification-preview", { cookie, json: {
    recipientEmails: ["unverified@example.test"],
  } })).status, 400);
  assert.equal((await server.call(formPath + "/notification-preview", { cookie, json: {
    sampleFields: [{ name: "first_name", value: "Avery" }, { name: " first_name ", value: "Sam" }],
  } })).status, 400);

  const submission = await server.call("/submit/" + form.accessKey, { json: {
    name: "Riley\r\nBcc: injected@example.test", email: "visitor@example.test", message: "Routed submission", from_name: "Untrusted override",
  } });
  assert.equal(submission.status, 200);
  const routed = await waitForEmail(6);
  const boundary = routed.indexOf("\r\n\r\n");
  const head = routed.slice(0, boundary);
  const body = routed.slice(boundary + 4);
  assert.match(head, /^From: Website team <service@example\.test>$/m);
  assert.match(head, /^To: smtp-owner@example\.test, linked-recipient@example\.test$/m);
  assert.match(head, /^Cc: linked-copy@example\.test$/m);
  assert.match(head, /^Reply-To: visitor@example\.test$/m);
  assert.match(head, /^Subject: New inquiry from Riley  Bcc: injected@example\.test$/m);
  assert.doesNotMatch(head, /^Bcc:/m);
  assert.match(body, /This is a message from Local SMTP test\./);
  assert.match(body, /Content-Type: text\/html/);
  assert.ok(routed.replaceAll("=\r\n", "").replaceAll("=3D", "=").includes(
    appOrigin + "/app/forms/" + form.id + "/submissions?submission=" + submission.data.submissionId + "&workspace=" + verify.data.workspace.id,
  ));

  assert.equal((await server.call(addresses, { method: "DELETE", cookie, json: { email: firstRecipient } })).status, 200);
  assert.equal((await update({ ccEmails: [], bccEmails: [copyRecipient], emailGrouping: false })).status, 200);
  const ungrouped = await server.call("/submit/" + form.accessKey, { json: { name: "Riley", message: "After unlink" } });
  assert.equal(ungrouped.status, 200);
  const afterRevocation = await waitForEmail(7);
  assert.match(afterRevocation, /^To: smtp-owner@example\.test$/m);
  assert.doesNotMatch(afterRevocation, /linked-recipient@example\.test/);
  assert.doesNotMatch(afterRevocation, /^Bcc:|linked-copy@example\.test/m);
  assert.ok(envelopes.at(-1).includes(`RCPT TO:<${copyRecipient}>`));
  assert.ok(afterRevocation.includes(`Subject: New inquiry from Riley [${ungrouped.data.submissionId.slice(0, 8)}]`));
  assert.equal((await update({ ccEmails: [copyRecipient], bccEmails: [], emailGrouping: true })).status, 200);

  const html = `<h2 onclick="alert(1)" style="color:#562a76;font-weight:bold;background-image:url(https://tracking.example.test/css)">{{form.name}}</h2><p>Custom message {field:message} by {{name & company}}</p>
<a href="https://docs.example.test/?key=1&amp;next=2">Docs</a><a href="https://example.test/{{message}}">Dynamic link</a>
<a href="j&#97;vascript:alert(1)">Unsafe link</a><script>unwanted script</script>
<img src="https://tracking.example.test/pixel"><div style="background:url(https://tracking.example.test/css);color:{field:color}">Done</div>`;
  const logo = "https://assets.example.test/team-logo.png";
  assert.equal((await update({ notificationLayout: "custom", notificationHtml: html })).status, 403);
  assert.equal((await update({ notificationLogoUrl: logo })).status, 403);
  server.store.db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(verify.data.workspace.id);
  assert.equal((await server.call("/me", { cookie })).data.capabilities.customNotificationHtml, true);
  assert.equal((await update({ notificationLayout: "custom", notificationHtml: "<script>empty after cleaning</script>" })).status, 400);
  assert.equal((await update({ notificationLogoUrl: "http://assets.example.test/team-logo.png" })).status, 400);
  assert.equal((await update({ notificationLogoUrl: "https://assets.example.test/{field:logo}" })).status, 400);
  const customized = await update({ notificationLayout: "custom", notificationHtml: html, notificationLogoUrl: logo });
  assert.equal(customized.status, 200, JSON.stringify(customized.data));
  assert.equal(customized.data.form.notificationLogoUrl, logo);
  assert.doesNotMatch(customized.data.form.notificationHtml, /onclick|<script|<img|tracking\.example|javascript:|example\.test\/\{\{/);
  assert.match(customized.data.form.notificationHtml, /<h2 style="color:#562a76;font-weight:bold">\{\{form\.name\}\}<\/h2>/);
  assert.match(customized.data.form.notificationHtml, /<div>Done<\/div>/);

  const brandPreview = await server.call(formPath + "/notification-preview", { cookie, json: {} });
  assert.equal(brandPreview.status, 200);
  assert.match(brandPreview.data.html, /Your logo appears here in the delivered email\./);
  assert.match(brandPreview.data.html, /Custom message Could you send more information\?/);
  assert.doesNotMatch(brandPreview.data.html, /<img|assets\.example\.test|tracking\.example\.test/);
  const customPreview = await server.call(formPath + "/notification-preview", { cookie, json: {
    notificationLayout: "custom", notificationSubject: "{{form.name}} for {field:first_name}",
    notificationIntroMode: "hidden", notificationIntro: "{field:hidden_intro}",
    notificationHtml: '<p>{field:company & team} {field:first_name} {field:access_key}</p><a href="https://example.test/">{field:website}</a>',
  } });
  assert.equal(customPreview.status, 200);
  assert.deepEqual(customPreview.data.suggestedFields, [
    { name: "first_name", value: "" }, { name: "company & team", value: "" }, { name: "website", value: "" },
  ]);
  const replyPreview = await server.call(formPath + "/notification-preview", { cookie, json: {
    type: "autoresponse", autoresponseMessage: "Thanks {field:first_name}!", autoresponseSubject: "Reply for {field:first_name}",
    autoresponseLogoUrl: logo, sampleFields: [{ name: "first_name", value: "Avery" }],
  } });
  assert.equal(replyPreview.status, 200);
  assert.equal(replyPreview.data.subject, "Reply for Avery");
  assert.deepEqual(replyPreview.data.suggestedFields, [{ name: "first_name", value: "Avery" }]);
  assert.equal(replyPreview.data.senderAddress, "service@example.test");
  assert.deepEqual(replyPreview.data.to, ["sam@example.com"]);
  assert.equal(replyPreview.data.replyTo, email);
  assert.match(replyPreview.data.html, /Thanks Avery!/);
  assert.match(replyPreview.data.html, /Your logo appears here in the delivered email\./);
  assert.doesNotMatch(replyPreview.data.html, /<img|assets\.example\.test/);
  assert.equal(emails.length, 7);

  await server.call("/submit/" + form.accessKey, { json: { message: "<svg>Unsafe</svg>\nSecond line", "name & company": "Riley & Co" } });
  const customMail = (await waitForEmail(8)).replaceAll("=\r\n", "").replaceAll("=3D", "=");
  assert.match(customMail, /^From: Website team <service@example\.test>$/m);
  assert.match(customMail, /^Cc: linked-copy@example\.test$/m);
  assert.match(customMail, /Content-Type: text\/plain/);
  assert.match(customMail, /Content-Type: text\/html/);
  const customBody = customMail.slice(customMail.indexOf("Content-Type: text/html"));
  assert.match(customBody, /Custom message &lt;svg&gt;Unsafe&lt;\/svg&gt;<br>Second line by Riley &amp; Co/);
  assert.match(customBody, /<h2 style="color:#562a76;font-weight:bold">Local SMTP test<\/h2>/);
  assert.match(customBody, /<img alt="" src="https:\/\/assets\.example\.test\/team-logo\.png"/);
  assert.match(customBody, /href="https:\/\/docs\.example\.test\/\?key=1&amp;next=2"/);
  assert.match(customBody, /Open the submission in Forms4Web/);
  assert.match(customBody, /This is a message from Local SMTP test\./);
  assert.doesNotMatch(customBody, /<svg|<script|onclick|tracking\.example|javascript:|example\.test\/\{\{/);

  server.store.db.prepare("UPDATE workspaces SET plan = 'free' WHERE id = ?").run(verify.data.workspace.id);
  assert.equal((await server.call("/me", { cookie })).data.capabilities.customNotificationHtml, false);
  const downgrade = await update({ notificationSenderName: "" });
  assert.equal(downgrade.data.form.notificationLayout, "custom");
  assert.equal(downgrade.data.form.notificationLogoUrl, logo);
  await server.call("/submit/" + form.accessKey, { json: { message: "After template downgrade", from_name: "Web contact form" } });
  const afterDowngrade = await waitForEmail(9);
  assert.match(afterDowngrade, /^From: Web contact form <service@example\.test>$/m);
  assert.match(afterDowngrade, /Content-Type: text\/plain/);
  assert.match(afterDowngrade, /After template downgrade/);
  assert.doesNotMatch(afterDowngrade, /Content-Type: text\/html|Custom message/);

  await t.test("oversized emails link to stored files and smaller files stay attached", async () => {
    const workspaceId = verify.data.workspace.id;
    server.store.db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(workspaceId);
    assert.equal((await update({ notificationLayout: "summary" })).status, 200);

    async function submitAttachment(filename, contents) {
      const body = new FormData();
      body.append("message", "Attachment notification");
      body.append("attachment", new Blob([contents], { type: "text/plain" }), filename);
      const result = await server.call("/submit/" + form.accessKey, { method: "POST", body });
      assert.equal(result.status, 200);
      return result.data.submissionId;
    }

    await submitAttachment("small.txt", "Small attachment contents");
    const attached = await waitForEmail(10);
    assert.match(attached, /Content-Disposition: attachment; filename=small\.txt/);
    assert.doesNotMatch(attached, /Download the attachments from the submission inbox/);

    // Base64 and MIME folding push this file past the SMTP budget.
    const contents = "A".repeat(50_000);
    const submissionId = await submitAttachment("large.txt", contents);
    const linked = await waitForEmail(11);
    assert.ok(Buffer.byteLength(linked) < smtpMessageMaxBytes);
    const message = linked.replaceAll("=\r\n", "").replaceAll("=3D", "=");
    assert.doesNotMatch(message, /Content-Disposition: attachment|large\.txt/);
    assert.match(message, /Download the attachments from the submission inbox/);
    const inboxUrl = appOrigin + "/app/forms/" + form.id + "/submissions?submission=" + submissionId;
    assert.ok(message.includes(inboxUrl + "&workspace=" + workspaceId));
    assert.ok(message.includes(inboxUrl + "&amp;workspace=" + workspaceId));

    const detailPath = formPath + "/submissions/" + submissionId;
    const detail = await server.call(detailPath, { cookie });
    const [file] = detail.data.submission.attachments;
    assert.equal(file.size, 50_000);
    const downloadPath = detailPath + "/attachments/" + file.id;
    assert.equal((await server.call(downloadPath)).status, 401);
    assert.equal((await server.call(downloadPath, { cookie })).data, contents);

    const cappedId = await submitAttachment("another-small.txt", "Small attachment contents");
    const capped = (await waitForEmail(12)).replaceAll("=\r\n", "").replaceAll("=3D", "=");
    assert.match(capped, /Download the attachments from the submission inbox/);
    assert.doesNotMatch(capped, /Content-Disposition: attachment/);
    assert.ok(capped.includes("submission=" + cappedId));
    assert.equal((await server.call(formPath + "/submissions/" + cappedId, { cookie })).data.submission.attachments.length, 1);
  });

  await t.test("recipient exhaustion keeps submissions and preserves the transactional allowance", async () => {
    server.store.db.prepare("UPDATE smtp_monthly_usage SET recipients = 100 WHERE category = 'notification'").run();
    const submitted = await server.call("/submit/" + form.accessKey, { json: { message: "Keep this when mail is capped" } });
    assert.equal(submitted.status, 200);
    const path = formPath + "/submissions/" + submitted.data.submissionId;
    const deadline = Date.now() + 2000;
    let item;
    do {
      item = (await server.call(path, { cookie })).data.submission;
      if (item?.deliveryStatus === "failed") break;
      await new Promise(resolve => setTimeout(resolve, 15));
    } while (Date.now() < deadline);
    assert.equal(item.deliveryStatus, "failed");
    assert.equal(emails.length, 12);
    assert.equal((await server.call("/auth/request", { json: { email: "next@example.test" } })).status, 200);
    await waitForEmail(13);
    server.store.db.prepare("UPDATE smtp_monthly_usage SET recipients = 20 WHERE category = 'transactional'").run();
    assert.equal((await server.call("/auth/request", { json: { email: "capped@example.test" } })).status, 503);
    assert.equal(emails.length, 13);
    assert.equal(server.store.db.prepare("SELECT 1 FROM codes WHERE email = ?").get("capped@example.test"), undefined);
  });
});

const signingSecret = "whsec_forms4web_test_signing_secret";
const testStripe = {
    STRIPE_SECRET_KEY: "sk_test_forms4web_local_stub",
    STRIPE_WEBHOOK_SECRET: signingSecret,
    STRIPE_PRO_MONTH_PRICE_ID: "price_pro_month",
    STRIPE_PRO_YEAR_PRICE_ID: "price_pro_year",
    STRIPE_BUSINESS_MONTH_PRICE_ID: "price_business_month",
    STRIPE_BUSINESS_YEAR_PRICE_ID: "price_business_year",
};

function sendBillingEvent(server, event, validSignature = true) {
  const body = JSON.stringify(event);
  const signature = validSignature ? Stripe.webhooks.generateTestHeaderString({ payload: body, secret: signingSecret }) : "invalid";
  return server.call("/billing/webhook", { method: "POST", body, headers: {
    "Content-Type": "application/json", "Stripe-Signature": signature,
  } });
}

test("invoice history is owner-only with workspace-bound pagination and validated Stripe links", async t => {
  const calls = [];
  const customer = "cus_invoice_owner";
  const stripeClient = { invoices: { list: async options => {
    calls.push(options);
    const invoice = (name, fields = {}) => ({
      id: "in_" + name, number: "A-" + name, customer, created: 1760000000,
      total: 1299, currency: "usd", status: "paid", ...fields,
    });
    if (options.starting_after) return { has_more: false, data: [invoice("older", { status: "open" })] };
    return { has_more: true, data: [
      invoice("a", { hosted_invoice_url: "https://invoice.stripe.com/i/valid", invoice_pdf: "https://pay.stripe.com/invoice/valid/pdf" }),
      invoice("b", { hosted_invoice_url: "https://invoice.stripe.com.evil.test/i/invalid", invoice_pdf: "https://user@pay.stripe.com/invoice/invalid" }),
      invoice("draft", { status: "draft" }),
      invoice("foreign", { customer: "cus_someone_else" }),
    ] };
  } } };
  const server = await setup(testStripe, { stripeClient });
  t.after(() => server.close());
  const { cookie, account } = await signIn(server, "billing-owner@example.test");
  assert.deepEqual((await server.call("/billing/invoices", { cookie })).data, { invoices: [], nextCursor: null });
  assert.equal((await server.call("/billing/invoices")).status, 401);
  server.store.db.prepare("UPDATE workspaces SET stripe_customer = ? WHERE id = ?").run(customer, account.workspace.id);

  const { data: page } = await server.call("/billing/invoices", { cookie });
  assert.deepEqual(page.invoices.map(invoice => invoice.id), ["in_a", "in_b"]);
  assert.equal(page.invoices[0].hostedUrl, "https://invoice.stripe.com/i/valid");
  assert.equal(page.invoices[0].pdfUrl, "https://pay.stripe.com/invoice/valid/pdf");
  assert.equal(page.invoices[0].total, 1299);
  assert.equal(page.invoices[1].hostedUrl, null);
  assert.equal(page.invoices[1].pdfUrl, null);
  assert.match(page.nextCursor, /^in_draft\./);

  const nextPath = "/billing/invoices?cursor=" + encodeURIComponent(page.nextCursor);
  const { data: next } = await server.call(nextPath, { cookie });
  assert.deepEqual(next.invoices.map(invoice => invoice.id), ["in_older"]);
  assert.equal(next.nextCursor, null);

  const other = await signIn(server, "other-billing@example.test");
  server.store.db.prepare("UPDATE workspaces SET stripe_customer = ? WHERE id = ?").run("cus_other_billing", other.account.workspace.id);
  assert.equal((await server.call(nextPath, { cookie: other.cookie })).status, 400);
  server.store.db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'member')").run(account.workspace.id, other.account.user.id);
  await server.call("/workspace/switch", { cookie: other.cookie, json: { id: account.workspace.id } });
  assert.equal((await server.call("/billing/invoices", { cookie: other.cookie })).status, 403);
  assert.deepEqual(calls, [{ customer, limit: 10 }, { customer, limit: 10, starting_after: "in_draft" }]);
});

test("branding removal is a cadence-matched checkout item reconciled from active Stripe subscriptions", async t => {
  const addOn = {
    STRIPE_WHITE_LABEL_MONTH_PRICE_ID: "price_white_label_month",
    STRIPE_WHITE_LABEL_YEAR_PRICE_ID: "price_white_label_year",
  };
  assert.throws(() => loadConfig({ ...testStripe, STRIPE_WHITE_LABEL_MONTH_PRICE_ID: addOn.STRIPE_WHITE_LABEL_MONTH_PRICE_ID }), /both add-on price IDs/);
  assert.throws(() => loadConfig({ ...testStripe, ...addOn, STRIPE_WHITE_LABEL_MONTH_PRICE_ID: testStripe.STRIPE_PRO_MONTH_PRICE_ID }), /separate Stripe price/);
  let subscription;
  let checkoutItems;
  const stripeClient = {
    webhooks: Stripe.webhooks,
    customers: { create: async () => ({ id: "cus_branding" }) },
    subscriptions: { retrieve: async () => subscription },
    checkout: { sessions: { create: async options => {
      checkoutItems = options.line_items;
      return { id: "cs_branding", status: "open", url: "https://checkout.stripe.com/mock-branding" };
    } } },
  };
  const server = await setup({ ...testStripe, ...addOn }, { stripeClient });
  t.after(() => server.close());
  const { account, cookie } = await signIn(server, "branding@example.test");
  const workspace = account.workspace.id;
  assert.equal(account.capabilities.whiteLabelCheckout, true);
  const purchase = await server.call("/billing/checkout", { cookie, json: { plan: "business", interval: "year", whiteLabel: true } });
  assert.equal(purchase.status, 200);
  assert.deepEqual(checkoutItems, [{ price: "price_business_year", quantity: 1 }, { price: "price_white_label_year", quantity: 1 }]);
  assert.equal((await server.call("/billing/checkout", { cookie, json: { plan: "business", interval: "year" } })).status, 409);
  const session = async () => (await server.call("/me", { cookie })).data.workspace;
  assert.equal((await session()).whiteLabel, false);

  subscription = { id: "sub_branding", customer: "cus_branding", status: "active", metadata: { workspaceId: workspace },
    items: { data: checkoutItems.map(item => ({ price: { id: item.price }, quantity: item.quantity })) } };
  const event = (id, type = "customer.subscription.updated") => ({ id, type, data: { object: subscription } });
  assert.equal((await sendBillingEvent(server, event("evt_branding_invalid"), false)).status, 400);
  assert.equal((await session()).whiteLabel, false);
  assert.equal((await sendBillingEvent(server, event("evt_branding_active"))).status, 200);
  assert.equal((await session()).plan, "business");
  assert.equal((await session()).whiteLabel, true);

  subscription = { ...subscription, status: "trialing" };
  assert.equal((await sendBillingEvent(server, event("evt_branding_trialing"))).status, 200);
  assert.equal((await session()).plan, "business");
  assert.equal((await session()).whiteLabel, false);
  subscription = { ...subscription, status: "active", items: { data: [subscription.items.data[0], { price: { id: "price_white_label_month" } }] } };
  assert.equal((await sendBillingEvent(server, event("evt_branding_wrong_interval"))).status, 200);
  assert.equal((await session()).whiteLabel, false);
  subscription.items.data[1].price.id = "price_white_label_year";
  assert.equal((await sendBillingEvent(server, event("evt_branding_again"))).status, 200);
  assert.equal((await session()).whiteLabel, true);
  subscription = { ...subscription, status: "canceled" };
  assert.equal((await sendBillingEvent(server, event("evt_branding_ended", "customer.subscription.deleted"))).status, 200);
  assert.equal((await session()).whiteLabel, false);
  assert.equal((await session()).plan, "free");
});

test("notification layouts preserve a plaintext fallback and escape submitted HTML", () => {
  const data = { formName: "Contact <test>", intro: "Intro <script>", fields: { "<label>": "<script>alert(1)</script>\nNext line" },
    inboxUrl: "https://forms.example.test/app/forms/1/submissions?submission=2&workspace=3" };
  const plain = renderNotification({ ...data, layout: "plain" }, false);
  assert.equal(plain.html, undefined);
  assert.match(plain.text, /Open the submission in Forms4Web/);
  for (const layout of ["summary", "letter"]) {
    const styled = renderNotification({ ...data, layout }, true);
    assert.doesNotMatch(styled.text, /Forms4Web/);
    assert.doesNotMatch(styled.html, /<script>|Forms4Web/);
    assert.match(styled.html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;<br>Next line/);
    assert.match(styled.html, /submission=2&amp;workspace=3/);
    assert.ok(styled.text.includes(data.inboxUrl));
  }
});

test("signed capacity packs expand paid workspace limits and removal constrains future use", async t => {
  const prices = {
    STRIPE_TEAM_SEAT_MONTH_PRICE_ID: "price_seat_month",
    STRIPE_TEAM_SEAT_YEAR_PRICE_ID: "price_seat_year",
    STRIPE_LINKED_ADDRESS_PACK_MONTH_PRICE_ID: "price_linked_month",
    STRIPE_LINKED_ADDRESS_PACK_YEAR_PRICE_ID: "price_linked_year",
    STRIPE_ATTACHMENT_STORAGE_PACK_MONTH_PRICE_ID: "price_storage_month",
    STRIPE_ATTACHMENT_STORAGE_PACK_YEAR_PRICE_ID: "price_storage_year",
  };
  assert.throws(() => loadConfig({ ...testStripe, STRIPE_TEAM_SEAT_MONTH_PRICE_ID: "price_seat_month" }), /both add-on price IDs/);
  assert.throws(() => loadConfig({ ...testStripe, ...prices, STRIPE_TEAM_SEAT_MONTH_PRICE_ID: testStripe.STRIPE_PRO_MONTH_PRICE_ID }), /separate Stripe price/);
  let subscription;
  let checkoutItems;
  const stripeClient = {
    webhooks: Stripe.webhooks,
    customers: { create: async () => ({ id: "cus_capacity" }) },
    subscriptions: { retrieve: async () => subscription },
    checkout: { sessions: { create: async options => {
      checkoutItems = options.line_items;
      return { id: "cs_capacity", status: "open", url: "https://checkout.stripe.com/mock-capacity" };
    } } },
  };
  const server = await setup({ ...testStripe, ...prices, STRIPE_STARTER_YEAR_PRICE_ID: "price_starter_year" }, { stripeClient });
  t.after(() => server.close());
  const { account, cookie } = await signIn(server, "capacity-owner@example.test");
  const workspace = account.workspace.id;
  assert.deepEqual(account.capabilities.capacityCheckout, ["seats", "linkedAddresses", "storage"]);
  const checkout = capacityPacks => server.call("/billing/checkout", { cookie, json: {
    plan: "pro", interval: "month", capacityPacks,
  } });
  assert.equal((await checkout({ storage: 2 })).status, 409);
  assert.equal((await checkout({ seats: 2, linkedAddresses: 1, storage: 1 })).status, 200);
  assert.deepEqual(checkoutItems, [
    { price: "price_pro_month", quantity: 1 }, { price: "price_seat_month", quantity: 2 },
    { price: "price_linked_month", quantity: 1 }, { price: "price_storage_month", quantity: 1 },
  ]);
  assert.equal((await checkout({ seats: 1, linkedAddresses: 1, storage: 1 })).status, 409);
  const readWorkspace = async () => (await server.call("/me", { cookie })).data.workspace;
  assert.deepEqual((await readWorkspace()).capacityPacks, {});
  const lines = checkoutItems.map(({ price, quantity }) => ({ price: { id: price }, quantity }));
  subscription = { id: "sub_capacity", customer: "cus_capacity", status: "trialing",
    metadata: { workspaceId: workspace }, items: { data: lines } };
  const update = (id, valid = true) => sendBillingEvent(server, { id, type: "customer.subscription.updated", data: { object: subscription } }, valid);
  assert.equal((await update("evt_capacity_invalid", false)).status, 400);
  assert.equal((await readWorkspace()).plan, "free");
  assert.equal((await update("evt_capacity_trial")).status, 200);
  assert.equal((await readWorkspace()).memberLimit, 4);
  assert.deepEqual((await readWorkspace()).capacityPacks, {});

  const invite = email => server.call("/workspace/invitations", { cookie, json: { email } });
  const accept = async (email, invitation) => {
    const member = await signIn(server, email);
    const id = new URL(invitation.data.invitation.url).pathname.split("/").at(-1);
    assert.equal((await server.call("/workspace/join", { cookie: member.cookie, json: { id } })).status, 200);
  };
  for (const email of ["capacity-first@example.test", "capacity-second@example.test", "capacity-third@example.test"]) {
    const invitation = await invite(email);
    assert.equal(invitation.status, 201);
    await accept(email, invitation);
  }
  assert.equal((await invite("capacity-fourth@example.test")).status, 403);
  const linked = server.store.db.prepare("INSERT INTO notification_addresses (workspace, email, verified_at) VALUES (?, ?, ?)");
  for (let index = 0; index < 9; index++) linked.run(workspace, "capacity-alias-" + index + "@example.test", new Date().toISOString());
  const requestLink = email => server.call("/workspace/notification-addresses/request", { cookie, json: { email } });
  const lastBaseAddress = "capacity-last-base@example.test";
  const lastBaseRequest = await requestLink(lastBaseAddress);
  assert.equal(lastBaseRequest.status, 200);
  assert.equal((await server.call("/workspace/notification-addresses/verify", { cookie, json: {
    email: lastBaseAddress, code: lastBaseRequest.data.devCode,
  } })).status, 200);
  assert.equal((await requestLink("capacity-extra@example.test")).status, 403);
  const form = await createForm(server, cookie, "Capacity uploads");
  const upload = () => {
    const fields = new FormData();
    fields.append("file", new Blob(["add-on"]), "capacity.txt");
    return server.call("/submit/" + form.accessKey, { method: "POST", body: fields });
  };
  server.store.db.prepare("INSERT INTO attachment_capacity (scope, bytes) VALUES (?, ?)").run(workspace, 5_000_000_000);
  assert.equal((await upload()).status, 413);

  subscription.status = "active";
  assert.equal((await update("evt_capacity_active")).status, 200);
  const active = await readWorkspace();
  assert.deepEqual(active.capacityPacks, { seats: 2, linkedAddresses: 1, storage: 1 });
  assert.equal(active.memberLimit, 6);
  assert.equal(active.linkedAddressLimit, 35);
  assert.equal(active.attachmentStorageLimit, 15_000_000_000);
  const fourth = await invite("capacity-fourth@example.test");
  assert.equal(fourth.status, 201);
  await accept("capacity-fourth@example.test", fourth);
  assert.equal((await invite("capacity-fifth@example.test")).status, 201);
  assert.equal((await invite("capacity-sixth@example.test")).status, 403);
  const linkedResponse = await requestLink("capacity-extra@example.test");
  assert.equal(linkedResponse.status, 200);
  assert.equal((await server.call("/workspace/notification-addresses/verify", { cookie, json: {
    email: "capacity-extra@example.test", code: linkedResponse.data.devCode,
  } })).status, 200);
  assert.equal((await upload()).status, 200);
  server.store.db.prepare("UPDATE attachment_capacity SET bytes = ? WHERE scope = '@global'").run(20_000_000_000);
  assert.equal((await upload()).status, 503);

  subscription.items.data = [lines[0], { price: { id: "price_storage_year" }, quantity: 1 }];
  assert.equal((await update("evt_capacity_removed")).status, 200);
  const limited = await readWorkspace();
  assert.equal(limited.plan, "pro");
  assert.deepEqual(limited.capacityPacks, {});
  assert.equal(limited.attachmentStorageUsed, 5_000_000_006);
  assert.equal((await upload()).status, 413);
  await signIn(server, "capacity-fifth@example.test");
  const { members, invitations } = (await server.call("/workspace/members", { cookie })).data;
  assert.equal(members.length, 5);
  assert.deepEqual(invitations.map(invitation => invitation.email), ["capacity-fifth@example.test"]);
  assert.equal((await invite("capacity-sixth@example.test")).status, 403);
  assert.equal((await requestLink("capacity-over-limit@example.test")).status, 403);
  subscription.items.data = [
    { price: { id: "price_starter_year" }, quantity: 1 },
    { price: { id: "price_seat_year" }, quantity: 5 },
    { price: { id: "price_linked_year" }, quantity: 1 },
    { price: { id: "price_storage_year" }, quantity: 1 },
  ];
  assert.equal((await update("evt_capacity_starter")).status, 200);
  assert.equal((await readWorkspace()).plan, "starter");
  assert.deepEqual((await readWorkspace()).capacityPacks, {});
  assert.equal((await readWorkspace()).attachmentStorageLimit, 0);
});

test("Stripe checks raw webhook signatures and deduplicates subscription cancellation", async t => {
  const server = await setup(testStripe);
  t.after(() => server.close());
  const { cookie, account } = await signIn(server, "stripe@example.test");
  server.store.db.prepare("UPDATE workspaces SET plan = 'pro', stripe_customer = ?, stripe_subscription = ? WHERE id = ?")
    .run("cus_test", "sub_test", account.workspace.id);
  const event = { id: "evt_test_cancellation", type: "customer.subscription.deleted", data: { object: {
    id: "sub_test", customer: "cus_test", status: "canceled", metadata: { workspaceId: account.workspace.id },
    items: { data: [{ price: { id: "price_pro_month" } }] },
  } } };
  assert.equal((await sendBillingEvent(server, event, false)).status, 400);
  assert.equal((await server.call("/me", { cookie })).data.workspace.plan, "pro");
  assert.equal((await sendBillingEvent(server, event)).status, 200);
  assert.equal((await sendBillingEvent(server, event)).status, 200);
  assert.equal((await server.call("/me", { cookie })).data.workspace.plan, "free");
  assert.equal(server.store.db.prepare("SELECT count(*) AS count FROM billing_events").get().count, 1);
});

test("payment remediation stays available and canceled subscriptions cannot be resurrected by a stale read", async t => {
  const started = Promise.withResolvers();
  const resume = Promise.withResolvers();
  let subscription;
  let delay = false;
  const createdCheckouts = [];
  const portal = "https://billing.stripe.com/local-test";
  const checkout = "https://checkout.stripe.com/local-test";
  const stripeClient = {
    webhooks: Stripe.webhooks,
    subscriptions: { retrieve: async () => {
      if (!delay) return subscription;
      started.resolve();
      await resume.promise;
      return subscription;
    } },
    checkout: { sessions: { create: async options => {
      createdCheckouts.push(options);
      return { id: "cs_test", status: "open", url: checkout };
    } } },
    billingPortal: { sessions: { create: async ({ customer }) => {
      assert.equal(customer, "cus_test");
      return { url: portal };
    } } },
  };
  const server = await setup(testStripe, { stripeClient });
  t.after(async () => { resume.resolve(); await server.close(); });
  const { cookie, account } = await signIn(server, "recover@example.test");
  const workspace = account.workspace.id;
  server.store.db.prepare("UPDATE workspaces SET plan = 'pro', stripe_customer = ?, stripe_subscription = ? WHERE id = ?")
    .run("cus_test", "sub_test", workspace);
  subscription = {
    id: "sub_test", customer: "cus_test", status: "past_due", metadata: { workspaceId: workspace },
    items: { data: [{ price: { id: "price_pro_month" } }] },
  };
  const update = { id: "evt_past_due", type: "customer.subscription.updated", data: { object: subscription } };
  assert.equal((await sendBillingEvent(server, update)).status, 200);
  const downgraded = (await server.call("/me", { cookie })).data.workspace;
  assert.equal(downgraded.plan, "free");
  assert.equal(downgraded.hasBillingAccount, true);
  assert.equal(downgraded.hasSubscription, true);
  assert.equal((await server.call("/billing/portal", { cookie, json: {} })).data.url, portal);
  const selection = { cookie, json: { plan: "pro", interval: "month" } };
  assert.equal((await server.call("/billing/checkout", selection)).status, 409);

  delay = true;
  subscription = { ...subscription, status: "active" };
  const stale = sendBillingEvent(server, { id: "evt_stale", type: "customer.subscription.updated", data: { object: subscription } });
  await started.promise;
  const deleted = { id: "evt_end", type: "customer.subscription.deleted", data: { object: { ...subscription, status: "canceled" } } };
  assert.equal((await sendBillingEvent(server, deleted)).status, 200);
  resume.resolve();
  assert.equal((await stale).status, 200);
  const canceled = (await server.call("/me", { cookie })).data.workspace;
  assert.equal(canceled.plan, "free");
  assert.equal(canceled.hasSubscription, false);
  assert.equal(canceled.hasBillingAccount, true);

  server.store.db.prepare("UPDATE workspaces SET checkout_key = ?, checkout_until = ?, checkout_price = ? WHERE id = ?")
    .run("old-checkout", Date.now() + 29 * 60_000, "price_pro_month", workspace);
  const expiring = await server.call("/billing/checkout", selection);
  assert.equal(expiring.status, 409);
  assert.ok(Number(expiring.response.headers.get("Retry-After")) > 0);
  assert.equal(createdCheckouts.length, 0);
  server.store.db.prepare("UPDATE workspaces SET checkout_until = ? WHERE id = ?").run(Date.now() - 1, workspace);
  assert.equal((await server.call("/billing/checkout", selection)).data.url, checkout);
  assert.ok(createdCheckouts[0].expires_at - Math.floor(Date.now() / 1000) >= 60 * 60);
});

test("Starter subscriptions require operator-approved checkout and activate after a signed event", async t => {
  let subscription;
  const checkout = "https://checkout.stripe.com/local-starter";
  const stripeClient = {
    webhooks: Stripe.webhooks,
    customers: { create: async () => ({ id: "cus_starter" }) },
    subscriptions: { retrieve: async () => subscription },
    checkout: { sessions: { create: async options => {
      assert.deepEqual(options.line_items, [{ price: "price_starter_year", quantity: 1 }]);
      return { id: "cs_starter", status: "open", url: checkout };
    } } },
  };
  const server = await setup({ ...testStripe, STRIPE_STARTER_YEAR_PRICE_ID: "price_starter_year" }, { stripeClient });
  t.after(() => server.close());
  const { cookie, account } = await signIn(server, "starter@example.test");
  const workspace = account.workspace.id;
  assert.equal((await server.call("/billing/checkout", { cookie, json: { plan: "starter", interval: "year" } })).status, 400);
  assert.equal(await server.startApprovedStarterCheckout(workspace), checkout);
  assert.equal((await server.call("/me", { cookie })).data.workspace.plan, "free");
  subscription = {
    id: "sub_starter", customer: "cus_starter", status: "active", metadata: { workspaceId: workspace },
    items: { data: [{ price: { id: "price_starter_year" } }] },
  };
  const event = { id: "evt_starter", type: "checkout.session.completed", data: { object: { subscription: "sub_starter" } } };
  assert.equal((await sendBillingEvent(server, event)).status, 200);
  const active = (await server.call("/me", { cookie })).data.workspace;
  assert.equal(active.plan, "starter");
  assert.equal(active.hasSubscription, true);
  assert.equal(active.attachmentStorageLimit, 0);
});

test("serves pre-rendered public routes, app shell, assets, aliases, and a true 404", async t => {
  const frontend = await mkdtemp(join(tmpdir(), "forms4web-frontend-"));
  await mkdir(join(frontend, "pages"));
  await Promise.all([
    writeFile(join(frontend, "index.html"), "<h1>Home</h1>"),
    writeFile(join(frontend, "app.html"), "<h1>App shell</h1>"),
    writeFile(join(frontend, "pages", "pricing.html"), "<h1>Pricing</h1>"),
    writeFile(join(frontend, "pages", "404.html"), "<h1>Missing</h1>"),
    writeFile(join(frontend, "robots.txt"), "User-agent: *"),
    writeFile(join(frontend, "routes.json"), JSON.stringify({ "/": "index.html", "/pricing": "pages/pricing.html", "/404": "pages/404.html" })),
  ]);
  const server = await setup({ FRONTEND_DIST: frontend });
  t.after(async () => { await server.close(); await rm(frontend, { recursive: true, force: true }); });
  const read = path => fetch(server.address + path, { redirect: "manual" });
  assert.equal(await (await read("/")).text(), "<h1>Home</h1>");
  assert.equal(await (await read("/pricing?cycle=annual")).text(), "<h1>Pricing</h1>");
  assert.equal((await read("/pricing/")).headers.get("location"), "/pricing");
  assert.equal(await (await read("/app/forms/a")).text(), "<h1>App shell</h1>");
  assert.equal(await (await read("/robots.txt")).text(), "User-agent: *");
  assert.equal((await read("/login?next=1")).headers.get("location"), "/app/login?next=1");
  assert.equal((await read("/upgrade")).headers.get("location"), "/app/billing");
  const missing = await read("/unknown");
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), "<h1>Missing</h1>");
  assert.equal((await server.call("/unknown")).status, 404);
});

test("plan allowances and Starter applications are reflected in the account API", async t => {
  const server = await setup();
  t.after(() => server.close());
  const { cookie, account } = await signIn(server, "plan-review@example.test");
  assert.equal(account.workspace.formLimit, null);
  assert.deepEqual(account.capabilities.attachmentLimits, { maxFiles: 0, maxFileBytes: 0 });
  for (let index = 0; index < 4; index++) {
    await createForm(server, cookie, "Contact form " + index);
  }
  const domains = Array.from({ length: 21 }, (_, index) => `site-${index}.example.test`);
  const form = await createForm(server, cookie, "Multi-site form", { domains });
  assert.deepEqual(form.domains, domains);

  const application = await server.call("/support", { origin: appOrigin, json: {
    type: "starter", name: "Applicant", email: "plan-review@example.test",
    subject: "Starter application", message: "I would like to use Forms4Web for a student project.",
  } });
  assert.equal(application.status, 202);
  const [request] = await server.operations.readSupport();
  assert.equal(request.id, application.data.requestId);
  assert.equal(request.type, "starter");
  assert.equal((await server.call("/me", { cookie })).data.workspace.plan, "free");

  const allowances = [
    ["starter", 5000, 90, 1, false, 0, 0],
    ["pro", 10000, 365, 4, true, 2, 5_000_000],
    ["business", 20000, 365, 11, true, 3, 10_000_000],
  ];
  for (const [plan, submissions, retention, seats, plus, maxFiles, maxFileBytes] of allowances) {
    server.store.db.prepare("UPDATE workspaces SET plan = ? WHERE id = ?").run(plan, account.workspace.id);
    const { workspace, capabilities } = (await server.call("/me", { cookie })).data;
    assert.equal(workspace.formLimit, null);
    assert.equal(workspace.submissionLimit, submissions);
    assert.equal(workspace.retentionDays, retention);
    assert.equal(workspace.memberLimit, seats);
    assert.equal(capabilities.apiKeys, plus);
    assert.equal(capabilities.attachments, plus);
    assert.deepEqual(capabilities.attachmentLimits, { maxFiles, maxFileBytes });
    assert.equal(capabilities.team, plus);
    assert.equal(capabilities.webhooks, true);
  }

  const key = await server.call("/workspace/api-keys", { cookie, json: { name: "Read submissions" } });
  assert.equal(key.status, 201);
  server.store.db.prepare("UPDATE workspaces SET plan = 'starter' WHERE id = ?").run(account.workspace.id);
  assert.equal((await server.call("/v1/forms", { token: key.data.token })).status, 403);
  assert.equal((await server.call("/workspace/api-keys", { cookie, json: { name: "Another key" } })).status, 403);
  assert.equal((await server.call("/forms/" + form.id, {
    method: "PATCH", cookie, json: { autoresponseMessage: "Thanks for writing." },
  })).status, 403);
});
