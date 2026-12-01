import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { formSubmissionUrl, installationExamples } from "../../frontend/src/product/form-installation.js";
import { loadConfig } from "../src/config.js";
import { createApp } from "../src/server.js";

const appOrigin = "http://127.0.0.1:4173";
const siteOrigin = "https://site.example.test";
const hcaptchaUrl = "https://api.hcaptcha.com/siteverify";
const recaptchaUrl = "https://www.google.com/recaptcha/api/siteverify";
const turnstileUrl = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

async function startCaptchaApp(t, env = {}) {
  const config = loadConfig({ NODE_ENV: "test", DATA_PATH: ":memory:", ...env });
  const application = createApp(config);
  const server = application.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closing = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closing;
    await application.stop();
  });
  const base = "http://127.0.0.1:" + server.address().port + "/api";
  let cookie;
  async function call(path, json, method = json ? "POST" : "GET", origin = appOrigin) {
    const headers = new Headers({ Origin: origin });
    if (json) headers.set("Content-Type", "application/json");
    if (cookie) headers.set("Cookie", cookie);
    const response = await fetch(base + path, { method, headers, body: json && JSON.stringify(json) });
    return { response, status: response.status, data: await response.json() };
  }

  const email = "captcha-owner@example.test";
  const challenge = await call("/auth/request", { email });
  const verified = await call("/auth/verify", { email, code: challenge.data.devCode });
  assert.equal(verified.status, 200);
  cookie = verified.response.headers.get("Set-Cookie").split(";")[0];
  return { application, base, call, config, verified };
}

test("CAPTCHA providers apply their plan gates and verify submissions before storage", async t => {
  const { application, base, call, verified } = await startCaptchaApp(t);
  const network = globalThis.fetch;
  const calls = [];
  let providerResponse = { success: true, hostname: "site.example.test" };
  t.mock.method(globalThis, "fetch", (url, options) => {
    if (url.startsWith(base + "/")) return network(url, options);
    assert.ok([hcaptchaUrl, recaptchaUrl, turnstileUrl].includes(url), "Unexpected destination");
    assert.equal(options.method, "POST");
    assert.equal(options.redirect, "error");
    assert.ok(options.body instanceof URLSearchParams);
    calls.push({ url, fields: Object.fromEntries(options.body) });
    return Promise.resolve(Response.json(providerResponse));
  });
  assert.deepEqual(verified.data.capabilities.captchaProviders, ["hcaptcha"]);
  assert.equal(verified.data.capabilities.managedHcaptcha, false);

  const hcaptcha = { captchaProvider: "hcaptcha", captchaSecret: "test-secret", captchaSiteKey: "test-site-key" };
  const recaptcha = { captchaProvider: "recaptcha-v3", captchaSecret: "v3-secret", captchaSiteKey: "v3-site-key" };
  assert.equal((await call("/forms", { name: "hCaptcha", ...hcaptcha, captchaSiteKey: "" })).status, 400);
  assert.equal((await call("/forms", { name: "reCAPTCHA v3", ...recaptcha })).status, 403);
  const created = await call("/forms", { name: "hCaptcha", ...hcaptcha, domains: ["site.example.test"] });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const form = created.data.form;
  assert.equal(form.hasCaptchaSecret, true);
  assert.equal(form.captchaSiteKey, hcaptcha.captchaSiteKey);
  assert.equal(form.captchaSecret, undefined);
  const submit = (fields = {}) => call("/submit/" + form.accessKey, { message: "Hello", ...fields }, "POST", siteOrigin);
  assert.equal((await submit()).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await submit({ "h-captcha-response": "hcaptcha-token" })).status, 200);
  assert.deepEqual(calls.pop(), {
    url: hcaptchaUrl, fields: { secret: hcaptcha.captchaSecret, response: "hcaptcha-token", sitekey: hcaptcha.captchaSiteKey },
  });
  const path = "/forms/" + form.id;
  const inbox = await call(path + "/submissions");
  assert.deepEqual(inbox.data.submissions[0].fields, { message: "Hello" });

  const setPlan = application.store.db.prepare("UPDATE workspaces SET plan = ? WHERE id = ?");
  setPlan.run("starter", verified.data.workspace.id);
  const paid = await call("/me");
  assert.deepEqual(paid.data.capabilities.captchaProviders, ["hcaptcha", "turnstile", "recaptcha", "recaptcha-v3"]);
  assert.equal((await call(path, { captchaProvider: recaptcha.captchaProvider, captchaSiteKey: recaptcha.captchaSiteKey }, "PATCH")).status, 400);
  assert.equal((await call(path, recaptcha, "PATCH")).status, 200);
  const scored = { success: true, hostname: "site.example.test", action: "forms4web_submit", score: 0.5 };
  const v3Submit = async response => {
    providerResponse = response;
    return (await submit({ "g-recaptcha-response": "score-token" })).status;
  };
  assert.equal(await v3Submit({ ...scored, score: 0.49 }), 400);
  assert.equal(await v3Submit({ ...scored, action: "unrelated_action" }), 400);
  assert.equal(await v3Submit({ ...scored, hostname: "elsewhere.example.test" }), 400);
  assert.equal(await v3Submit({ ...scored, "error-codes": ["Over free quota."] }), 400);
  assert.equal(await v3Submit(scored), 200);
  assert.deepEqual(calls.pop(), { url: recaptchaUrl, fields: { secret: recaptcha.captchaSecret, response: "score-token" } });

  providerResponse = { success: true, hostname: "site.example.test" };
  for (const [provider, field, url] of [
    ["recaptcha", "g-recaptcha-response", recaptchaUrl],
    ["turnstile", "cf-turnstile-response", turnstileUrl],
  ]) {
    assert.equal((await call(path, { captchaProvider: provider, captchaSecret: "prior-secret" }, "PATCH")).status, 200);
    assert.equal((await submit({ [field]: "challenge-token" })).status, 200);
    assert.equal(calls.pop().url, url);
  }

  setPlan.run("free", verified.data.workspace.id);
  assert.equal((await submit()).status, 400);
  assert.equal((await call(path, { name: "Preserved protection" }, "PATCH")).status, 200);
  assert.equal((await call(path, { captchaSecret: "new-secret" }, "PATCH")).status, 403);
  assert.equal((await call(path, hcaptcha, "PATCH")).status, 200);
});

