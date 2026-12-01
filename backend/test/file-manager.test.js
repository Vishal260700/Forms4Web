import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { day, loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";

const origin = "http://127.0.0.1:4173";
const filesPath = "/workspace/files";
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+j/TsAAAAASUVORK5CYII=", "base64");

async function setup(t) {
  const config = loadConfig({ NODE_ENV: "test", APP_ORIGIN: origin, DATA_PATH: ":memory:",
    DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64") });
  const app = createApp(config);
  const server = app.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await app.stop();
  });

  function call(path, { body, cookie, method } = {}) {
    const multipart = body instanceof FormData;
    return fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method: method ?? (body ? "POST" : "GET"),
      headers: { Origin: origin, ...(cookie && { Cookie: cookie }), ...(body && !multipart && { "Content-Type": "application/json" }) },
      body: body && (multipart ? body : JSON.stringify(body)),
    });
  }

  async function signIn(email) {
    const challenge = await (await call("/auth/request", { body: { email } })).json();
    const session = await call("/auth/verify", { body: { email, code: challenge.devCode } });
    assert.equal(session.status, 200);
    return { cookie: session.headers.get("set-cookie").split(";")[0], ...(await session.json()) };
  }

  async function form(actor, name) {
    const response = await call("/forms", { cookie: actor.cookie, body: { name } });
    assert.equal(response.status, 201);
    return (await response.json()).form;
  }

  async function attach(form, name, type, contents) {
    const body = new FormData();
    body.append("access_key", form.accessKey);
    body.append("message", "Sample submission");
    body.append("attachment", new Blob([contents], { type }), name);
    const response = await call("/submit", { body });
    assert.equal(response.status, 200);
    return (await response.json()).submissionId;
  }

  const { db } = app.store;
  function changePlan(actor, plan) {
    db.prepare("UPDATE workspaces SET plan = ? WHERE id = ?").run(plan, actor.workspace.id);
  }
  return { call, signIn, form, attach, changePlan, db };
}

test("file manager lists a workspace's attachments, discovers types and provides safe previews", async t => {
  const { call, signIn, form, attach, changePlan, db } = await setup(t);
  const owner = await signIn("files@example.test");
  const outsider = await signIn("other-files@example.test");
  changePlan(owner, "pro");
  changePlan(outsider, "pro");
  const a = await form(owner, "Onboarding");
  const b = await form(owner, "Help requests");
  const c = await form(outsider, "Another workspace");
  const text = "<script>console.log('shown as plain text')</script>";
  const photoSubmission = await attach(a, "photo.png", "image/png", png);
  const notesSubmission = await attach(b, "notes.txt", "text/plain", text);
  const fakeSubmission = await attach(b, "fake.png", "image/png", text);
  await attach(a, "summary.pdf", "application/pdf", "%PDF-1.4\n");
  await attach(c, "other.png", "image/png", png);
  const notesExpiry = new Date(Date.now() + 5 * day).toISOString();
  const setExpiry = db.prepare("UPDATE submissions SET expires_at = ? WHERE id = ?");
  setExpiry.run(notesExpiry, notesSubmission);
  setExpiry.run(null, fakeSubmission);
  const ownerReq = path => call(path, { cookie: owner.cookie });
  assert.equal((await call(filesPath)).status, 401);
  const all = await (await ownerReq(filesPath)).json();
  assert.equal(all.total, 4);
  assert.equal(all.storage.limit, 5_000_000_000);
  assert.equal(all.storage.used, png.length + 2 * Buffer.byteLength(text) + 9);
  assert.deepEqual(all.forms, [{ id: b.id, name: "Help requests" }, { id: a.id, name: "Onboarding" }]);
  const [photo, notes, fake, pdf] = ["photo.png", "notes.txt", "fake.png", "summary.pdf"]
    .map(name => all.files.find(file => file.name === name));
  assert.equal(photo.submissionId, photoSubmission);
  assert.equal(photo.preview, "image");
  assert.equal(photo.canOpenSubmission, true);
  assert.equal(notes.preview, "text");
  assert.equal(notes.kind, "document");
  assert.equal(notes.availableUntil, notesExpiry);
  assert.equal(fake.availableUntil, null);
  assert.equal(pdf.preview, "pdf");

  const filtered = await (await ownerReq(`${filesPath}?q=HELP&kind=document&form=${b.id}`)).json();
  assert.deepEqual(filtered.files.map(file => file.id), [notes.id]);
  const page = await (await ownerReq(`${filesPath}?sort=name&limit=1&offset=1`)).json();
  assert.equal(page.total, 4);
  assert.equal(page.offset, 1);
  assert.equal(page.files[0].id, notes.id);
  assert.equal((await ownerReq(`${filesPath}?limit=100`)).status, 400);

  const path = file => `${filesPath}/${file.id}`;
  assert.equal((await call(path(photo))).status, 401);
  assert.equal((await call(path(photo), { cookie: outsider.cookie })).status, 404);
  assert.deepEqual(await (await ownerReq(path(photo))).json(), { file: photo });
  const image = await ownerReq(`${path(photo)}/preview`);
  assert.equal(image.headers.get("content-type"), "image/png");
  assert.equal(image.headers.get("cross-origin-resource-policy"), "same-origin");
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  const downloaded = await ownerReq(`${path(photo)}/download`);
  assert.match(downloaded.headers.get("content-disposition"), /attachment; filename="?photo\.png"?$/);
  assert.match(downloaded.headers.get("content-type"), /^application\/octet-stream/);
  await downloaded.arrayBuffer();
  const document = await ownerReq(`${path(notes)}/preview`);
  assert.match(document.headers.get("content-type"), /^application\/json/);
  assert.deepEqual(await document.json(), { text, truncated: false });
  assert.equal((await ownerReq(`${path(fake)}/preview`)).status, 415);
  const pdfPreview = await ownerReq(`${path(pdf)}/preview`);
  assert.equal(pdfPreview.headers.get("content-type"), "application/pdf");
  assert.match(pdfPreview.headers.get("content-security-policy"), /^sandbox/);
  await pdfPreview.arrayBuffer();
  assert.equal((await call(`${path(photo)}/preview`, { cookie: outsider.cookie })).status, 404);

  setExpiry.run(new Date(0).toISOString(), notesSubmission);
  const spamFlaggedAt = Date.now() - 8 * day;
  db.prepare("UPDATE submissions SET spam_at = ? WHERE id = ?").run(new Date(spamFlaggedAt).toISOString(), photoSubmission);
  const { file: spam } = await (await ownerReq(path(photo))).json();
  assert.equal(spam.spam, true);
  assert.equal(spam.availableUntil, new Date(spamFlaggedAt + 30 * day).toISOString());
  db.prepare("UPDATE submissions SET created_at = ? WHERE id = ?").run(new Date(Date.now() - 45 * day).toISOString(), pdf.submissionId);
  changePlan(owner, "free");
  assert.equal((await ownerReq(path(photo))).status, 404);
  assert.equal((await ownerReq(path(notes))).status, 404);
  assert.equal((await ownerReq(`${path(photo)}/preview`)).status, 404);
  assert.equal((await ownerReq(`${path(notes)}/download`)).status, 404);
  const retained = await (await ownerReq(`${filesPath}?sort=name`)).json();
  assert.deepEqual(retained.files.map(file => [file.id, file.canOpenSubmission]), [[fake.id, true], [pdf.id, false]]);
  assert.deepEqual(await (await ownerReq(path(pdf))).json(), { file: retained.files[1] });
  const archived = await ownerReq(`${path(pdf)}/download`);
  assert.equal(archived.status, 200);
  assert.equal(await archived.text(), "%PDF-1.4\n");
  const fromSubmission = `/forms/${a.id}/submissions/${pdf.submissionId}/attachments/${pdf.id}`;
  assert.equal((await ownerReq(fromSubmission)).status, 404);
});

