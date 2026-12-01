import { readFileSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import express from "express";
import { createAnalytics } from "./analytics.js";
import { checkGlobalStorage } from "./attachment-quota.js";
import { createAuth } from "./auth.js";
import { createCognitoDirectory } from "./cognito-directory.js";
import { createBilling } from "./billing.js";
import { loadConfig } from "./config.js";
import { createDemo } from "./demo.js";
import { createDispatch } from "./dispatch.js";
import { createFeedbackBoard } from "./feedback-board.js";
import { createFileManager } from "./file-manager.js";
import { createFormIntegrations } from "./form-integrations.js";
import { createForms } from "./forms.js";
import { createGoogleSheets } from "./google-sheets.js";
import { createNotificationAddresses } from "./notifications.js";
import { createOperations } from "./operations.js";
import { htmlEscape, HttpError } from "./primitives.js";
import { createProcessingAgreement } from "./processing-agreement.js";
import { createReadApiKeys } from "./read-api-keys.js";
import { openRuntimeStore, runtimeSqliteStore } from "./runtime-store.js";
import { openStore } from "./store.js";
import { createSubmissionRetentionRouter } from "./submission-retention.js";
import { createTelegramBot } from "./telegram-bot.js";
import { createWorkerReadiness } from "./worker-readiness.js";

function isFile(path) {
  return statSync(path, { throwIfNoEntry: false })?.isFile() === true;
}

function buildFile(directory, file) {
  if (typeof file !== "string" || isAbsolute(file)) return null;
  const path = resolve(directory, file);
  const location = relative(directory, path);
  return location && !isAbsolute(location) && location !== ".." && !location.startsWith(".." + sep) ? path : null;
}

function loadFrontend(directory, required) {
  const index = resolve(directory, "index.html");
  const appShell = resolve(directory, "app.html");
  const manifest = resolve(directory, "routes.json");
  if (required && ![index, appShell, manifest].every(isFile)) {
    throw new Error("Build the Forms4Web frontend and set FRONTEND_DIST before starting in production.");
  }
  if (!isFile(index)) return null;

  const pages = new Map();
  if (isFile(manifest)) {
    for (const [route, file] of Object.entries(JSON.parse(readFileSync(manifest, "utf8")))) {
      const html = buildFile(directory, file);
      if (!route.startsWith("/") || !html?.endsWith(".html")) {
        throw new Error("The frontend routes manifest contains an invalid entry.");
      }
      if (required && !isFile(html)) throw new Error(`The frontend build is missing HTML for ${route}.`);
      pages.set(route, html);
    }
  }
  const redirectFile = resolve(directory, ".vite/provider-redirects.json");
  const providerRedirects = new Map();
  if (isFile(redirectFile)) {
    const targets = JSON.parse(readFileSync(redirectFile, "utf8"));
    if (!targets || typeof targets !== "object" || Array.isArray(targets)) {
      throw new Error("The frontend provider redirect manifest must contain route mappings.");
    }
    for (const [route, destination] of Object.entries(targets)) {
      const url = typeof destination === "string" ? URL.parse(destination) : null;
      if (!pages.has(route) || !/^\/(?:status|docs(?:\/[a-z0-9-]+)?)$/.test(route) ||
          url?.protocol !== "https:" || url.username || url.password) {
        throw new Error("The frontend provider redirect manifest contains an invalid entry.");
      }
      providerRedirects.set(route, url.href);
    }
  }
  if (required) {
    if (pages.get("/") !== index || !pages.has("/404")) throw new Error("The frontend routes manifest must include the home and missing pages.");
    const assets = resolve(directory, ".vite/manifest.json");
    if (!isFile(assets)) throw new Error("The frontend build is missing its asset manifest.");
    const chunks = JSON.parse(readFileSync(assets, "utf8"));
    if (!chunks["index.html"]?.isEntry) throw new Error("The frontend asset manifest must include the application entry point.");
    for (const chunk of Object.values(chunks)) {
      for (const dependency of [...(chunk.imports ?? []), ...(chunk.dynamicImports ?? [])]) {
        if (!Object.hasOwn(chunks, dependency)) throw new Error("The frontend asset manifest references a missing chunk.");
      }
      for (const file of [chunk.file, ...(chunk.css ?? []), ...(chunk.assets ?? [])]) {
        const path = buildFile(directory, file);
        if (!path || !isFile(path)) throw new Error("The frontend build is missing an asset from its manifest.");
      }
    }
  }
  return { directory, index, pages, providerRedirects, shell: isFile(appShell) ? appShell : index };
}

function matchesHost(host, origin, exactPort = true) {
  if (!host || /[/?#@\\]/.test(host)) return false;
  const url = URL.parse(origin.protocol + "//" + host);
  return url && (!exactPort || url.port === origin.port) &&
    url.hostname.replace(/\.$/, "") === origin.hostname.replace(/\.$/, "");
}

const versionedApiPath = /^\/(?:api\/)?v1(?:\/|$)/i;
const versionedErrorCodes = {
  400: "bad_request", 401: "unauthorized", 403: "forbidden", 404: "not_found", 409: "conflict",
  413: "payload_too_large", 415: "unsupported_media_type", 429: "rate_limit_exceeded", 503: "service_unavailable",
};

function attachDocumentation(app, config) {
  if (!config.DOCS_DIST) return;
  const directory = resolve(config.DOCS_DIST);
  const missing = resolve(directory, "404.html");
  if (![resolve(directory, "index.html"), missing].every(isFile)) {
    throw new Error("Build the Forms4Web documentation before setting DOCS_DIST.");
  }

  const origin = new URL(config.publicOrigin);
  origin.hostname = "docs." + origin.hostname;
  const serve = express.static(directory, { extensions: ["html"], redirect: false, dotfiles: "deny" });
  app.use((req, res, next) => {
    if (!matchesHost(req.get("host"), origin)) return next();
    if (req.method !== "GET" && req.method !== "HEAD") return res.set("Allow", "GET, HEAD").sendStatus(405);
    if (req.path !== "/" && req.path.endsWith("/")) {
      return res.redirect(308, origin.origin + req.path.replace(/\/+$/, "") + req.url.slice(req.path.length));
    }
    return serve(req, res, error => error ? next(error) : res.status(404).sendFile(missing));
  });
}

function separateHostRoutes(app, config) {
  const dashboard = new URL(config.origin);
  const marketing = new URL(config.publicOrigin);
  const api = new URL(config.publicApiOrigin);
  const splitMarketing = dashboard.host !== marketing.host;
  const splitApi = api.host !== dashboard.host && api.host !== marketing.host;
  if (!splitMarketing && !splitApi && !config.production) return;

  app.use((req, res, next) => {
    // The reverse proxy preserves Host. Internal loopback readiness keeps its own address.
    const host = req.get("host");
    const path = req.path.toLowerCase();
    const read = req.method === "GET" || req.method === "HEAD";
    const dashboardRequest = matchesHost(host, dashboard);
    const marketingRequest = matchesHost(host, marketing);
    const demoEndpoint = /^\/api\/demo\/?$/.test(path);
    if (demoEndpoint && !marketingRequest) throw new HttpError(404, "API route not found.");
    const publicEndpoint = versionedApiPath.test(path) || /^\/api\/submit(?:\/[^/]+)?\/?$/.test(path) ||
      (read && /^\/api\/health\/?$/.test(path));
    if (splitApi && (matchesHost(host, api) ||
      (!dashboardRequest && !marketingRequest && matchesHost(host, api, false)))) {
      const providerCallback = req.method === "POST" &&
        ["/api/billing/webhook", "/api/telegram/webhook"].includes(req.path);
      if (publicEndpoint || providerCallback || (read && path === "/client/upload.js")) return next();
      throw new HttpError(404, "API route not found.");
    }
    if (splitMarketing && !dashboardRequest && matchesHost(host, marketing, false) && /^\/api(?:\/|$)/.test(path)) {
      if (publicEndpoint || (demoEndpoint && (read || req.method === "POST")) ||
        (read && /^\/api\/(?:status|feedback\/ideas)\/?$/.test(path)) ||
        (req.method === "POST" && /^\/api\/support\/?$/.test(path))) return next();
      throw new HttpError(404, "API route not found.");
    }
    return next();
  });
}

function attachFrontend(app, frontend, config) {
  if (!frontend) return;
  const { directory, index, pages, providerRedirects, shell } = frontend;
  const dashboard = new URL(config.origin);
  const marketing = new URL(config.publicOrigin);
  const split = dashboard.host !== marketing.host;
  app.use(express.static(directory, { index: false, redirect: false, dotfiles: "deny" }));
  app.get(/.*/, (req, res, next) => {
    const path = req.path;
    const search = req.url.slice(path.length);
    const canonical = path.replace(/\/+$/, "");
    const host = req.get("host");
    const onDashboard = split && matchesHost(host, dashboard);
    const onMarketing = split && matchesHost(host, marketing);
    const alias = canonical === "/login" ? "/app/login" : canonical === "/upgrade" ? "/app/billing" : null;
    if (alias || (onDashboard && path === "/")) {
      return res.set("Cache-Control", "no-store").redirect(302, (onMarketing ? config.origin : "") + (alias ?? "/app") + search);
    }
    if (path === "/app" || path.startsWith("/app/")) {
      if (onMarketing) return res.set("Cache-Control", "no-store").redirect(302, config.origin + path + search);
      return res.set("Cache-Control", "no-store").sendFile(shell);
    }
    const provider = providerRedirects.get(canonical);
    if (provider) return res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }).redirect(302, provider);
    if (onDashboard && canonical !== "/feedback/board" && pages.has(canonical)) {
      return res.redirect(302, config.publicOrigin + canonical + search);
    }
    const page = pages.get(path);
    if (page) return res.status(path === "/404" ? 404 : 200).set("Cache-Control", "no-cache").sendFile(page);
    if (canonical !== path && pages.has(canonical)) return res.redirect(308, canonical + search);
    if (!pages.size || path === "/") return res.set("Cache-Control", "no-cache").sendFile(index);
    const missing = pages.get("/404");
    if (missing) return res.status(404).set("Cache-Control", "no-cache").sendFile(missing);
    return next();
  });
}

export function createRuntime(config, store, { stripeClient, googleSheetsFetch, googleSignInFetch, webhookSend, reportProgress, cognitoClient, notionFetch, airtableFetch } = {}) {
  const telegram = createTelegramBot(config, store);
  const formIntegrations = createFormIntegrations(store, telegram, { encryptedStorage: Boolean(config.DATA_ENCRYPTION_KEY), notionFetch, airtableFetch });
  const googleSheets = createGoogleSheets(config, store, googleSheetsFetch, formIntegrations);
  const cognito = createCognitoDirectory(config, store, cognitoClient);
  const dispatch = createDispatch(config, store, googleSheets, formIntegrations, webhookSend, reportProgress, cognito);
  const findAgreement = createProcessingAgreement(config);
  const auth = createAuth(config, store, dispatch, googleSignInFetch, findAgreement);
  const notificationAddresses = createNotificationAddresses(config, store, dispatch, auth);
  const readKeys = createReadApiKeys(store, auth);
  const analytics = createAnalytics(config, store, reportProgress);
  const forms = createForms(config, store, dispatch, auth, readKeys, googleSheets, formIntegrations, analytics);
  const billing = createBilling(config, store, auth, stripeClient, findAgreement);
  const operations = createOperations(config, store, dispatch, auth.protectPublicMutation, reportProgress);
  const feedbackBoard = createFeedbackBoard(store, auth);
  return {
    auth, analytics, billing, dispatch, feedbackBoard, forms, formIntegrations, googleSheets, notificationAddresses, operations, readKeys, telegram,
    start() {
      dispatch.launch();
      operations.launch();
      analytics.launch();
    },
    async stop() {
      try {
        await Promise.all([dispatch.stop(), operations.stop(), analytics.stop()]);
      } finally {
        await store.db.close();
      }
    },
  };
}

export function createApp(config = loadConfig(), options = {}) {
  const app = express();
  const frontend = loadFrontend(config.frontend, config.production);
  if (config.DATABASE_URL && !options.store) throw new Error("Open the runtime database before creating the API.");
  const sqlite = options.store ? null : openStore(config.DATA_PATH, config.DATA_ENCRYPTION_KEY);
  const store = options.store ?? runtimeSqliteStore(sqlite);
  const runtime = createRuntime(config, store, options);
  const { auth, billing, dispatch, feedbackBoard, forms, formIntegrations, googleSheets, notificationAddresses, operations, readKeys, telegram } = runtime;

  app.disable("x-powered-by");
  app.set("trust proxy", config.TRUST_PROXY || false);
  app.use((_req, res, next) => {
    res.set({
      "X-Content-Type-Options": "nosniff",
      "X-Frame-Options": "DENY",
      "Referrer-Policy": "strict-origin-when-cross-origin",
      "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
    });
    if (config.production) res.set("Strict-Transport-Security", "max-age=31536000");
    next();
  });
  attachDocumentation(app, config);
  app.use(["/api", "/v1"], (_req, res, next) => {
    res.set("Cache-Control", "no-store");
    next();
  });
  separateHostRoutes(app, config);
  app.get("/api/health", async (_req, res) => {
    try {
      await store.db.prepare("SELECT 1").get();
      checkGlobalStorage(config, 0);
    } catch {
      return res.status(503).json({ ok: false });
    }
    return res.json({ ok: true });
  });
  app.post("/api/billing/webhook", express.raw({ type: "application/json", limit: "512kb" }), billing.webhook);
  app.post("/api/telegram/webhook", ...telegram.webhook);
  app.use(createDemo(config, store));
  app.use("/api", forms.machineRouter);
  app.use(forms.machineRouter);
  app.use("/api", express.json({ limit: "128kb" }), express.urlencoded({ extended: false, limit: "128kb", parameterLimit: 150 }));
  app.use("/api", forms.publicRouter, auth.router, forms.privateRouter,
    readKeys.router, billing.router, operations.router, feedbackBoard, notificationAddresses, googleSheets.createRouter(auth, dispatch),
    formIntegrations.createRouter(auth, dispatch), createFileManager(config, store, auth), createSubmissionRetentionRouter(store, auth));
  app.use(["/api", "/v1"], (_req, _res, next) => next(new HttpError(404, "API route not found.")));

  attachFrontend(app, frontend, config);
  app.use((_req, _res, next) => next(new HttpError(404, "Page not found.")));

  app.use((error, req, res, next) => {
    if (res.headersSent) return next(error);
    if (req.path.startsWith("/api/submit")) res.set("Access-Control-Allow-Origin", "*");
    let status = 500;
    let message = "Something went wrong. Try again shortly.";
    if (error instanceof HttpError) {
      status = error.status;
      message = error.message;
      if (Number.isInteger(error.retryAfter)) res.set("Retry-After", String(error.retryAfter));
    } else if (error.status === 413) {
      status = 413;
      message = "The request is too large.";
    } else if (error.status === 400) {
      status = 400;
      message = "The request body is invalid.";
    }
    if (status === 500) console.error("Forms4Web encountered an unexpected server error.");
    if (req.path.startsWith("/api/submit")) return res.status(status).json({ success: false, error: message });
    if (/^\/v1(?:\/|$)/i.test(req.path)) {
      const code = error instanceof HttpError && error.code === "submission_rejected"
        ? "submission_rejected" : versionedErrorCodes[status] ?? "server_error";
      return res.status(code === "submission_rejected" ? 400 : status).json({ error: { code, message } });
    }
    if (req.method === "POST" && req.query.response === "frame" && req.get("Origin") === config.origin &&
        req.is("application/x-www-form-urlencoded") && /^\/api\/forms\/[^/]+\/submissions\.csv$/.test(req.path)) {
      return res.status(status).set({
        "X-Frame-Options": "SAMEORIGIN",
        "Content-Security-Policy": "default-src 'none'; frame-ancestors 'self'; base-uri 'none'; form-action 'none'",
      }).type("html").send(`<!doctype html><html lang="en"><meta charset="utf-8"><title>CSV export failed</title><p data-export-error="${status}">${htmlEscape(message)}</p></html>`);
    }
    return res.status(status).json({ error: message });
  });

  return {
    app,
    store: sqlite ?? store,
    runtimeStore: store,
    operations,
    analytics: runtime.analytics,
    startApprovedStarterCheckout: billing.startApprovedStarterCheckout,
    start: runtime.start,
    stop: runtime.stop,
  };
}

async function startFromEnvironment() {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    const fields = error.issues?.map(issue => issue.path.join(".")).filter(Boolean);
    const message = fields?.length ? "Check " + [...new Set(fields)].join(", ") + "." : error.message;
    console.error("Forms4Web configuration error. " + message);
    process.exitCode = 1;
    return;
  }
  const readiness = createWorkerReadiness(config);
  await readiness.reset();
  const store = await openRuntimeStore(config);
  const serveHttp = ["all", "api"].includes(config.RUNTIME_ROLE);
  let application;
  try {
    application = serveHttp ? createApp(config, { store }) : createRuntime(config, store, { reportProgress: readiness.report });
  } catch (error) {
    await store.db.close();
    throw error;
  }
  const server = serveHttp ? application.app.listen(config.PORT, config.HOST) : null;
  if (server) {
    server.requestTimeout = 20_000;
    server.headersTimeout = 16_000;
    server.once("listening", () => {
      const { address, port } = server.address();
      console.log("Forms4Web backend is listening at http://" + address + ":" + port);
    });
    server.once("error", () => {
      console.error("Forms4Web could not open its HTTP listener.");
      process.exitCode = 1;
      shutdown();
    });
  } else {
    console.log("Forms4Web started its " + config.RUNTIME_ROLE + " worker.");
  }
  application.start();

  let closing = false;
  function shutdown() {
    if (closing) return;
    closing = true;
    const stop = () => application.stop().catch(() => { process.exitCode = 1; });
    if (server) {
      const deadline = setTimeout(() => server.closeAllConnections(), 25_000);
      deadline.unref();
      server.close(() => {
        clearTimeout(deadline);
        void stop();
      });
      server.closeIdleConnections();
    } else {
      void stop();
    }
  }
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await startFromEnvironment();
  } catch (error) {
    const detail = error.code ? " (" + error.code + ")" : "";
    console.error("Forms4Web startup failed" + detail + ".");
    process.exitCode = 1;
  }
}