test("legacy reCAPTCHA v3 embeds require opt-in and the verified contact action", async t => {
  const { application, base, call, verified } = await startCaptchaApp(t);
  const network = globalThis.fetch;
  const requests = [];
  const score = { success: true, hostname: "site.example.test", action: "contact", score: 0.5 };
  let providerResponse = score;
  t.mock.method(globalThis, "fetch", (url, options) => {
    if (url.startsWith(base + "/")) return network(url, options);
    assert.equal(url, recaptchaUrl);
    requests.push(Object.fromEntries(options.body));
    return Promise.resolve(Response.json(providerResponse));
  });
  const setPlan = application.store.db.prepare("UPDATE workspaces SET plan = ? WHERE id = ?");
  const workspace = verified.data.workspace.id;
  setPlan.run("pro", workspace);
  const created = await call("/forms", {
    name: "Migrated contact form", domains: ["site.example.test"],
    captchaProvider: "recaptcha-v3", captchaSiteKey: "legacy-site-key", captchaSecret: "legacy-secret",
  });
  assert.equal(created.status, 201);
  const form = created.data.form;
  const path = "/forms/" + form.id;
  const patch = input => call(path, input, "PATCH");
  const submit = fields => call("/submit", { access_key: form.accessKey, message: "Legacy form", ...fields }, "POST", siteOrigin);
  const legacy = { recaptcha_response: "legacy-contact-token" };
  const native = { "g-recaptcha-response": "forms4web-token" };
  assert.equal(form.allowLegacyRecaptchaV3, false);
  assert.equal((await submit(legacy)).status, 400);
  assert.equal(requests.length, 0);

  const enabled = await patch({ allowLegacyRecaptchaV3: true });
  assert.equal(enabled.status, 200);
  assert.equal(enabled.data.form.allowLegacyRecaptchaV3, true);
  assert.equal((await call(path)).data.form.allowLegacyRecaptchaV3, true);
  const accepted = await submit(legacy);
  assert.equal(accepted.status, 200);
  assert.deepEqual(requests.pop(), { secret: "legacy-secret", response: legacy.recaptcha_response });
  const detail = await call(path + "/submissions/" + accepted.data.submissionId);
  assert.deepEqual(detail.data.submission.fields, { message: "Legacy form" });

  for (const invalid of [
    { action: "forms4web_submit" },
    { score: 0.49 },
    { hostname: "elsewhere.example.test" },
    { "error-codes": ["timeout-or-duplicate"] },
  ]) {
    providerResponse = { ...score, ...invalid };
    assert.equal((await submit(legacy)).status, 400);
  }
  providerResponse = score;
  assert.equal((await submit({ ...legacy, ...native })).status, 400);
  assert.equal(requests.pop().response, native["g-recaptcha-response"]);
  providerResponse = { ...score, action: "forms4web_submit" };
  assert.equal((await submit({ ...legacy, ...native })).status, 200);
  assert.equal(requests.pop().response, native["g-recaptcha-response"]);

  setPlan.run("free", workspace);
  assert.equal((await patch({ name: "Renamed contact form" })).data.form.allowLegacyRecaptchaV3, true);
  assert.equal((await patch({ allowLegacyRecaptchaV3: false })).data.form.allowLegacyRecaptchaV3, false);
  assert.equal((await patch({ allowLegacyRecaptchaV3: true })).status, 403);
  const checksBeforeDisabledSubmit = requests.length;
  assert.equal((await submit(legacy)).status, 400);
  assert.equal(requests.length, checksBeforeDisabledSubmit);

  setPlan.run("pro", workspace);
  assert.equal((await patch({ allowLegacyRecaptchaV3: true })).status, 200);
  const changedProvider = await patch({ captchaProvider: "turnstile", captchaSecret: "turnstile-secret" });
  assert.equal(changedProvider.status, 200);
  assert.equal(changedProvider.data.form.allowLegacyRecaptchaV3, false);
  assert.equal((await patch({ allowLegacyRecaptchaV3: true })).status, 400);
  assert.equal((await submit(legacy)).status, 400);
  assert.equal(requests.length, checksBeforeDisabledSubmit);
});

