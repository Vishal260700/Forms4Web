import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { exportJWK, generateKeyPair, SignJWT } from "jose";
import { loadConfig } from "../src/config.js";
import { digest } from "../src/primitives.js";
import { createApp } from "../src/server.js";

const origin = "http://127.0.0.1:4173";
const clientId = "forms4web-test-client.apps.googleusercontent.com";
const clientSecret = "mock-client-secret";

async function start(t, enabled = true, googleOnly = false) {
  const config = loadConfig({
    NODE_ENV: "test",
    DATA_PATH: ":memory:",
    ...(enabled ? { GOOGLE_SIGN_IN_CLIENT_ID: clientId, GOOGLE_SIGN_IN_CLIENT_SECRET: clientSecret } : {}),
    GOOGLE_SIGN_IN_ONLY: googleOnly ? "1" : "0",
  });
  const { privateKey, publicKey } = await generateKeyPair("RS256");
  const key = { ...await exportJWK(publicKey), alg: "RS256", kid: "google-fixture", use: "sig" };
  const results = new Map();
  let exchanges = 0;
  const app = createApp(config, {
    googleSignInFetch: async (target, options) => {
      if (String(target) === "https://www.googleapis.com/oauth2/v3/certs") return Response.json({ keys: [key] });
      assert.equal(String(target), "https://oauth2.googleapis.com/token");
      assert.equal(options.redirect, "error");
      exchanges++;
      const params = options.body;
      const result = results.get(params.get("code"));
      if (!result) return Response.json({ error: "invalid_grant" }, { status: 400 });
      assert.equal(params.get("client_id"), clientId);
      assert.equal(params.get("client_secret"), clientSecret);
      assert.equal(params.get("redirect_uri"), origin + "/api/auth/google/callback");
      assert.equal(params.get("grant_type"), "authorization_code");
      assert.equal(digest(params.get("code_verifier")), result.expectedChallenge);
      const { expectedChallenge, ...claims } = result;
      const token = await new SignJWT(claims)
        .setProtectedHeader({ alg: "RS256", kid: key.kid })
        .sign(privateKey);
      return Response.json({ id_token: token, access_token: "unused" });
    },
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
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  async function call(path, { cookie, json, requestOrigin = origin } = {}) {
    const response = await fetch(base + path, {
      method: json ? "POST" : "GET",
      redirect: "manual",
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(json ? { Origin: requestOrigin, "Content-Type": "application/json" } : {}),
      },
      body: json ? JSON.stringify(json) : undefined,
    });
    return {
      status: response.status,
      location: response.headers.get("Location"),
      cookies: response.headers.getSetCookie(),
      body: response.headers.get("Content-Type")?.startsWith("application/json") ? await response.json() : null,
    };
  }
  async function startLogin(code, returnTo, claimOverrides) {
    const response = await call("/auth/google/start", { json: { returnTo } });
    assert.equal(response.status, 200);
    const cookie = response.cookies[0].split(";")[0];
    assert.match(response.cookies[0], /HttpOnly.*SameSite=Lax/);
    const authorization = new URL(response.body.url);
    assert.equal(authorization.origin, "https://accounts.google.com");
    assert.equal(authorization.searchParams.get("response_type"), "code");
    assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
    assert.equal(authorization.searchParams.get("redirect_uri"), origin + "/api/auth/google/callback");
    const now = Math.floor(Date.now() / 1000);
    results.set(code, {
      iss: "https://accounts.google.com",
      aud: clientId,
      sub: "google-user-first",
      iat: now,
      exp: now + 600,
      email: "person@gmail.com",
      email_verified: true,
      nonce: authorization.searchParams.get("nonce"),
      name: "Google Test User",
      expectedChallenge: authorization.searchParams.get("code_challenge"),
      ...claimOverrides,
    });
    const state = authorization.searchParams.get("state");
    const path = "/auth/google/callback?" + new URLSearchParams({ state, code });
    return { cookie, state, path, complete: () => call(path, { cookie }) };
  }
  async function signInByCode(email) {
    const challenge = await call("/auth/request", { json: { email } });
    return call("/auth/verify", { json: { email, code: challenge.body.devCode } });
  }
  return { app, call, startLogin, signInByCode, exchangeCount: () => exchanges };
}

function sessionCookie(response) {
  return response.cookies.find(cookie => cookie.startsWith("forms4web_session="))?.split(";")[0];
}

test("Google sign-in is disabled unless both credentials are configured", async t => {
  const { call } = await start(t, false);
  assert.deepEqual((await call("/auth/options")).body, { google: false, email: true });
  assert.equal((await call("/auth/google/start", { json: {} })).status, 404);
  assert.throws(() => loadConfig({ GOOGLE_SIGN_IN_CLIENT_ID: clientId }), /Set both GOOGLE_SIGN_IN/);
  assert.throws(() => loadConfig({ GOOGLE_SIGN_IN_ONLY: "1" }), /Configure Google sign-in credentials/);
});

test("Google-only mode closes legacy sign-in and leaves account deletion verification available", async t => {
  const server = await start(t, true, true);
  assert.deepEqual((await server.call("/auth/options")).body, { google: true, email: false });
  for (const [path, json] of [
    ["/auth/request", { email: "person@gmail.com" }],
    ["/auth/verify", { email: "person@gmail.com", code: "123456" }],
    ["/auth/password", { email: "person@gmail.com", password: "TestPassword1" }],
  ]) {
    const rejected = await server.call(path, { json });
    assert.equal(rejected.status, 403);
    assert.equal(sessionCookie(rejected), undefined);
  }

  const rejected = await server.startLogin("unhosted", "/app/login", { email: "person@example.test" });
  assert.match((await rejected.complete()).location, /google=google-account$/);
  const google = await server.startLogin("valid", "/app/login");
  const cookie = sessionCookie(await google.complete());
  assert.ok(cookie);
  assert.equal((await server.call("/me", { cookie })).body.capabilities.changeSignInEmail, false);
  assert.equal((await server.call("/me/email/request", { cookie, json: { email: "another@example.test" } })).status, 403);
  assert.equal((await server.call("/me/email/verify", { cookie, json: { email: "another@example.test", currentCode: "123456", newCode: "123456" } })).status, 403);
  assert.equal((await server.call("/account/security", { cookie })).body.passwordLoginEnabled, false);
  assert.equal((await server.call("/account/security/code", { cookie, json: { purpose: "password" } })).status, 403);
  assert.equal((await server.call("/account/security/code", { cookie, json: { purpose: "delete" } })).status, 200);
});

test("Google sign-in validates browser state and PKCE, creates a session, and accepts an invitation", async t => {
  const server = await start(t);
  assert.deepEqual((await server.call("/auth/options")).body, { google: true, email: true });
  assert.equal((await server.call("/auth/google/start", { json: {}, requestOrigin: "https://other.test" })).status, 403);

  const owner = await server.signInByCode("owner@example.test");
  const invitationWorkspace = owner.body.workspace.id;
  server.app.store.db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(invitationWorkspace);
  const invited = await server.call("/workspace/invitations", {
    cookie: sessionCookie(owner), json: { email: "person@gmail.com" },
  });
  assert.equal(invited.status, 201);

  const flow = await server.startLogin("first", "/app/login?next=feedback-board");
  const wrongBrowser = await server.call(flow.path, { cookie: "forms4web_google_signin=" + "x".repeat(43) });
  assert.match(wrongBrowser.location, /google=retry$/);
  assert.equal(server.exchangeCount(), 0);

  const result = await flow.complete();
  assert.equal(result.status, 303);
  assert.equal(result.location, "/app/login?next=feedback-board");
  const cookie = sessionCookie(result);
  assert.ok(cookie);
  const { body } = await server.call("/me", { cookie });
  assert.equal(body.user.name, "Google Test User");
  assert.equal(body.user.email, "person@gmail.com");
  assert.ok(!body.workspaces.some(workspace => workspace.id === invitationWorkspace));
  const invitationToken = new URL(invited.body.invitation.url).pathname.split("/").at(-1);
  const joined = await server.call("/workspace/join", { cookie, json: { id: invitationToken } });
  assert.equal(joined.status, 200);
  assert.ok(joined.body.workspaces.some(workspace => workspace.id === invitationWorkspace && workspace.role === "member"));

  const replay = await flow.complete();
  assert.match(replay.location, /google=retry$/);
  assert.equal(server.exchangeCount(), 1);

  const returnFlow = await server.startLogin("return", "//outside.test/phishing");
  const returnResult = await returnFlow.complete();
  assert.equal(returnResult.location, "/app");
  const returning = await server.call("/me", { cookie: sessionCookie(returnResult) });
  assert.equal(returning.body.user.id, body.user.id);
});

test("Google sign-in rejects token mismatches, non-authoritative email, conflicting identities, and accounts pending deletion", async t => {
  const server = await start(t);
  for (const [code, claims, status] of [
    ["wrong-nonce", { nonce: "another-flow" }, "retry"],
    ["wrong-audience", { aud: "different-client" }, "retry"],
    ["wrong-authorized-party", { azp: "different-client" }, "retry"],
    ["invalid-issuer", { iss: "https://different.test" }, "retry"],
    ["unverified", { email_verified: false }, "email-code"],
    ["third-party-email", { email: "mailbox@example.test" }, "email-code"],
    ["expired", { exp: 1 }, "retry"],
  ]) {
    const flow = await server.startLogin(code, "/app/forms?new=true", claims);
    const response = await flow.complete();
    assert.equal(response.location, "/app/forms?new=true&google=" + status);
    assert.equal(sessionCookie(response), undefined);
  }
  assert.equal(server.app.store.db.prepare("SELECT count(*) AS count FROM users").get().count, 0);

  const expiredFlow = await server.startLogin("state-expired");
  server.app.store.db.prepare("UPDATE google_sign_in_flows SET expires_at = 1").run();
  const expired = await expiredFlow.complete();
  assert.match(expired.location, /google=retry$/);

  const flow = await server.startLogin("hosted-workspace", "/app/forms", { email: "hosted@example.test", hd: "example.test" });
  const result = await flow.complete();
  const { body } = await server.call("/me", { cookie: sessionCookie(result) });
  assert.equal(body.user.email, "hosted@example.test");

  const conflictFlows = [
    ["new-subject", { sub: "different-subject", email: "hosted@example.test", hd: "example.test" }],
    ["new-address", { email: "new-address@gmail.com" }],
  ];
  for (const [code, claims] of conflictFlows) {
    const conflict = await server.startLogin(code, "/app", claims);
    const response = await conflict.complete();
    assert.equal(response.location, "/app?google=email-code");
    assert.equal(sessionCookie(response), undefined);
  }

  server.app.store.db.prepare("INSERT INTO account_deletions (user_id, purge_after) VALUES (?, ?)")
    .run(body.user.id, Date.now() + 100_000);
  const pending = await server.startLogin("pending", "/app", { email: "hosted@example.test", hd: "example.test" });
  const rejected = await pending.complete();
  assert.equal(rejected.location, "/app?google=email-code");
  assert.equal(sessionCookie(rejected), undefined);
  assert.equal((await server.call("/me", { cookie: sessionCookie(result) })).status, 401);
});