test("file deletion honors editor grants and atomically updates attachment storage", async t => {
  const { call, signIn, form, attach, changePlan } = await setup(t);
  const owner = await signIn("files-owner@example.test");
  const outsider = await signIn("files-outsider@example.test");
  changePlan(owner, "pro");
  changePlan(outsider, "pro");
  async function addMember(address, access) {
    const invite = await call("/workspace/invitations", { body: { email: address, access }, cookie: owner.cookie });
    assert.equal(invite.status, 201);
    const id = new URL((await invite.json()).invitation.url).pathname.split("/").at(-1);
    const actor = await signIn(address);
    assert.equal((await call("/workspace/join", { body: { id }, cookie: actor.cookie })).status, 200);
    return actor;
  }
  const viewer = await addMember("files-viewer@example.test", "view");
  const editor = await addMember("files-editor@example.test", "edit");
  const ownerForm = await form(owner, "Shared assets");
  const foreignForm = await form(outsider, "Private assets");
  const submission = await attach(ownerForm, "a.txt", "text/plain", "first");
  await attach(ownerForm, "b.txt", "text/plain", "second");
  await attach(foreignForm, "outside.txt", "text/plain", "outside");
  const list = async actor => (await call(filesPath + "?sort=name", { cookie: actor.cookie })).json();
  const [first, second] = (await list(viewer)).files;
  const [foreign] = (await list(outsider)).files;
  const viewerDetails = await call(`${filesPath}/${first.id}`, { cookie: viewer.cookie });
  assert.deepEqual(await viewerDetails.json(), { file: first });
  const bulk = (actor, ids) => call(`${filesPath}/delete`, { body: { ids }, cookie: actor.cookie });
  assert.equal((await bulk(viewer, [first.id])).status, 403);
  assert.equal((await bulk(editor, [first.id, foreign.id])).status, 404);
  assert.deepEqual((await list(owner)).files.map(file => file.id), [first.id, second.id]);
  const deleted = await bulk(editor, [first.id, second.id, second.id]);
  assert.deepEqual(await deleted.json(), { deleted: 2 });
  const remaining = await list(owner);
  assert.deepEqual(remaining.files, []);
  assert.equal((await call(`${filesPath}/${first.id}`, { cookie: viewer.cookie })).status, 404);
  assert.equal(remaining.storage.used, 0);
  assert.equal((await list(outsider)).total, 1);
  const row = await call(`/forms/${ownerForm.id}/submissions/${submission}`, { cookie: owner.cookie });
  assert.deepEqual((await row.json()).submission.attachments, []);

  await attach(ownerForm, "last.txt", "text/plain", "last");
  const [last] = (await list(owner)).files;
  const individual = await call(`${filesPath}/${last.id}`, { method: "DELETE", cookie: owner.cookie });
  assert.deepEqual(await individual.json(), { deleted: 1 });
  assert.equal((await list(owner)).storage.used, 0);
});
