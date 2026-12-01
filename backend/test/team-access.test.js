import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";

const origin = "http://127.0.0.1:4173";
const inviteToken = ({ data }) => new URL(data.invitation.url).pathname.split("/").at(-1);

async function setup(t, overrides = {}, providers = {}) {
  const config = loadConfig({
    NODE_ENV: "test", APP_ORIGIN: origin, DATA_PATH: ":memory:",
    DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    GOOGLE_SHEETS_CLIENT_ID: "test-client-id", GOOGLE_SHEETS_CLIENT_SECRET: "test-client-secret",
    ...overrides,
  });
  const app = createApp(config, {
    webhookSend: async () => {},
    googleSheetsFetch: () => assert.fail("This test does not call Google"),
    ...providers,
  });
  const server = app.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await app.stop();
  });

  async function call(path, { body, cookie, method, search } = {}) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}${search ?? ""}`, {
      method: method ?? (body ? "POST" : "GET"),
      headers: { Origin: origin, ...(cookie && { Cookie: cookie }), ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body),
    });
    const data = await response.json();
    return { data, status: response.status, headers: response.headers };
  }

  async function signIn(email) {
    const request = await call("/auth/request", { body: { email } });
    const verify = await call("/auth/verify", { body: { email, code: request.data.devCode } });
    assert.equal(verify.status, 200);
    return {
      cookie: verify.headers.get("set-cookie").split(";")[0],
      user: verify.data.user,
      workspace: verify.data.workspace.id,
      workspaces: verify.data.workspaces,
    };
  }

  return { call, signIn, db: app.store.db, unpack: app.store.unpack, start: app.start };
}

test("workspace deletion requires the active owner and preserves access to another workspace", async t => {
  const { call, signIn, db } = await setup(t);
  const owner = await signIn("workspace-delete-owner@example.test");
  const teammate = await signIn("workspace-delete-teammate@example.test");
  const { cookie } = owner;
  const remove = (id, name, actingCookie = cookie) => call("/workspace", {
    method: "DELETE", cookie: actingCookie, body: { id, name },
  });
  assert.equal((await remove(owner.workspace, "Personal workspace")).status, 409);

  const name = "Studio projects";
  const created = await call("/workspace", { cookie, body: { name } });
  assert.equal(created.status, 201);
  const { id: workspace } = created.data.workspace;
  assert.equal((await remove(owner.workspace, "Personal workspace")).status, 409);
  assert.equal((await remove(workspace, "Wrong name")).status, 400);

  db.prepare("UPDATE workspaces SET stripe_subscription = ? WHERE id = ?").run("test-subscription", workspace);
  assert.match((await remove(workspace, name)).data.error, /active subscription/);
  db.prepare("UPDATE workspaces SET stripe_subscription = NULL, checkout_until = ? WHERE id = ?")
    .run(Date.now() + 60_000, workspace);
  assert.match((await remove(workspace, name)).data.error, /billing checkout/);
  db.prepare("UPDATE workspaces SET checkout_until = NULL WHERE id = ?").run(workspace);

  db.prepare("INSERT INTO memberships (workspace, user_id, role) VALUES (?, ?, 'member')").run(workspace, teammate.user.id);
  assert.equal((await call("/workspace/switch", { cookie: teammate.cookie, body: { id: workspace } })).status, 200);
  assert.equal((await remove(workspace, name, teammate.cookie)).status, 403);
  const changeTeammateAccess = active => db.prepare("UPDATE memberships SET active = ? WHERE workspace = ? AND user_id = ?")
    .run(active, teammate.workspace, teammate.user.id);
  changeTeammateAccess(0);
  assert.match((await remove(workspace, name)).data.error, /each active team member/);
  changeTeammateAccess(1);

  const form = await call("/forms", { cookie, body: { name: "Studio contact" } });
  assert.equal(form.status, 201);
  const result = await remove(workspace, name);
  assert.equal(result.status, 200);
  assert.equal(result.data.workspace.id, owner.workspace);
  assert.deepEqual(result.data.workspaces.map(entry => entry.id), [owner.workspace]);
  assert.equal((await call("/me", { cookie })).data.workspace.id, owner.workspace);
  assert.equal((await call("/me", { cookie: teammate.cookie })).status, 401);
  assert.equal(db.prepare("SELECT id FROM forms WHERE id = ?").get(form.data.form.id), undefined);
  assert.equal((await call("/workspace/switch", { cookie, body: { id: workspace } })).status, 404);
});

test("Cognito mirrors verified identity and accepted workspace membership while setup persists", async t => {
  const { setTimeout: delay } = await import("node:timers/promises");
  const accounts = new Map();
  const groups = new Map();
  const missing = name => Object.assign(new Error(name), { name });
  const cognitoClient = {
    async send(command) {
      const { UserPoolId, Username, UserAttributes, MessageAction, GroupName, Description } = command.input;
      assert.equal(UserPoolId, "us-east-1_Test");
      const account = accounts.get(Username);
      switch (command.constructor.name) {
        case "AdminGetUserCommand":
          if (!account) throw missing("UserNotFoundException");
          return { Enabled: true, UserAttributes: account.attributes };
        case "AdminCreateUserCommand":
          assert.equal(MessageAction, "SUPPRESS");
          accounts.set(Username, { attributes: UserAttributes, groups: new Set() });
          return {};
        case "AdminListGroupsForUserCommand":
          return { Groups: [...account.groups].map(name => ({ GroupName: name })) };
        case "AdminAddUserToGroupCommand":
          assert.ok(groups.has(GroupName));
          account.groups.add(GroupName);
          return {};
        case "AdminRemoveUserFromGroupCommand":
          account.groups.delete(GroupName);
          return {};
        case "GetGroupCommand":
          if (!groups.has(GroupName)) throw missing("ResourceNotFoundException");
          return { Group: { GroupName, Description: groups.get(GroupName) } };
        case "CreateGroupCommand":
        case "UpdateGroupCommand":
          groups.set(GroupName, Description);
          return {};
        default:
          assert.fail("Unexpected command " + command.constructor.name);
      }
    },
  };
  const { call, signIn, db, start } = await setup(t, { COGNITO_USER_POOL_ID: "us-east-1_Test" }, { cognitoClient });
  const owner = await signIn("setup-owner@example.test");
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(owner.workspace);
  start();

  async function waitFor(check) {
    for (let attempt = 0; attempt < 140; attempt++) {
      if (await check()) return;
      await delay(40);
    }
    assert.fail("The expected directory or mail update did not arrive.");
  }

  const { cookie } = owner;
  await waitFor(() => accounts.get(owner.user.id)?.groups.has("workspace-" + owner.workspace));
  const invite = await call("/workspace/invitations", { cookie, body: { email: "setup-member@example.test", access: "edit" } });
  const token = inviteToken(invite);
  await waitFor(async () => (await call("/workspace/members", { cookie })).data.invitations?.[0]?.delivery === "captured");
  assert.equal(accounts.size, 1);
  const member = await signIn("setup-member@example.test");
  const before = await call("/me", { cookie: member.cookie });
  assert.deepEqual(before.data.onboarding, { revision: 0, step: "welcome" });
  assert.equal(before.data.workspaces.length, 1);
  assert.equal(before.data.hasWorkspaceInvitations, true);
  const inbox = await call("/me/workspace-invitations", { cookie: member.cookie });
  assert.deepEqual(inbox.data.invitations.map(({ id, access }) => ({ id, access })), [{ id: token, access: "edit" }]);
  const joined = await call("/workspace/join", { cookie: member.cookie, body: { id: inbox.data.invitations[0].id } });
  assert.equal(joined.status, 200);
  assert.equal(joined.data.workspace.id, owner.workspace);
  assert.equal(joined.data.hasWorkspaceInvitations, false);
  await waitFor(() => accounts.get(member.user.id)?.groups.has("workspace-" + owner.workspace));
  const save = body => call("/me/onboarding", { method: "PATCH", cookie: member.cookie, body });
  assert.equal((await save({ step: "workspace", revision: 0 })).status, 200);
  assert.equal((await save({ step: "role", name: "My forms", revision: 0 })).status, 409);
  assert.equal((await save({ step: "role", name: "My forms", revision: 1 })).status, 200);
  assert.deepEqual((await call("/me", { cookie: member.cookie })).data.onboarding, {
    revision: 2, step: "role", name: "My forms",
  });
  let revision = 2;
  for (const step of ["goal", "source", "volume", "team", "plan", "ready"]) {
    assert.equal((await save({ step, revision })).status, 200);
    revision++;
  }
  const done = await save({ step: "ready", revision, complete: true });
  assert.equal(done.data.onboarding, null);
  assert.equal(done.data.workspace.name, "Personal workspace");
  assert.equal(done.data.workspaces.find(workspace => workspace.id === member.workspace).name, "My forms");
  await waitFor(() => groups.get("workspace-" + member.workspace) === "My forms");
  const activation = active => call(`/workspace/members/${member.user.id}/activation`, { method: "PUT", cookie, body: { active } });
  assert.equal((await activation(false)).status, 200);
  await waitFor(() => !accounts.get(member.user.id)?.groups.has("workspace-" + owner.workspace));
  assert.equal((await activation(true)).status, 200);
  await waitFor(() => accounts.get(member.user.id)?.groups.has("workspace-" + owner.workspace));
  const removed = await call("/workspace/members/" + member.user.id, { method: "DELETE", cookie });
  assert.equal(removed.status, 200);
  await waitFor(() => !accounts.get(member.user.id)?.groups.has("workspace-" + owner.workspace));
});

test("a first-time invitee can finish setup in their active joined workspace", async t => {
  const { call, signIn, db } = await setup(t);
  const owner = await signIn("welcome-owner@example.test");
  const member = await signIn("welcome-member@example.test");
  await db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(owner.workspace);
  const invitation = await call("/workspace/invitations", {
    cookie: owner.cookie, body: { email: member.user.email, access: "edit" },
  });
  assert.equal(invitation.status, 201);

  const save = (joinedWorkspace, revision = 0) => call("/me/onboarding", {
    method: "PATCH", cookie: member.cookie, body: { joinedWorkspace, revision },
  });
  const switchTo = id => call("/workspace/switch", { cookie: member.cookie, body: { id } });
  assert.equal((await save(member.workspace)).status, 409);
  assert.equal((await save(owner.workspace)).status, 409);

  const joined = await call("/workspace/join", { cookie: member.cookie, body: { id: inviteToken(invitation) } });
  assert.equal(joined.data.workspace.id, owner.workspace);
  assert.equal(joined.data.workspace.canManageForms, true);
  assert.deepEqual(joined.data.onboarding, { revision: 0, step: "welcome" });
  assert.equal((await save(owner.workspace, 1)).status, 409);
  assert.equal((await switchTo(member.workspace)).status, 200);
  assert.equal((await save(owner.workspace)).status, 409);
  assert.equal((await switchTo(owner.workspace)).status, 200);

  const finished = await save(owner.workspace);
  assert.equal(finished.status, 200);
  assert.equal(finished.data.workspace.id, owner.workspace);
  assert.equal(finished.data.onboarding, null);
  assert.equal(finished.data.workspaces.find(workspace => workspace.id === member.workspace).name, "Personal workspace");
  assert.equal((await save(owner.workspace)).data.onboarding, null);
  assert.equal((await call("/me", { cookie: member.cookie })).data.onboarding, null);
});

test("deactivation revokes workspace access and activation honors seats reserved by invitations", async t => {
  const { call, signIn, db } = await setup(t, { RUNTIME_ROLE: "api" });
  const owner = await signIn("activation-owner@example.test");
  const editor = await signIn("activation-editor@example.test");
  const viewer = await signIn("activation-viewer@example.test");
  const { workspace, cookie } = owner;
  await db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(workspace);
  const invite = (email, access = "view") => call("/workspace/invitations", { cookie, body: { email, access } });
  const open = (invitation, user) => call("/workspace/join", { cookie: user.cookie, body: { id: inviteToken(invitation) } });
  const activation = (userId, active, as = owner) => call(`/workspace/members/${userId}/activation`, {
    method: "PUT", cookie: as.cookie, body: { active },
  });
  const roster = as => call("/workspace/members", { cookie: as.cookie });
  const addresses = async () => (await call("/workspace/notification-addresses", { cookie })).data.addresses.map(entry => entry.email);
  const originalInvite = await invite(editor.user.email, "edit");
  assert.equal((await open(originalInvite, editor)).data.workspace.canManageForms, true);
  assert.equal((await open(await invite(viewer.user.email), viewer)).status, 200);
  assert.equal((await activation(editor.user.id, false, viewer)).status, 403);
  assert.equal((await activation(owner.user.id, false)).status, 404);
  assert.ok((await addresses()).includes(editor.user.email));

  assert.equal((await activation(editor.user.id, false)).status, 200);
  assert.equal((await activation(editor.user.id, false)).status, 200);
  assert.deepEqual((await roster(owner)).data.members.find(row => row.id === editor.user.id), {
    id: editor.user.id, email: editor.user.email, role: "member", status: "inactive", access: "edit",
  });
  assert.ok(!(await roster(viewer)).data.members.some(row => row.id === editor.user.id));
  assert.ok(!(await addresses()).includes(editor.user.email));
  assert.equal((await call("/forms", { cookie: editor.cookie })).status, 401);
  assert.equal((await invite(editor.user.email)).status, 409);

  const signedBackIn = await signIn(editor.user.email);
  assert.equal(signedBackIn.workspace, editor.workspace);
  assert.deepEqual(signedBackIn.workspaces.map(row => row.id), [editor.workspace]);
  const switchToTeam = () => call("/workspace/switch", { cookie: signedBackIn.cookie, body: { id: workspace } });
  assert.equal((await switchToTeam()).status, 404);
  assert.equal((await open(originalInvite, signedBackIn)).status, 404);

  const firstReservation = await invite("first-reservation@example.test");
  const secondReservation = await invite("second-reservation@example.test");
  assert.equal(firstReservation.status, 201);
  assert.equal(secondReservation.status, 201);
  assert.equal((await activation(editor.user.id, true)).status, 409);
  const canceled = await call(`/workspace/invitations/${secondReservation.data.invitation.id}`, { method: "DELETE", cookie });
  assert.equal(canceled.status, 200);
  assert.equal((await activation(editor.user.id, true)).status, 200);
  assert.equal((await activation(editor.user.id, true)).status, 200);
  assert.equal((await switchToTeam()).data.workspace.canManageForms, true);
  assert.ok((await addresses()).includes(editor.user.email));

  assert.equal((await activation(editor.user.id, false)).status, 200);
  assert.equal((await call(`/workspace/members/${editor.user.id}`, { method: "DELETE", cookie })).status, 200);
  assert.ok(!(await roster(owner)).data.members.some(row => row.id === editor.user.id));
  assert.equal((await invite(editor.user.email)).status, 201);
});

test("an invitation link opens only the requested workspace for an eligible signed-in address", async t => {
  const { call, signIn, db, unpack } = await setup(t, { RUNTIME_ROLE: "api" });
  const owner = await signIn("invite-owner@example.test");
  const otherOwner = await signIn("other-invite-owner@example.test");
  const invited = await signIn("intended-invitee@example.test");
  const outsider = await signIn("unrelated-invitee@example.test");
  const makePaid = db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?");
  await makePaid.run(owner.workspace);
  await makePaid.run(otherOwner.workspace);

  const invite = (from, access) => call("/workspace/invitations", {
    cookie: from.cookie, body: { email: invited.user.email, access },
  });
  const ownerInvite = await invite(owner, "edit");
  assert.equal(ownerInvite.status, 201);
  const ownerToken = inviteToken(ownerInvite);
  const otherInvite = await invite(otherOwner, "view");
  assert.equal(otherInvite.status, 201);
  const jobs = await db.prepare("SELECT payload FROM dispatch_jobs WHERE kind = 'invitation-email'").all();
  const notices = jobs.map(job => unpack(job.payload));
  assert.ok(notices.some(mail => mail.invitationId === ownerInvite.data.invitation.id));

  const open = (id, user) => call("/workspace/join", { cookie: user?.cookie, body: { id } });
  assert.equal((await open(ownerToken)).status, 401);
  assert.equal((await open(ownerToken, outsider)).status, 404);
  assert.equal((await open(owner.workspace, invited)).status, 404);
  assert.equal((await call("/me", { cookie: outsider.cookie })).data.workspace.id, outsider.workspace);
  assert.equal((await call("/workspace/switch", { cookie: invited.cookie, body: { id: owner.workspace } })).status, 404);

  const response = await open(ownerToken, invited);
  assert.equal(response.status, 200);
  assert.equal(response.data.workspace.id, owner.workspace);
  assert.equal(response.data.workspace.role, "member");
  assert.equal(response.data.workspace.canManageForms, true);
  assert.equal((await call("/me", { cookie: invited.cookie })).data.workspace.id, owner.workspace);
  assert.equal((await open(ownerToken, invited)).status, 200);
  assert.equal((await call("/workspace/members", { cookie: owner.cookie })).data.invitations.length, 0);
  assert.equal((await call("/workspace/members", { cookie: otherOwner.cookie })).data.invitations.length, 1);

  await db.prepare("UPDATE invitations SET expires_at = ? WHERE id = ?")
    .run(Date.now() - 1000, otherInvite.data.invitation.id);
  assert.equal((await open(inviteToken(otherInvite), invited)).status, 404);
  const resent = await invite(otherOwner, "view");
  assert.equal(resent.status, 201);
  assert.equal((await open(inviteToken(otherInvite), invited)).status, 404);
  const cancel = await call(`/workspace/invitations/${otherInvite.data.invitation.id}`, { method: "DELETE", cookie: otherOwner.cookie });
  assert.equal(cancel.status, 200);
  assert.equal((await open(inviteToken(resent), invited)).status, 404);
  assert.equal((await call("/me", { cookie: invited.cookie })).data.workspace.id, owner.workspace);
});

test("resend renews only the displayed invitation, and expired invitations never appear in the recipient inbox", async t => {
  const { call, signIn, db } = await setup(t, { RUNTIME_ROLE: "api" });
  const owner = await signIn("resend-owner@example.test");
  const invitee = await signIn("resend-invitee@example.test");
  const outsider = await signIn("resend-outsider@example.test");
  const { cookie } = owner;
  await db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(owner.workspace);
  const create = (email, access = "edit") => call("/workspace/invitations", { cookie, body: { email, access } });
  const rowPath = row => "/workspace/invitations/" + row.id;
  const resend = (row, as = owner) => call(rowPath(row) + "/resend", { cookie: as.cookie, body: { revision: row.revision } });
  const cancel = row => call(rowPath(row), { method: "DELETE", cookie, body: { revision: row.revision } });
  const inbox = as => call("/me/workspace-invitations", { cookie: as?.cookie });
  const preview = row => call("/workspace/invitations/" + row.revision, { cookie: invitee.cookie });

  const created = await create(invitee.user.email);
  assert.equal(created.status, 201);
  const first = created.data.invitation;
  assert.equal((await inbox()).status, 401);
  assert.deepEqual((await inbox(outsider)).data.invitations, []);
  assert.equal((await resend(first, outsider)).status, 404);
  assert.deepEqual((await inbox(invitee)).data.invitations.map(row => row.id), [first.revision]);

  await db.prepare("UPDATE invitations SET expires_at = ? WHERE id = ?").run(Date.now() - 1000, first.id);
  const expired = (await call("/workspace/members", { cookie })).data.invitations[0];
  assert.equal(expired.expired, true);
  assert.equal(expired.url, null);
  assert.deepEqual((await inbox(invitee)).data.invitations, []);
  assert.equal((await preview(first)).status, 404);

  const rotated = await resend(expired);
  assert.equal(rotated.status, 201);
  const current = rotated.data.invitation;
  assert.equal(current.id, first.id);
  assert.equal(current.access, "edit");
  assert.notEqual(current.revision, first.revision);
  assert.deepEqual((await inbox(invitee)).data.invitations.map(row => row.id), [current.revision]);
  assert.equal((await resend(expired)).status, 409);
  assert.equal((await cancel(expired)).status, 409);
  assert.equal((await preview(first)).status, 404);
  assert.equal((await preview(current)).data.access, "edit");

  assert.equal((await cancel(current)).status, 200);
  assert.equal((await resend(current)).status, 404);
  assert.deepEqual((await inbox(invitee)).data.invitations, []);
  assert.equal((await preview(current)).status, 404);
  assert.equal((await db.prepare("SELECT count(*) AS count FROM dispatch_jobs WHERE kind = 'invitation-email'").get()).count, 2);
});

test("workspace owners grant paid form editing without granting ownership", async t => {
  const { call, signIn, db } = await setup(t);
  const owner = await signIn("owner@example.test");
  const { workspace, cookie } = owner;
  const invite = body => call("/workspace/invitations", { body, cookie });
  const plan = next => db.prepare("UPDATE workspaces SET plan = ? WHERE id = ?").run(next, workspace);
  const switchWorkspace = (user, id = workspace) => call("/workspace/switch", { cookie: user.cookie, body: { id } });
  const changeAccess = (member, access, as = owner) =>
    call("/workspace/members/" + member.id, { method: "PATCH", cookie: as.cookie, body: { access } });

  assert.equal((await invite({ email: "editor@example.test", access: "edit" })).status, 403);
  plan("pro");
  const created = await call("/forms", { cookie, body: { name: "Shared form" } });
  assert.equal(created.status, 201);
  const form = created.data.form;
  const path = "/forms/" + form.id;
  const legacyInvite = await invite({ email: "viewer@example.test" });
  assert.equal(legacyInvite.data.invitation.access, "view");
  const editorInvite = await invite({ email: "editor@example.test", access: "edit" });
  assert.equal(editorInvite.data.invitation.access, "edit");
  const pending = await call("/workspace/members", { cookie });
  assert.deepEqual(pending.data.invitations.map(({ email, access }) => [email, access]), [
    ["editor@example.test", "edit"], ["viewer@example.test", "view"],
  ]);

  const viewer = await signIn("viewer@example.test");
  const editor = await signIn("editor@example.test");
  const viewerSession = await call("/workspace/join", { cookie: viewer.cookie, body: { id: inviteToken(legacyInvite) } });
  const editorSession = await call("/workspace/join", { cookie: editor.cookie, body: { id: inviteToken(editorInvite) } });
  assert.equal(viewerSession.data.workspace.canManageForms, false);
  assert.equal(editorSession.data.workspace.canManageForms, true);
  assert.equal(editorSession.data.workspace.role, "member");
  assert.equal((await call(path + "/submissions", { cookie: viewer.cookie })).status, 200);
  assert.equal((await call(path + "/integrations", { cookie: viewer.cookie })).status, 403);
  assert.equal((await call(path, { method: "PATCH", cookie: viewer.cookie, body: { name: "No edit" } })).status, 403);
  assert.equal((await call("/workspace/notification-addresses", { cookie: viewer.cookie })).status, 403);

  const editorCreated = await call("/forms", { cookie: editor.cookie, body: { name: "Editor form" } });
  assert.equal(editorCreated.status, 201);
  const updated = await call(path, { method: "PATCH", cookie: editor.cookie, body: {
    name: "Renamed shared form",
    recipientEmails: [owner.user.email, editor.user.email],
  } });
  assert.deepEqual(updated.data.form.recipientEmails, [owner.user.email, editor.user.email]);
  assert.equal(updated.data.form.webhookSigningSecret, undefined);
  const configured = await call(path + "/integrations", { cookie: editor.cookie, body: {
    name: "Inbox copy", format: "json", url: "https://receiver.example.test/events",
  } });
  assert.equal(configured.status, 201);
  assert.equal(configured.data.signingSecret, undefined);
  assert.equal(configured.data.destinations[0].hostname, "receiver.example.test");
  assert.equal((await call(path + "/google-sheets/authorize", { cookie: editor.cookie, body: {} })).status, 200);
  assert.equal((await call("/workspace/notification-addresses", { cookie: editor.cookie })).status, 200);
  assert.equal((await call("/workspace/notification-addresses/request", {
    cookie: editor.cookie, body: { email: "third@example.test" },
  })).status, 403);
  assert.equal((await call(path, { method: "DELETE", cookie: editor.cookie })).status, 403);
  assert.equal((await call(path + "/rotate-key", { method: "POST", cookie: editor.cookie })).status, 403);
  assert.equal((await call("/workspace/api-keys", { cookie: editor.cookie })).status, 403);
  assert.equal((await call("/billing/invoices", { cookie: editor.cookie })).status, 403);
  assert.equal((await changeAccess(viewer.user, "edit", editor)).status, 403);

  const { data: accepted } = await call("/submit", { body: { access_key: form.accessKey, message: "Hello!" } });
  const submission = path + "/submissions/" + accepted.submissionId;
  assert.equal((await call(submission, { method: "PATCH", cookie: editor.cookie, body: { folder: "spam" } })).status, 200);

  assert.equal((await changeAccess(viewer.user, "edit")).status, 200);
  assert.equal((await call("/me", { cookie: viewer.cookie })).data.workspace.canManageForms, true);
  assert.equal((await changeAccess(viewer.user, "view")).status, 200);
  assert.equal((await call("/me", { cookie: viewer.cookie })).data.workspace.canManageForms, false);

  plan("free");
  assert.equal((await call("/me", { cookie: editor.cookie })).data.workspace.canManageForms, false);
  assert.equal((await call(path + "/submissions?folder=spam", { cookie: editor.cookie })).status, 200);
  assert.equal((await call(path, { method: "PATCH", cookie: editor.cookie, body: { name: "Downgraded" } })).status, 403);
  assert.equal((await changeAccess(viewer.user, "edit")).status, 403);
  assert.equal((await changeAccess(editor.user, "view")).status, 200);
  plan("pro");
  assert.equal((await call("/me", { cookie: editor.cookie })).data.workspace.canManageForms, false);
});