test("managed hCaptcha uses deployment keys without changing existing BYO forms", async t => {
  const publicKey = "example-managed-site-key";
  const privateKey = "example-managed-private-key";
  assert.throws(() => loadConfig({ HCAPTCHA_SITE_KEY: publicKey }), /Set both HCAPTCHA_SITE_KEY and HCAPTCHA_SECRET/);
  const { application, base, call, config, verified } = await startCaptchaApp(t, {
    HCAPTCHA_SITE_KEY: publicKey, HCAPTCHA_SECRET: privateKey,
  });
  assert.equal(verified.data.workspace.plan, "free");
  assert.equal(verified.data.capabilities.managedHcaptcha, true);
  assert.doesNotMatch(JSON.stringify(verified.data), new RegExp(privateKey));

  const network = globalThis.fetch;
  const calls = [];
  let responseHostname = "site.example.test";
  t.mock.method(globalThis, "fetch", (url, options) => {
    if (url.startsWith(base + "/")) return network(url, options);
    assert.equal(url, hcaptchaUrl);
    calls.push(Object.fromEntries(options.body));
    return Promise.resolve(Response.json({ success: true, hostname: responseHostname }));
  });

  const manual = { captchaProvider: "hcaptcha", captchaSiteKey: "own-site-key", captchaSecret: "own-secret" };
  const { data: { form: ownForm } } = await call("/forms", { name: "Own keys", ...manual });
  const managed = await call("/forms", { name: "Managed keys", captchaProvider: "hcaptcha", captchaManaged: true });
  assert.equal(managed.status, 201, JSON.stringify(managed.data));
  const { form } = managed.data;
  assert.equal(form.captchaManaged, true);
  assert.equal(form.captchaSiteKey, publicKey);
  assert.equal(form.captchaSecret, undefined);
  const stored = application.store.db.prepare("SELECT settings FROM forms WHERE id = ?").get(form.id).settings;
  assert.doesNotMatch(stored, new RegExp(`${publicKey}|${privateKey}`));
  const examples = installationExamples(form, false, appOrigin);
  for (const snippet of Object.values(examples)) {
    assert.match(snippet, new RegExp(publicKey));
    assert.doesNotMatch(snippet, new RegExp(privateKey));
  }

  const submit = (active, token) => call(`/submit/${active.accessKey}`, {
    message: "Hello", ...(token && { "h-captcha-response": token }),
  }, "POST", siteOrigin);
  assert.equal((await submit(form)).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await submit(form, "managed-token")).status, 200);
  assert.deepEqual(calls.pop(), { secret: privateKey, response: "managed-token", sitekey: publicKey });
  assert.equal((await submit(ownForm, "own-token")).status, 200);
  assert.deepEqual(calls.pop(), { secret: manual.captchaSecret, response: "own-token", sitekey: manual.captchaSiteKey });
  responseHostname = "different.example.test";
  assert.equal((await submit(form, "wrong-host-token")).status, 400);
  calls.pop();
  responseHostname = "site.example.test";

  config.managedHcaptcha = null;
  const path = `/forms/${form.id}`;
  assert.equal((await call(path)).data.form.captchaSiteKey, "");
  assert.equal((await submit(form, "unavailable-token")).status, 503);
  assert.equal(calls.length, 0);
  assert.equal((await call("/forms", { name: "Unavailable setup", captchaProvider: "hcaptcha", captchaManaged: true })).status, 503);
  assert.equal((await call(path, { name: "Still protected" }, "PATCH")).status, 200);
  assert.equal((await call(path, { captchaProvider: "hcaptcha", captchaManaged: false }, "PATCH")).status, 400);
  assert.equal((await call(path, { ...manual, captchaManaged: false }, "PATCH")).status, 200);
  assert.equal((await submit(form, "replacement-token")).status, 200);
  assert.deepEqual(calls.pop(), { secret: manual.captchaSecret, response: "replacement-token", sitekey: manual.captchaSiteKey });
});

