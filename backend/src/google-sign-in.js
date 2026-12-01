import { Router } from "express";
import { createRemoteJWKSet, customFetch, jwtVerify } from "jose";
import { z } from "zod";
import { cleanInline, consume, digest, emailSchema, parse, randomToken } from "./primitives.js";

const callbackPath = "/api/auth/google/callback";
const googleAuthorize = "https://accounts.google.com/o/oauth2/v2/auth";
const googleToken = "https://oauth2.googleapis.com/token";
const googleKeys = new URL("https://www.googleapis.com/oauth2/v3/certs");
const flowLife = 10 * 60_000;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const startSchema = z.object({ returnTo: z.string().max(1500).default("/app") });
const callbackSchema = z.object({
  state: z.string().regex(tokenPattern),
  code: z.string().min(1).max(4000).optional(),
  error: z.string().max(100).optional(),
});

function returnPath(value, origin) {
  if (!value.startsWith("/") || value.startsWith("//") || /[\\\x00-\x20\x7f]/.test(value)) return "/app";
  const url = new URL(value, origin);
  if (url.origin !== origin || (url.pathname !== "/app" && !url.pathname.startsWith("/app/"))) return "/app";
  url.searchParams.delete("google");
  return url.pathname + url.search;
}

function loginFailure(res, destination, status, origin) {
  const url = new URL(destination, origin);
  url.searchParams.set("google", status);
  return res.redirect(303, url.pathname + url.search);
}

function cookieValue(req, name) {
  return req.headers.cookie?.split(";").map(value => value.trim())
    .find(value => value.startsWith(name + "="))?.slice(name.length + 1);
}

export function createGoogleSignIn(config, { db, transaction }, { protectMutation, signIn, writeSession }, request = fetch) {
  const router = Router();

  router.get("/auth/options", (_req, res) => {
    res.json({ google: Boolean(config.googleSignIn), email: !config.GOOGLE_SIGN_IN_ONLY });
  });

  if (!config.googleSignIn) return router;

  const clientId = config.GOOGLE_SIGN_IN_CLIENT_ID;
  const callbackUrl = config.origin + callbackPath;
  const cookieName = config.production ? "__Host-forms4web_google_signin" : "forms4web_google_signin";
  const cookieOptions = { httpOnly: true, secure: config.production, sameSite: "lax", path: "/" };
  const keys = createRemoteJWKSet(googleKeys, { timeoutDuration: 5000, [customFetch]: request });

  router.post("/auth/google/start", protectMutation, async (req, res) => {
    await consume(db, "google-start:" + req.ip, 15, flowLife);
    const input = parse(startSchema, req.body);
    const state = randomToken();
    const browser = randomToken();
    const verifier = randomToken();
    const nonce = randomToken();
    const previous = cookieValue(req, cookieName);
    await transaction(async () => {
      if (previous && tokenPattern.test(previous)) {
        await db.prepare("DELETE FROM google_sign_in_flows WHERE browser_digest = ?").run(digest(previous));
      }
      await db.prepare(`
        INSERT INTO google_sign_in_flows (state_digest, browser_digest, verifier, nonce, return_path, expires_at)
        VALUES (?, ?, ?, ?, ?, ?)
      `).run(digest(state), digest(browser), verifier, nonce, returnPath(input.returnTo, config.origin), Date.now() + flowLife);
    });
    const url = new URL(googleAuthorize);
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: callbackUrl,
      response_type: "code",
      scope: "openid email profile",
      state,
      nonce,
      code_challenge: digest(verifier),
      code_challenge_method: "S256",
      prompt: "select_account",
    }).toString();
    res.cookie(cookieName, browser, { ...cookieOptions, maxAge: flowLife }).json({ url: url.href });
  });

  router.get("/auth/google/callback", async (req, res) => {
    res.set("Referrer-Policy", "no-referrer");
    await consume(db, "google-callback:" + req.ip, 30, flowLife);
    const input = callbackSchema.safeParse(req.query);
    const browser = cookieValue(req, cookieName);
    if (!input.success || !browser || !tokenPattern.test(browser)) {
      return loginFailure(res, "/app/login", "retry", config.origin);
    }
    const { state, code, error } = input.data;
    const flow = await db.prepare(`
      DELETE FROM google_sign_in_flows WHERE state_digest = ? AND browser_digest = ? AND expires_at > ?
      RETURNING verifier, nonce, return_path
    `).get(digest(state), digest(browser), Date.now());
    if (!flow) return loginFailure(res, "/app/login", "retry", config.origin);
    res.clearCookie(cookieName, cookieOptions);
    if (error || !code) return loginFailure(res, flow.return_path, error === "access_denied" ? "cancelled" : "retry", config.origin);

    let payload;
    try {
      const response = await request(googleToken, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body: new URLSearchParams({
          code, client_id: clientId, client_secret: config.GOOGLE_SIGN_IN_CLIENT_SECRET, redirect_uri: callbackUrl,
          grant_type: "authorization_code", code_verifier: flow.verifier,
        }),
        redirect: "error",
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) throw new Error("Google sign-in exchange failed");
      const { id_token: jwt } = await response.json();
      if (typeof jwt !== "string" || jwt.length > 16_000) throw new Error("Invalid Google sign-in token");
      ({ payload } = await jwtVerify(jwt, keys, {
        algorithms: ["RS256"],
        issuer: ["https://accounts.google.com", "accounts.google.com"],
        audience: clientId,
        requiredClaims: ["sub", "exp", "iat", "nonce", "email", "email_verified"],
        maxTokenAge: "10 minutes",
        clockTolerance: 60,
      }));
    } catch {
      return loginFailure(res, flow.return_path, "retry", config.origin);
    }

    if (typeof payload.sub !== "string" || !/^[\x21-\x7e]{1,255}$/.test(payload.sub)
      || payload.nonce !== flow.nonce
      || ((payload.azp !== undefined || (Array.isArray(payload.aud) && payload.aud.length > 1)) && payload.azp !== clientId)) {
      return loginFailure(res, flow.return_path, "retry", config.origin);
    }
    const verifiedEmail = emailSchema.safeParse(payload.email);
    const hostedByGoogle = verifiedEmail.success && (verifiedEmail.data.endsWith("@gmail.com")
      || (typeof payload.hd === "string" && payload.hd.length > 0));
    const verificationFailure = config.GOOGLE_SIGN_IN_ONLY ? "google-account" : "email-code";
    if (!hostedByGoogle || payload.email_verified !== true) {
      return loginFailure(res, flow.return_path, verificationFailure, config.origin);
    }

    const token = randomToken();
    const name = typeof payload.name === "string" ? cleanInline(payload.name).slice(0, 100).toWellFormed() : "";
    const signedIn = await transaction(() => signIn(req, { subject: payload.sub, email: verifiedEmail.data, name }, token));
    if (!signedIn) return loginFailure(res, flow.return_path, verificationFailure, config.origin);
    return writeSession(res, token).redirect(303, flow.return_path);
  });

  return router;
}