test("a scoped managed hCaptcha site key is limited to the configured form and request hostnames", async t => {
  for (const value of ["https://forms.example.test", "*.forms.example.test", "127.0.0.1", "localhost"]) {
    assert.throws(() => loadConfig({ HCAPTCHA_ALLOWED_DOMAIN: value }), /bare domain for HCAPTCHA_ALLOWED_DOMAIN/);
  }
  const { base, call, config, verified } = await startCaptchaApp(t, {
    HCAPTCHA_SITE_KEY: "scoped-test-site-key",
    HCAPTCHA_SECRET: "scoped-test-secret",
    HCAPTCHA_ALLOWED_DOMAIN: " Forms.Example.Test ",
  });
  assert.equal(config.managedHcaptcha.allowedDomain, "forms.example.test");
  assert.equal(verified.data.workspace.plan, "free");
  assert.deepEqual(verified.data.capabilities.captchaProviders, ["hcaptcha"]);

  const scoped = { captchaProvider: "hcaptcha", captchaManaged: true };
  const outside = "https://different.example.test";
  const inside = "https://client.forms.example.test";
  for (const hosting of [
    {},
    { websiteUrl: outside },
    { websiteUrl: "https://notforms.example.test" },
    { websiteUrl: inside, domains: ["client.forms.example.test", "different.example.test"] },
  ]) {
    const ineligible = await call("/forms", { name: "Ineligible", ...scoped, ...hosting });
    assert.equal(ineligible.status, 400);
    assert.match(ineligible.data.error, /requires a website under forms\.example\.test/);
  }

  const ordinary = await call("/forms", { name: "Existing custom site", websiteUrl: outside });
  assert.equal(ordinary.data.form.managedHcaptchaAvailable, false);
  const migrated = await call(`/forms/${ordinary.data.form.id}`, { websiteUrl: "forms.example.test" }, "PATCH");
  assert.equal(migrated.data.form.managedHcaptchaAvailable, true);
  const rootForm = await call(`/forms/${ordinary.data.form.id}`, scoped, "PATCH");
  assert.equal(rootForm.data.form.captchaSiteKey, "scoped-test-site-key");

  const created = await call("/forms", { name: "Subdomain", websiteUrl: inside, ...scoped });
  assert.equal(created.status, 201);
  const { form } = created.data;
  assert.equal(form.managedHcaptchaAvailable, true);
  assert.equal(form.captchaSiteKey, "scoped-test-site-key");
  assert.equal(form.captchaSecret, undefined);
  const moved = await call(`/forms/${form.id}`, { websiteUrl: outside }, "PATCH");
  assert.equal(moved.status, 400);
  assert.equal((await call(`/forms/${form.id}`)).data.form.websiteUrl, inside + "/");

  const allowedOnly = await call("/forms", { name: "Explicit allowed host", domains: ["client.forms.example.test"], ...scoped });
  assert.equal(allowedOnly.status, 201);
  assert.equal(allowedOnly.data.form.managedHcaptchaAvailable, true);

  const network = globalThis.fetch;
  const calls = [];
  t.mock.method(globalThis, "fetch", (url, options) => {
    if (url.startsWith(base + "/")) return network(url, options);
    assert.equal(url, hcaptchaUrl);
    const verification = Object.fromEntries(options.body);
    calls.push(verification);
    const hostname = verification.sitekey === "own-site-key" ? "different.example.test" : "client.forms.example.test";
    return Promise.resolve(Response.json({ success: true, hostname }));
  });
  async function submit(form, origin) {
    return call(`/submit/${form.accessKey}`, { message: "Scoped CAPTCHA fixture", "h-captcha-response": "synthetic-token" }, "POST", origin);
  }
  for (const source of [outside, "https://notforms.example.test", ""]) {
    assert.equal((await submit(form, source)).status, 403);
  }
  assert.equal(calls.length, 0);
  assert.equal((await submit(form, inside)).status, 200);
  assert.deepEqual(calls.pop(), { secret: "scoped-test-secret", response: "synthetic-token", sitekey: "scoped-test-site-key" });

  const useOwnKeys = { captchaProvider: "hcaptcha", captchaManaged: false, captchaSiteKey: "own-site-key", captchaSecret: "own-secret" };
  const recovered = await call(`/forms/${form.id}`, { websiteUrl: outside, ...useOwnKeys }, "PATCH");
  assert.equal(recovered.status, 200);
  assert.equal(recovered.data.form.managedHcaptchaAvailable, false);
  assert.equal((await submit(recovered.data.form, outside)).status, 200);
  assert.deepEqual(calls.pop(), { secret: "own-secret", response: "synthetic-token", sitekey: "own-site-key" });
});

test("form action URL examples omit the hidden key and keep each installation option", async t => {
  const { base, call } = await startCaptchaApp(t);
  const created = await call("/forms", { name: "Form builder" });
  assert.equal(created.status, 201);
  const { form } = created.data;
  const origin = new URL(base).origin;
  const plain = formSubmissionUrl(origin);
  const keyed = formSubmissionUrl(origin, form.accessKey);
  assert.equal(keyed, `${base}/submit/${form.accessKey}`);
  const attachmentLimits = { maxFiles: 3, maxFileBytes: 1_000_000 };
  const hiddenKeyLine = /^[ \t]*<input type="hidden" name="access_key"[^\n]*\n/m;
  for (const captchaProvider of ["none", "hcaptcha", "turnstile", "recaptcha", "recaptcha-v3"]) {
    const settings = { ...form, captchaProvider, captchaSiteKey: "test-site-key" };
    const defaults = installationExamples(settings, true, origin, attachmentLimits);
    const byAction = installationExamples(settings, true, origin, attachmentLimits, { keyInAction: true });
    assert.deepEqual(Object.keys(byAction), ["html", "astro", "javascript", "react", "upload"]);
    for (const [language, example] of Object.entries(byAction)) {
      assert.match(defaults[language], hiddenKeyLine, `${language} with ${captchaProvider}`);
      assert.equal(example, defaults[language].replace(hiddenKeyLine, "").replaceAll(plain, keyed), `${language} with ${captchaProvider}`);
    }
  }

  const example = installationExamples(form, false, origin, undefined, { keyInAction: true }).html;
  const nativeAction = /action="([^"]+)"/.exec(example)?.[1];
  assert.equal(nativeAction, keyed);
  const submission = await fetch(nativeAction, {
    method: "POST", headers: { Accept: "text/html", Origin: siteOrigin },
    body: new URLSearchParams({ message: "From the action URL" }), redirect: "manual",
  });
  assert.equal(submission.status, 303);
  assert.equal(submission.headers.get("location"), "/api/submit/success");
  const { data } = await call(`/forms/${form.id}/submissions`);
  assert.deepEqual(data.submissions.map(entry => entry.fields), [{ message: "From the action URL" }]);
});

test("allowed sites require exact hostnames and still accept existing configured entries", async t => {
  const { application, call } = await startCaptchaApp(t);
  for (const hostname of ["*.example.test", "parent..example.test", "_internal.example.test"]) {
    assert.equal((await call("/forms", { name: "Bad allowlist", domains: [hostname] })).status, 400);
  }
  const result = await call("/forms", { name: "Allowed sites", domains: ["https://SITE.example.test/contact", "localhost:3000", "[::1]:4173"] });
  assert.equal(result.status, 201);
  const { form } = result.data;
  assert.deepEqual(form.domains, ["site.example.test", "localhost", "[::1]"]);
  const submit = origin => call(`/submit/${form.accessKey}`, { message: "Hello" }, "POST", origin);
  assert.equal((await submit(siteOrigin)).status, 200);
  assert.equal((await submit("https://sub.site.example.test")).status, 403);
  assert.equal((await submit("http://[::1]:9000")).status, 200);

  const { db, pack, unpack } = application.store;
  const saved = unpack(db.prepare("SELECT settings FROM forms WHERE id = ?").get(form.id).settings);
  db.prepare("UPDATE forms SET settings = ? WHERE id = ?").run(pack({ ...saved, domains: ["*.example.test"] }), form.id);
  assert.equal((await call(`/forms/${form.id}`, { name: "Preserve legacy settings", domains: ["*.example.test"] }, "PATCH")).status, 200);
  assert.equal((await call(`/forms/${form.id}`, { domains: ["*.new.example.test"] }, "PATCH")).status, 400);
  assert.deepEqual((await call(`/forms/${form.id}`, { domains: [] }, "PATCH")).data.form.domains, []);
});
