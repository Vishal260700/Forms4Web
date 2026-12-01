import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { digest } from "../src/primitives.js";
import { createApp } from "../src/server.js";

const origin = "http://127.0.0.1:4173";
const driveFileScope = "https://www.googleapis.com/auth/drive.file";
const spreadsheetId = "test-sheet-0123456789";

async function start(t, fetchGoogle, settings = {}) {
  const app = createApp(loadConfig({
    NODE_ENV: "test", DATA_PATH: ":memory:", APP_ORIGIN: origin, ...settings,
  }), { googleSheetsFetch: fetchGoogle });
  const server = app.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  app.start();
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await app.stop();
  });

  const api = "http://127.0.0.1:" + server.address().port + "/api";
  async function call(path, { cookie, json, method, requestOrigin = origin, accept } = {}) {
    const response = await fetch(api + path, {
      method: method ?? (json ? "POST" : "GET"),
      redirect: "manual",
      headers: { Origin: requestOrigin, ...(cookie ? { Cookie: cookie } : {}), ...(json ? { "Content-Type": "application/json" } : {}), ...(accept ? { Accept: accept } : {}) },
      body: json ? JSON.stringify(json) : undefined,
    });
    const data = response.headers.get("Content-Type")?.includes("application/json") ? await response.json() : await response.text();
    return { response, status: response.status, data };
  }

  async function auth(email) {
    const request = await call("/auth/request", { json: { email } });
    const verify = await call("/auth/verify", { json: { email, code: request.data.devCode } });
    assert.equal(verify.status, 200);
    return { cookie: verify.response.headers.get("Set-Cookie").split(";")[0], workspace: verify.data.workspace.id };
  }

  return { db: app.store.db, pack: app.store.pack, unpack: app.store.unpack, call, auth };
}

function enabledSettings() {
  return {
    DATA_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
    GOOGLE_SHEETS_CLIENT_ID: "forms4web-test-client",
    GOOGLE_SHEETS_CLIENT_SECRET: "test-client-secret",
  };
}

async function waitFor(read) {
  for (let step = 0; step < 100; step++) {
    const result = read();
    if (result) return result;
    await delay(15);
  }
  assert.fail("Timed out waiting for the Google Sheets delivery worker");
}

test("Google Sheets is opt-in and requires encrypted storage", async t => {
  const settings = enabledSettings();
  assert.throws(() => loadConfig({ GOOGLE_SHEETS_CLIENT_ID: settings.GOOGLE_SHEETS_CLIENT_ID }), /set both/i);
  assert.throws(() => loadConfig({ ...settings, DATA_ENCRYPTION_KEY: "" }), /DATA_ENCRYPTION_KEY/);
  const { call, auth } = await start(t, () => assert.fail("Google should stay disabled"));
  const { cookie } = await auth("owner@example.test");
  const form = (await call("/forms", { cookie, json: { name: "Contact" } })).data.form;
  const endpoint = "/forms/" + form.id + "/google-sheets";
  const result = await call(endpoint, { cookie });
  assert.deepEqual(result.data, { configured: false, available: false, connection: null });
  assert.equal((await call(endpoint + "/authorize", { cookie, method: "POST" })).status, 503);
  assert.equal((await call(endpoint + "/tests", { cookie, method: "POST" })).status, 503);
});

test("Google Sheets tests write a labeled sample to the selected tab without changing live delivery", async t => {
  const sheetId = 37;
  const path = `/v4/spreadsheets/${spreadsheetId}`;
  const headers = ["Ticket", "Submission ID", "Received (UTC)", "name", "message"];
  const occupied = ["Existing ticket", "original-id", "original-time", "Customer", "Keep this row"];
  const cells = new Map([[0, headers], [1, occupied], [3, ["Filled after connection"]]]);
  const written = [];
  function google(url, request) {
    const target = new URL(url);
    assert.equal(target.hostname, "sheets.googleapis.com");
    assert.equal(request.headers.Authorization, "Bearer mock-access-token");
    if (target.pathname === path) {
      return Response.json({ sheets: [{ properties: { sheetId, gridProperties: { rowCount: 1000, columnCount: 26 } } }] });
    }
    const body = JSON.parse(request.body);
    if (target.pathname === path + "/values:batchGetByDataFilter") {
      const { sheetId: targetTab, startRowIndex } = body.dataFilters[0].gridRange;
      assert.equal(targetTab, sheetId);
      return Response.json({ valueRanges: [{ valueRange: { values: cells.has(startRowIndex) ? [cells.get(startRowIndex)] : [] } }] });
    }
    assert.equal(target.pathname, path + "/values:batchUpdateByDataFilter");
    assert.equal(body.valueInputOption, "RAW");
    for (const { dataFilter: { gridRange }, values } of body.data) {
      assert.equal(gridRange.sheetId, sheetId);
      assert.equal(cells.has(gridRange.startRowIndex), false);
      cells.set(gridRange.startRowIndex, values[0]);
      written.push(gridRange.startRowIndex);
    }
    return Response.json({ totalUpdatedRows: body.data.length });
  }

  const { call, db, pack, auth } = await start(t, google, enabledSettings());
  const { cookie, workspace } = await auth("sheets-test-owner@example.test");
  const outsider = await auth("sheets-test-other@example.test");
  const form = (await call("/forms", { cookie, json: { name: "Spreadsheet test" } })).data.form;
  const otherForm = (await call("/forms", { cookie, json: { name: "Other destination" } })).data.form;
  const endpoint = `/forms/${form.id}/google-sheets`;
  const tests = endpoint + "/tests";
  const startTest = (query = "", session = cookie) => call(tests + query, { cookie: session, method: "POST" });
  assert.equal((await startTest()).status, 403);
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(workspace);
  assert.equal((await startTest()).status, 409);
  const layout = { sourceHeaders: ["Ticket"], columns: [["name", 0], ["message", 0]], adopted: true };
  const credentials = pack({ ...layout, accessToken: "mock-access-token", refreshToken: "mock-refresh-token", expiresAt: Date.now() + 3_600_000 });
  db.prepare(`INSERT INTO google_sheets_connections
    (id, form_id, spreadsheet_id, sheet_id, sheet_title, credentials, next_row, grid_rows, created_at)
    VALUES (?, ?, ?, ?, 'Tickets', ?, 2, 1000, ?)`)
    .run("fixture-connection", form.id, spreadsheetId, sheetId, credentials, new Date().toISOString());
  assert.equal((await startTest(`?workspace=${outsider.workspace}`)).status, 409);
  assert.equal((await startTest("", outsider.cookie)).status, 404);
  assert.equal((await call(tests, { cookie, method: "POST", requestOrigin: "https://outside.example.test" })).status, 403);

  async function checkTest(status) {
    const result = await startTest(`?workspace=${workspace}`);
    assert.equal(result.status, 202);
    const { id } = result.data;
    assert.equal(result.data.status, "queued");
    await waitFor(() => db.prepare("SELECT finished_at FROM dispatch_jobs WHERE id = ? AND status = ?").get(id, status));
    const reported = await call(`${tests}/${id}?workspace=${workspace}`, { cookie });
    assert.deepEqual(reported.data, { id, status });
    assert.equal((await call(`${tests}/${id}`, { cookie: outsider.cookie })).status, 404);
    assert.equal((await call(`/forms/${otherForm.id}/google-sheets/tests/${id}`, { cookie })).status, 404);
  }

  await checkTest("delivered");
  assert.deepEqual(written, [2]);
  const sample = cells.get(2);
  assert.equal(sample[0], "");
  assert.match(sample[1], /^forms4web-test-[0-9a-f-]+$/);
  assert.match(sample[2], /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(sample[3], "Forms4Web test");
  assert.match(sample[4], /Sample row/);
  assert.equal((await call(endpoint, { cookie })).data.connection.lastDeliveredAt, null);
  assert.equal((await call(`/forms/${form.id}/submissions`, { cookie })).data.total, 0);
  assert.equal((await call("/me", { cookie })).data.workspace.submissionsUsed, 0);
  assert.equal(db.prepare("SELECT credentials FROM google_sheets_connections WHERE form_id = ?").get(form.id).credentials, credentials);

  await checkTest("failed");
  assert.deepEqual(written, [2]);
  assert.deepEqual(cells.get(0), headers);
  assert.deepEqual(cells.get(1), occupied);
  assert.deepEqual(cells.get(3), ["Filled after connection"]);
  assert.equal((await call(endpoint, { cookie, method: "PATCH", json: { enabled: false } })).status, 200);
  assert.equal((await startTest()).status, 409);
});

test("Google Sheets browser returns recover from expired or unmatched authorization without exposing the form", async t => {
  const { call, auth, db } = await start(t, () => assert.fail("An unsuccessful return must not exchange its code"), {
    ...enabledSettings(), RUNTIME_ROLE: "api",
  });
  const owner = await auth("sheets-return-owner@example.test");
  const other = await auth("sheets-return-other@example.test");
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(owner.workspace);
  const { form } = (await call("/forms", { cookie: owner.cookie, json: { name: "Private form" } })).data;
  const { url } = (await call(`/forms/${form.id}/google-sheets/authorize`, { cookie: owner.cookie, method: "POST" })).data;
  const state = new URL(url).searchParams.get("state");
  const callback = `/google-sheets/callback?state=${state}&code=synthetic-code`;
  const visit = (path, cookie) => call(path, { cookie, accept: "text/html" });
  const restart = "/app/forms?google-sheets=restart";

  for (const result of [await visit(callback), await visit(callback, other.cookie), await visit("/google-sheets/callback?state=invalid", owner.cookie)]) {
    assert.equal(result.status, 303);
    assert.equal(result.response.headers.get("location"), restart);
    assert.equal(result.response.headers.get("referrer-policy"), "no-referrer");
  }
  assert.equal((await call(callback)).status, 401);
  assert.equal((await call(callback, { cookie: other.cookie })).status, 400);

  const moved = await call("/workspace", { cookie: owner.cookie, json: { name: "Other workspace" } });
  assert.equal(moved.status, 201);
  assert.equal((await visit(callback, owner.cookie)).response.headers.get("location"), restart);
  await call("/workspace/switch", { cookie: owner.cookie, json: { id: owner.workspace } });

  db.prepare("UPDATE google_sheets_oauth_states SET expires_at = ? WHERE state_digest = ?").run(Date.now() - 1000, digest(state));
  const expired = await visit(callback, owner.cookie);
  assert.equal(expired.status, 303);
  assert.equal(expired.response.headers.get("location"), `/app/forms/${form.id}/integrations?google-sheets=expired`);
  assert.equal((await call(callback, { cookie: owner.cookie })).status, 400);
  assert.equal((await visit(callback, other.cookie)).response.headers.get("location"), restart);
});

test("paid owners can connect a managed Sheets log with session-bound OAuth and queue literal rows", async t => {
  const challenges = new Map();
  const written = new Map();
  const writes = [];
  let creates = 0;
  let refreshed = 0;
  let readGrid = 0;
  let expandedRows = 0;
  let expireToken = false;
  let dropResponseOnce = true;
  let writeGate;

  async function google(url, request) {
    assert.equal(request.redirect, "error");
    const target = new URL(url);
    if (target.hostname === "oauth2.googleapis.com") {
      assert.equal(target.pathname, "/token");
      assert.equal(request.body.get("client_secret"), "test-client-secret");
      if (request.body.get("grant_type") === "refresh_token") {
        refreshed++;
        assert.equal(request.body.get("refresh_token"), "refresh-token-from-google");
        return expireToken ? Response.json({ error: "invalid_grant" }, { status: 400 })
          : Response.json({ access_token: "refreshed-access", expires_in: 3600 });
      }
      const code = request.body.get("code");
      assert.equal(request.body.get("redirect_uri"), origin + "/api/google-sheets/callback");
      assert.ok(challenges.has(code));
      assert.equal(digest(request.body.get("code_verifier")), challenges.get(code));
      return Response.json({ access_token: "initial-access", refresh_token: "refresh-token-from-google", expires_in: 30, scope: driveFileScope });
    }

    assert.equal(target.hostname, "sheets.googleapis.com");
    assert.match(request.headers.Authorization, /^Bearer (?:initial-access|refreshed-access)$/);
    if (expireToken) return Response.json({ error: { status: "UNAUTHENTICATED" } }, { status: 401 });
    const body = request.body && JSON.parse(request.body);
    if (target.pathname === "/v4/spreadsheets") {
      creates++;
      assert.equal(body.properties.title, "Forms4Web - Contact");
      assert.deepEqual(body.sheets[0].properties, { sheetId: 0, title: "Submissions", gridProperties: { rowCount: 1000, columnCount: 26, frozenRowCount: 1 } });
      return Response.json({ spreadsheetId });
    }
    if (target.pathname.endsWith(":batchUpdate")) {
      expandedRows += body.requests[0].appendDimension.length;
      return Response.json({ spreadsheetId });
    }
    if (target.pathname === "/v4/spreadsheets/" + spreadsheetId) {
      readGrid++;
      return Response.json({ sheets: [{ properties: { sheetId: 0, gridProperties: { rowCount: 1000 + expandedRows, columnCount: 26 } } }] });
    }
    assert.equal(target.pathname, "/v4/spreadsheets/" + spreadsheetId + "/values:batchUpdateByDataFilter");
    assert.equal(body.valueInputOption, "RAW");
    const delivery = body.data.some(data => data.dataFilter.gridRange.startRowIndex > 0);
    if (delivery && writeGate) await writeGate;
    for (const data of body.data) {
      const row = data.dataFilter.gridRange.startRowIndex;
      const values = data.values[0];
      assert.equal(data.dataFilter.gridRange.endRowIndex, row + 1);
      assert.equal(data.dataFilter.gridRange.endColumnIndex, values.length);
      written.set(row, values);
      writes.push({ row, values });
    }
    if (delivery && dropResponseOnce) {
      dropResponseOnce = false;
      throw new TypeError("The connection dropped after Google stored the row");
    }
    return Response.json({ totalUpdatedRows: body.data.length });
  }

  const { call, auth, db } = await start(t, google, enabledSettings());
  const { cookie, workspace } = await auth("sheets-owner@example.test");
  const outsider = await auth("unrelated-owner@example.test");
  const form = (await call("/forms", { cookie, json: { name: "Contact" } })).data.form;
  const endpoint = "/forms/" + form.id + "/google-sheets";
  const attempts = id => db.prepare("SELECT * FROM dispatch_jobs WHERE submission_id = ? AND kind = 'google-sheets'").get(id);
  async function submit(fields) {
    const result = await call("/submit", { json: { access_key: form.accessKey, ...fields } });
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return result.data.submissionId;
  }

  assert.equal((await call(endpoint, { cookie: outsider.cookie })).status, 404);
  assert.equal((await call(endpoint + "/authorize", { cookie, method: "POST" })).status, 403);
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(workspace);
  assert.equal((await call(endpoint + "/authorize", { cookie, method: "POST", requestOrigin: "https://untrusted.example" })).status, 403);
  const earlierId = await submit({ message: "Earlier response" });
  assert.equal(attempts(earlierId), undefined);

  async function authorize(code) {
    const result = await call(endpoint + "/authorize", { cookie, method: "POST" });
    assert.equal(result.status, 200);
    const url = new URL(result.data.url);
    assert.equal(url.host, "accounts.google.com");
    assert.equal(url.searchParams.get("scope"), driveFileScope);
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(url.searchParams.get("redirect_uri"), origin + "/api/google-sheets/callback");
    challenges.set(code, url.searchParams.get("code_challenge"));
    return "/google-sheets/callback?state=" + url.searchParams.get("state") + "&code=" + code;
  }

  const callback = await authorize("connect-code");
  assert.equal((await call(callback, { cookie: outsider.cookie })).status, 400);
  const connected = await call(callback, { cookie });
  assert.equal(connected.status, 303);
  assert.equal(connected.response.headers.get("location"), "/app/forms/" + form.id + "/integrations?google-sheets=connected");
  assert.equal((await call(callback, { cookie })).status, 400);
  assert.equal(creates, 1);
  const status = (await call(endpoint, { cookie })).data;
  assert.equal(status.connection.url, "https://docs.google.com/spreadsheets/d/" + spreadsheetId + "/edit#gid=0");
  assert.equal(status.connection.status, "active");
  assert.ok(!JSON.stringify(status).includes("refresh-token"));
  assert.match(db.prepare("SELECT credentials FROM google_sheets_connections WHERE form_id = ?").get(form.id).credentials, /^v1:/);
  assert.equal(written.get(0)[0], "Submission ID");

  const formula = '=IMPORTDATA("https://example.test/reference")';
  const fields = { name: "Sample", message: formula, choices: ["a", "b"] };
  const submission = await submit(fields);
  await waitFor(() => {
    const job = attempts(submission);
    return job?.attempts === 1 && job.available_at < Date.now() + 80_000;
  });
  assert.ok(refreshed > 0);
  db.prepare("UPDATE dispatch_jobs SET available_at = 0 WHERE id = ?").run(attempts(submission).id);
  const next = await submit({ message: "Second response", phone: "+123456789", consent: false });
  await waitFor(() => attempts(next)?.status === "delivered");
  assert.equal(attempts(submission).status, "delivered");
  assert.equal(writes.filter(write => write.row === 1).length, 2);
  assert.equal(written.get(1)[0], submission);
  assert.deepEqual(written.get(0), ["Submission ID", "Received (UTC)", "name", "message", "choices", "phone", "consent"]);
  assert.deepEqual(written.get(1).slice(2, 5), ["Sample", formula, '["a","b"]']);
  assert.equal(written.get(2)[0], next);
  assert.deepEqual(written.get(2).slice(2), ["", "Second response", "", "+123456789", false]);
  assert.equal(written.size, 3);

  db.prepare("UPDATE google_sheets_connections SET next_row = 1000 WHERE form_id = ?").run(form.id);
  const beyondGrid = await submit({ message: "Growth test" });
  await waitFor(() => attempts(beyondGrid)?.status === "delivered");
  assert.equal(expandedRows, 1000);
  assert.equal(written.get(1000)[0], beyondGrid);

  let releaseSheet;
  writeGate = new Promise(resolve => { releaseSheet = resolve; });
  let held;
  try {
    held = await submit({ message: "Email while Sheets waits" });
    await waitFor(() => attempts(held)?.attempts === 1);
    await waitFor(() => db.prepare("SELECT delivery_status FROM submissions WHERE id = ?").get(held)?.delivery_status === "captured");
    assert.equal(attempts(held).status, "queued");
  } finally {
    releaseSheet();
    writeGate = undefined;
  }
  await waitFor(() => attempts(held)?.status === "delivered");

  const state = (await call(endpoint, { cookie })).data;
  assert.ok(state.connection.lastDeliveredAt);
  expireToken = true;
  const expired = await submit({ message: "Expired authorization" });
  await waitFor(() => attempts(expired)?.status === "failed");
  assert.equal((await call(endpoint, { cookie })).data.connection.status, "needs_reconnect");
  expireToken = false;
  const reconnectHook = await authorize("reconnect-code");
  assert.equal((await call(reconnectHook, { cookie })).status, 303);
  assert.equal((await call(endpoint, { cookie })).data.connection.status, "active");
  assert.equal(creates, 1);
  assert.ok(readGrid >= 2);

  const notes = ["A".repeat(19_998), "😀".repeat(10_000), "B".repeat(9_000)];
  const recovered = await submit({ message: "Response after reconnection", notes });
  await waitFor(() => attempts(recovered)?.status === "delivered");
  assert.deepEqual(written.get(0), [
    "Submission ID", "Received (UTC)", "name", "message", "choices", "phone", "consent", "notes", "notes (part 2)",
  ]);
  const recoveredRow = [...written.values()].find(row => row[0] === recovered);
  assert.deepEqual(JSON.parse(recoveredRow.slice(-2).join("")), notes);

  const disconnected = await call(endpoint, { cookie, method: "DELETE" });
  assert.equal(disconnected.status, 200);
  assert.equal(disconnected.data.connection, null);
  const after = await submit({ message: "Disconnected response" });
  assert.equal(attempts(after), undefined);
  assert.equal(written.size, 6);
});

test("Google Picker selects a file with the same scope and safely retries creating a named tab", async t => {
  const tabs = [{ properties: { sheetId: 0, title: "Existing records" } }];
  const writes = [];
  let attempts = 0;
  let codeChallenge;

  async function google(url, request) {
    const target = new URL(url);
    if (target.hostname === "oauth2.googleapis.com") {
      assert.equal(digest(request.body.get("code_verifier")), codeChallenge);
      return Response.json({ access_token: "picker-token", refresh_token: "picker-refresh", expires_in: 3600, scope: driveFileScope });
    }
    assert.equal(target.hostname, "sheets.googleapis.com");
    assert.equal(request.headers.Authorization, "Bearer picker-token");
    const path = "/v4/spreadsheets/" + spreadsheetId;
    if (target.pathname === path) return Response.json({ sheets: tabs });
    if (target.pathname === path + ":batchUpdate") {
      attempts++;
      const [add, update, metadata] = JSON.parse(request.body).requests;
      const properties = add.addSheet.properties;
      assert.ok(properties.sheetId > 0);
      assert.equal(properties.title, "Site feedback");
      assert.equal(update.updateCells.start.sheetId, properties.sheetId);
      assert.equal(update.updateCells.rows[0].values[0].userEnteredValue.stringValue, "Submission ID");
      const marker = metadata.createDeveloperMetadata.developerMetadata;
      assert.equal(marker.location.sheetId, properties.sheetId);
      tabs.push({ properties, developerMetadata: [marker] });
      throw new TypeError("Google applied the batch before the connection dropped");
    }
    assert.equal(target.pathname, path + "/values:batchUpdateByDataFilter");
    const body = JSON.parse(request.body);
    assert.equal(body.valueInputOption, "RAW");
    writes.push(...body.data);
    return Response.json({ totalUpdatedRows: body.data.length });
  }

  const { call, auth, db } = await start(t, google, {
    ...enabledSettings(), GOOGLE_SHEETS_PICKER_KEY: "test-browser-key", GOOGLE_SHEETS_PICKER_APP_ID: "1234567890",
  });
  const { cookie, workspace } = await auth("picker-owner@example.test");
  const second = await auth("picker-owner@example.test");
  const form = (await call("/forms", { cookie, json: { name: "Picker" } })).data.form;
  const route = `/forms/${form.id}/google-sheets`;
  const authorize = () => call(route + "/authorize", { cookie, json: { destination: "existing" } });
  assert.equal((await authorize()).status, 403);
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(workspace);
  const url = new URL((await authorize()).data.url);
  assert.equal(url.searchParams.get("scope"), driveFileScope);
  codeChallenge = url.searchParams.get("code_challenge");
  const callback = "/google-sheets/callback?state=" + url.searchParams.get("state") + "&code=test-picker-code";
  assert.equal((await call(callback, { cookie: second.cookie })).status, 400);
  assert.match((await call(callback, { cookie })).response.headers.get("location"), /google-sheets=choose$/);
  const resumed = await call(callback, { cookie, accept: "text/html" });
  assert.equal(resumed.status, 303);
  assert.equal(resumed.response.headers.get("location"), `/app/forms/${form.id}/integrations?google-sheets=choose`);
  assert.equal((await call(route, { cookie })).data.selectionPending, true);
  assert.equal((await call(route, { cookie: second.cookie })).data.selectionPending, false);

  const picker = await call(route + "/picker-token", { cookie, method: "POST" });
  assert.deepEqual(picker.data, { accessToken: "picker-token", developerKey: "test-browser-key", appId: "1234567890" });
  assert.equal(picker.response.headers.get("Cache-Control"), "no-store");
  assert.equal((await call(route + "/picker-token", { cookie: second.cookie, method: "POST" })).status, 409);

  const choose = tabName => call(route + "/selection", { cookie, json: { spreadsheetId, tabName } });
  assert.equal((await choose("Existing records")).status, 409);
  assert.equal((await choose("Site feedback")).status, 502);
  assert.equal((await call(route, { cookie })).data.selectionPending, true);
  const selected = await choose("Site feedback");
  assert.equal(selected.status, 200, JSON.stringify(selected.data));
  assert.equal(selected.data.connection.tabName, "Site feedback");
  assert.match(selected.data.connection.url, new RegExp(`#gid=${tabs[1].properties.sheetId}$`));
  assert.equal(attempts, 1);
  assert.equal(selected.data.selectionPending, false);
  assert.equal((await choose("Site feedback")).status, 409);

  const submitted = await call("/submit", { json: { access_key: form.accessKey, message: "A selected destination" } });
  assert.equal(submitted.status, 200);
  await waitFor(() => writes.length);
  assert.equal(writes[0].dataFilter.gridRange.sheetId, tabs[1].properties.sheetId);
  assert.deepEqual(writes[0].values[0], ["Submission ID", "Received (UTC)", "message"]);
  assert.equal(writes[1].dataFilter.gridRange.startRowIndex, 1);
  assert.equal(writes[1].values[0][2], "A selected destination");
});

test("an empty existing tab can be adopted without replacing titles or occupied rows", async t => {
  const empty = { properties: { sheetId: 1, title: "Sheet1", sheetType: "GRID", gridProperties: { rowCount: 6, columnCount: 3 } } };
  const occupied = { properties: { sheetId: 2, title: "Keep this", sheetType: "GRID", gridProperties: { rowCount: 6, columnCount: 3 } } };
  const ignored = { properties: { sheetId: 3, title: "Chart mirror", sheetType: "OBJECT" } };
  const data = new Map();
  let createdHeaders = 0;
  let userColumnSize = 3;

  async function google(url, request) {
    const target = new URL(url);
    if (target.hostname === "oauth2.googleapis.com") {
      return Response.json({ access_token: "picker-access", refresh_token: "picker-refresh", expires_in: 3600, scope: driveFileScope });
    }
    const path = "/v4/spreadsheets/" + spreadsheetId;
    const body = request.body && JSON.parse(request.body);
    if (target.pathname === path) return Response.json({ sheets: [empty, occupied, ignored] });
    if (target.pathname === path + "/values:batchGetByDataFilter") {
      assert.equal(body.valueRenderOption, "FORMULA");
      const grid = body.dataFilters[0].gridRange;
      const value = grid.sheetId === 2 ? [['=""']] : data.has(grid.startRowIndex) ? [data.get(grid.startRowIndex)] : undefined;
      return Response.json({ valueRanges: [{ valueRange: { values: value } }] });
    }
    if (target.pathname === path + ":batchUpdate") {
      for (const update of body.requests) {
        assert.equal(update.addSheet, undefined);
        if (update.updateCells) {
          assert.equal(update.updateCells.start.sheetId, 1);
          createdHeaders++;
          data.set(0, update.updateCells.rows[0].values.map(value => value.userEnteredValue.stringValue));
        }
        if (update.createDeveloperMetadata) empty.developerMetadata = [update.createDeveloperMetadata.developerMetadata];
        if (update.appendDimension) {
          assert.equal(update.appendDimension.sheetId, 1);
          assert.equal(update.appendDimension.dimension, "COLUMNS");
          userColumnSize += update.appendDimension.length;
          empty.properties.gridProperties.columnCount = userColumnSize;
        }
      }
      return Response.json({ spreadsheetId });
    }
    assert.equal(target.pathname, path + "/values:batchUpdateByDataFilter");
    assert.equal(body.valueInputOption, "RAW");
    for (const update of body.data) {
      const grid = update.dataFilter.gridRange;
      assert.equal(grid.sheetId, 1);
      assert.notEqual(grid.startRowIndex, 1);
      const previous = data.get(grid.startRowIndex) ?? [];
      data.set(grid.startRowIndex, [...previous.slice(0, grid.startColumnIndex), ...update.values[0]]);
    }
    return Response.json({ totalUpdatedRows: body.data.length });
  }

  const { call, auth, db } = await start(t, google, {
    ...enabledSettings(), GOOGLE_SHEETS_PICKER_KEY: "test-browser-key", GOOGLE_SHEETS_PICKER_APP_ID: "1234567890",
  });
  const { cookie, workspace } = await auth("existing-tab@example.test");
  const form = (await call("/forms", { cookie, json: { name: "Select a tab" } })).data.form;
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(workspace);
  const route = `/forms/${form.id}/google-sheets`;
  const authorize = await call(route + "/authorize", { cookie, json: { destination: "existing" } });
  const redirect = new URL(authorize.data.url);
  const callback = await call("/google-sheets/callback?state=" + redirect.searchParams.get("state") + "&code=picker", { cookie });
  assert.match(callback.response.headers.get("location"), /google-sheets=choose$/);
  const tabs = await call(route + "/picker-tabs", { cookie, json: { spreadsheetId } });
  assert.deepEqual(tabs.data.tabs, [{ sheetId: 1, title: "Sheet1" }, { sheetId: 2, title: "Keep this" }]);
  const select = sheetId => call(route + "/selection", { cookie, json: { spreadsheetId, sheetId } });
  assert.equal((await select(2)).status, 409);
  assert.equal(createdHeaders, 0);
  assert.equal((await select(3)).status, 409);
  const connected = await select(1);
  assert.equal(connected.status, 200);
  assert.equal(connected.data.connection.tabName, "Sheet1");
  assert.match(connected.data.connection.url, /#gid=1$/);
  assert.equal(createdHeaders, 1);

  data.set(1, ["Manually kept row"]);
  const submit = async fields => {
    const result = await call("/submit", { json: { access_key: form.accessKey, ...fields } });
    assert.equal(result.status, 200);
    return result.data.submissionId;
  };
  const job = submission => db.prepare("SELECT status FROM dispatch_jobs WHERE kind = 'google-sheets' AND submission_id = ?").get(submission);
  const blocked = await submit({ message: "Leave the manually-added row intact" });
  await waitFor(() => job(blocked)?.status === "failed");
  assert.deepEqual(data.get(1), ["Manually kept row"]);
  const next = await submit({ message: "=1+1", priority: 0 });
  await waitFor(() => job(next)?.status === "delivered");
  assert.equal(userColumnSize, 4);
  assert.deepEqual(data.get(0), ["Submission ID", "Received (UTC)", "message", "priority"]);
  assert.equal(data.get(2)[0], next);
  assert.deepEqual(data.get(2).slice(2), ["=1+1", 0]);
});

test("legacy connections keep their existing preview and JSON columns", async t => {
  const writes = [];
  async function google(url, request) {
    assert.equal(new URL(url).pathname, "/v4/spreadsheets/" + spreadsheetId + "/values:batchUpdateByDataFilter");
    const body = JSON.parse(request.body);
    assert.equal(body.valueInputOption, "RAW");
    writes.push(...body.data);
    return Response.json({ totalUpdatedRows: body.data.length });
  }
  const { call, auth, db, pack } = await start(t, google, enabledSettings());
  const { cookie, workspace } = await auth("legacy-sheets@example.test");
  const form = (await call("/forms", { cookie, json: { name: "Legacy" } })).data.form;
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(workspace);
  db.prepare(`
    INSERT INTO google_sheets_connections (id, form_id, spreadsheet_id, credentials, created_at, next_row, grid_rows)
    VALUES (?, ?, ?, ?, ?, 1, 1000)
  `).run("legacy-connection", form.id, spreadsheetId, pack({
    accessToken: "existing-access", refreshToken: "existing-refresh", expiresAt: Date.now() + 600_000,
  }), new Date().toISOString());
  const fields = { name: "Legacy visitor", message: "Keep the shape", custom: "From the earlier integration" };
  const accepted = await call("/submit", { json: { access_key: form.accessKey, ...fields } });
  assert.equal(accepted.status, 200);
  await waitFor(() => writes.length);
  assert.equal(writes[0].dataFilter.gridRange.startRowIndex, 1);
  const [row] = writes[0].values;
  assert.equal(row.length, 9);
  assert.deepEqual(row.slice(2, 5), ["Legacy visitor", "", "Keep the shape"]);
  assert.deepEqual(JSON.parse(row.slice(5).join("")), fields);
});

test("pausing Google Sheets preserves the destination and skips old jobs after resuming", async t => {
  const writes = [];
  let providerAttempts = 0;
  async function google(url, request) {
    assert.equal(new URL(url).pathname, "/v4/spreadsheets/" + spreadsheetId + "/values:batchUpdateByDataFilter");
    if (++providerAttempts === 1) return Response.json({}, { status: 503 });
    const body = JSON.parse(request.body);
    writes.push(...body.data);
    return Response.json({ totalUpdatedRows: body.data.length });
  }
  const { call, auth, db, pack } = await start(t, google, enabledSettings());
  const owner = await auth("sheets-pause@example.test");
  const outsider = await auth("sheets-pause-outsider@example.test");
  const form = (await call("/forms", { cookie: owner.cookie, json: { name: "Paused sync" } })).data.form;
  const endpoint = "/forms/" + form.id + "/google-sheets";
  const config = { accessToken: "current-token", refreshToken: "future-token", expiresAt: Date.now() + 600_000 };
  const credentials = pack(config);
  const connectedAt = new Date().toISOString();
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(owner.workspace);
  db.prepare(`
    INSERT INTO google_sheets_connections (id, form_id, spreadsheet_id, credentials, created_at, next_row, grid_rows, sheet_id, sheet_title)
    VALUES (?, ?, ?, ?, ?, 1, 1000, 7, 'Existing tab')
  `).run("first-delivery-id", form.id, spreadsheetId, credentials, connectedAt);
  const connection = () => db.prepare("SELECT * FROM google_sheets_connections WHERE form_id = ?").get(form.id);
  const job = id => db.prepare("SELECT id, status, attempts, available_at FROM dispatch_jobs WHERE submission_id = ? AND kind = 'google-sheets'").get(id);
  async function submit(message) {
    const result = await call("/submit", { json: { access_key: form.accessKey, message } });
    assert.equal(result.status, 200);
    return result.data.submissionId;
  }
  const setDelivery = (enabled, options) => call(endpoint, { cookie: owner.cookie, method: "PATCH", json: { enabled }, ...options });
  const activeIntegrations = async () => (await call(`/forms/${form.id}`, { cookie: owner.cookie })).data.form.activeIntegrationCount;
  assert.equal(await activeIntegrations(), 1);
  const retried = await submit("Queued before the pause");
  await waitFor(() => {
    const row = job(retried);
    return providerAttempts === 1 && row?.status === "queued" && row.available_at < Date.now() + 80_000 && row.attempts === 1;
  });
  assert.equal((await setDelivery(false, { cookie: outsider.cookie })).status, 404);
  assert.equal((await setDelivery(false, { requestOrigin: "https://untrusted.example" })).status, 403);
  assert.equal((await setDelivery("false")).status, 400);
  const stopped = await setDelivery(false);
  assert.equal(stopped.status, 200);
  assert.deepEqual(stopped.data.connection, {
    url: "https://docs.google.com/spreadsheets/d/" + spreadsheetId + "/edit#gid=7",
    tabName: "Existing tab", status: "paused", connectedAt, lastDeliveredAt: null,
  });
  assert.equal(connection().credentials, credentials);
  assert.equal(connection().next_row, 2);
  const pausedId = connection().id;
  assert.notEqual(pausedId, "first-delivery-id");
  assert.equal((await setDelivery(false)).data.connection.status, "paused");
  assert.equal(connection().id, pausedId);
  assert.equal((await call("/forms/" + form.id + "/integrations", { cookie: owner.cookie })).data.used, 1);
  assert.equal((await call(endpoint, { cookie: owner.cookie })).data.connection.status, "paused");
  assert.equal(await activeIntegrations(), 0);
  const paused = await submit("Accepted in the inbox during pause");
  assert.equal(job(paused), undefined);

  db.prepare("UPDATE workspaces SET plan = 'free' WHERE id = ?").run(owner.workspace);
  assert.equal((await setDelivery(true)).status, 403);
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(owner.workspace);
  assert.equal((await setDelivery(true)).data.connection.status, "active");
  assert.equal(await activeIntegrations(), 1);
  assert.equal(connection().id, pausedId);
  db.prepare("UPDATE dispatch_jobs SET available_at = 0 WHERE id = ?").run(job(retried).id);
  const resumed = await submit("Delivered after resume");
  await waitFor(() => job(resumed)?.status === "delivered" && job(retried)?.status === "skipped");
  assert.equal(providerAttempts, 2);
  assert.equal(writes.length, 1);
  assert.equal(writes[0].values[0][0], resumed);
  assert.equal(writes[0].dataFilter.gridRange.startRowIndex, 2);

  db.prepare("UPDATE google_sheets_connections SET status = 'needs_reconnect' WHERE form_id = ?").run(form.id);
  assert.equal(await activeIntegrations(), 0);
  assert.equal((await setDelivery(true)).status, 409);
  assert.equal((await setDelivery(false)).status, 409);
});

test("Google Picker recovers populated tabs without losing ownership, queued rows, or column mappings", async t => {
  const tab = { properties: { sheetId: 7, title: "Existing responses", sheetType: "GRID", gridProperties: { rowCount: 16, columnCount: 8 } } };
  const incompatible = { properties: { ...tab.properties, sheetId: 8, title: "Ambiguous headings" } };
  const replacement = { properties: { ...tab.properties, sheetId: 9, title: "New responses" } };
  const initial = new Map([
    [0, ["name", "amount", "formula", "Submission ID"]],
    [1, ["Earlier customer", 250, "=B2*2", "original-01"]],
    [3, ["Earlier total", 450, "=SUM(B2:B3)", "original-03"]],
  ]);
  const data = structuredClone(initial);
  let claims = 0;
  let refreshedMarkers = 0;
  let deliveryWrites = 0;

  async function google(url, request) {
    const target = new URL(url);
    if (target.hostname === "oauth2.googleapis.com") {
      const code = request.body.get("code");
      return Response.json({ access_token: code, refresh_token: `refresh-${code}`, expires_in: 3600, scope: driveFileScope });
    }
    const path = "/v4/spreadsheets/" + spreadsheetId;
    const body = request.body && JSON.parse(request.body);
    assert.equal(target.hostname, "sheets.googleapis.com");
    if (target.pathname === path) return Response.json({ sheets: [tab, incompatible, replacement] });
    if (target.pathname === path + "/values:batchGetByDataFilter") {
      assert.equal(body.valueRenderOption, "FORMULA");
      const { sheetId, startRowIndex, endColumnIndex } = body.dataFilters[0].gridRange;
      assert.equal(endColumnIndex, undefined, "check the entire reserved row even if records use fewer columns");
      const values = sheetId === 8 ? [["duplicate", "duplicate"], [1, 2]]
        : sheetId === 9 ? [["name"]]
        : startRowIndex === undefined ? Array.from({ length: Math.max(...data.keys()) + 1 }, (_, row) => data.get(row) ?? [])
          : data.has(startRowIndex) ? [data.get(startRowIndex)] : [];
      return Response.json({ valueRanges: [{ valueRange: { values } }] });
    }
    if (target.pathname === path + ":batchUpdate") {
      assert.equal(body.requests.length, 1, "adopting a populated tab must not write its cells");
      const { createDeveloperMetadata, updateDeveloperMetadata } = body.requests[0];
      if (updateDeveloperMetadata) {
        refreshedMarkers++;
        const [metadata] = tab.developerMetadata;
        assert.deepEqual(updateDeveloperMetadata.dataFilters, [{ developerMetadataLookup: {
          metadataId: metadata.metadataId, metadataKey: metadata.metadataKey, metadataValue: metadata.metadataValue,
        } }]);
        assert.equal(updateDeveloperMetadata.fields, "metadataValue");
        Object.assign(metadata, updateDeveloperMetadata.developerMetadata);
        return Response.json({ replies: [{ updateDeveloperMetadata: { developerMetadata: [metadata] } }] });
      }
      claims++;
      const metadata = createDeveloperMetadata.developerMetadata;
      assert.ok(Number.isInteger(metadata.metadataId) && metadata.metadataId > 0);
      const selected = [tab, replacement].find(item => item.properties.sheetId === metadata.location.sheetId);
      selected.developerMetadata = [metadata];
      if (claims === 1) throw new TypeError("Google saved the metadata before its response was lost");
      return Response.json({});
    }
    assert.equal(target.pathname, path + "/values:batchUpdateByDataFilter");
    assert.equal(body.valueInputOption, "RAW");
    for (const update of body.data) {
      const { sheetId, startRowIndex, startColumnIndex } = update.dataFilter.gridRange;
      assert.equal(sheetId, 7);
      if (startRowIndex === 0) assert.ok(startColumnIndex >= initial.get(0).length);
      else assert.equal(startRowIndex, deliveryWrites === 0 ? 4 : 10);
      const previous = data.get(startRowIndex) ?? [];
      data.set(startRowIndex, [...previous.slice(0, startColumnIndex), ...update.values[0]]);
    }
    deliveryWrites++;
    if (deliveryWrites === 1) throw new TypeError("Google applied the delivery before its response was lost");
    return Response.json({ totalUpdatedRows: body.data.length });
  }

  const { call, auth, db, unpack } = await start(t, google, {
    ...enabledSettings(), GOOGLE_SHEETS_PICKER_KEY: "test-browser-key", GOOGLE_SHEETS_PICKER_APP_ID: "1234567890",
  });
  const { cookie, workspace } = await auth("populated-tab@example.test");
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(workspace);
  const form = (await call("/forms", { cookie, json: { name: "Populated tab" } })).data.form;
  const route = `/forms/${form.id}/google-sheets`;
  async function authorize(code, destination = route, session = cookie) {
    const authorization = await call(destination + "/authorize", { cookie: session, json: { destination: "existing" } });
    assert.equal(authorization.status, 200);
    const state = new URL(authorization.data.url).searchParams.get("state");
    const callback = await call(`/google-sheets/callback?state=${state}&code=${code}`, { cookie: session });
    assert.match(callback.response.headers.get("location"), /google-sheets=choose$/);
  }
  const select = (sheetId, destination = route, session = cookie) =>
    call(destination + "/selection", { cookie: session, json: { spreadsheetId, sheetId } });
  const tabs = (destination = route, session = cookie) =>
    call(destination + "/picker-tabs", { cookie: session, json: { spreadsheetId } });
  const connection = () => db.prepare("SELECT * FROM google_sheets_connections WHERE form_id = ?").get(form.id);
  const archive = () => db.prepare("SELECT * FROM google_sheets_detached_tabs WHERE form_id = ? AND sheet_id = 7").get(form.id);
  await authorize("first-picker");
  const rejected = await select(8);
  assert.equal(rejected.status, 409);
  assert.match(rejected.data.error, /unique plain-text headers/);
  assert.equal(claims, 0);
  assert.equal((await select(7)).status, 502);
  assert.equal((await call(route + "/selection", { cookie, method: "DELETE" })).status, 200);
  await authorize("retry-picker");
  assert.ok((await tabs()).data.tabs.some(item => item.sheetId === 7));
  const connected = await select(7);
  assert.equal(connected.status, 200, JSON.stringify(connected.data));
  assert.equal(connected.data.connection.tabName, tab.properties.title);
  assert.equal(claims, 1);
  assert.deepEqual(data, initial);
  assert.equal(connection().next_row, 4);

  const outsider = await auth("other-owner@example.test");
  db.prepare("UPDATE workspaces SET plan = 'pro' WHERE id = ?").run(outsider.workspace);
  const otherForm = (await call("/forms", { cookie: outsider.cookie, json: { name: "Other form" } })).data.form;
  const otherRoute = `/forms/${otherForm.id}/google-sheets`;
  await authorize("other-picker", otherRoute, outsider.cookie);
  assert.ok(!(await tabs(otherRoute, outsider.cookie)).data.tabs.some(item => item.sheetId === 7));
  assert.equal((await select(7, otherRoute, outsider.cookie)).status, 409);

  const submit = async fields => {
    const result = await call("/submit", { json: { access_key: form.accessKey, ...fields } });
    assert.equal(result.status, 200);
    return result.data.submissionId;
  };
  const job = id => db.prepare("SELECT * FROM dispatch_jobs WHERE kind = 'google-sheets' AND submission_id = ?").get(id);
  const first = await submit({ name: "Ada", amount: 0, comment: "=1+1" });
  await waitFor(() => job(first)?.attempts === 1 && job(first).available_at < Date.now() + 80_000);
  assert.equal(deliveryWrites, 1);
  assert.deepEqual(data.get(0), [...initial.get(0), "Received (UTC)", "comment"]);
  assert.deepEqual(data.get(4).slice(0, 4), ["Ada", 0, "", first]);
  assert.equal(data.get(4)[5], "=1+1");

  const original = connection();
  tab.developerMetadata[0].metadataValue = digest("legacy OAuth flow");
  await authorize("reconnect-picker");
  assert.deepEqual((await tabs()).data.tabs.find(item => item.sheetId === 7), {
    sheetId: 7, title: "Existing responses", current: true,
  });
  assert.equal((await select(7)).status, 200);
  assert.equal(connection().id, original.id);
  assert.equal(connection().next_row, original.next_row);
  assert.equal(unpack(connection().credentials).accessToken, "reconnect-picker");
  assert.equal(refreshedMarkers, 1);
  assert.equal(tab.developerMetadata[0].metadataValue, `form:${form.id}`);

  const manual = ["", "", "", "", "", "", "", "=SUM(B2:B4)"];
  data.set(5, manual);
  db.prepare("UPDATE dispatch_jobs SET available_at = 0 WHERE id = ?").run(job(first).id);
  const occupied = await submit({ name: "Manually filled row stays put" });
  await waitFor(() => job(first)?.status === "delivered" && job(occupied)?.status === "failed");
  assert.equal(deliveryWrites, 1, "retries must not rewrite a matching row or overwrite a conflicting row");
  assert.deepEqual(data.get(5), manual);
  for (const row of [1, 3]) assert.deepEqual(data.get(row), initial.get(row));

  data.get(0)[0] = "User renamed this heading";
  const changed = await submit({ name: "Edited header is left alone" });
  await waitFor(() => job(changed)?.status === "failed");
  assert.equal(data.get(0)[0], "User renamed this heading");
  assert.equal(deliveryWrites, 1);

  data.get(0)[0] = initial.get(0)[0];
  const manualRecord = ["", "", manual.at(-1)];
  data.set(5, manualRecord);
  db.prepare("UPDATE google_sheets_connections SET next_row = 10 WHERE form_id = ?").run(form.id);
  assert.equal((await call(route, { cookie, method: "PATCH", json: { enabled: false } })).data.connection.status, "paused");
  await authorize("replacement-picker");
  const replaced = await select(9);
  assert.equal(replaced.status, 200);
  assert.equal(replaced.data.connection.status, "paused");
  assert.equal(connection().sheet_id, 9);
  assert.notEqual(connection().id, original.id);
  assert.equal(archive().next_row, 10);
  assert.match(archive().column_layout, /^v1:/);
  assert.deepEqual(unpack(archive().column_layout), {
    columns: unpack(original.credentials).columns,
    sourceHeaders: initial.get(0),
  });
  assert.equal((await call(route, { cookie, method: "DELETE" })).status, 200);
  assert.ok(!(await tabs(otherRoute, outsider.cookie)).data.tabs.some(item => item.sheetId === 7));
  assert.equal((await select(7, otherRoute, outsider.cookie)).status, 409);

  await authorize("restore-picker");
  assert.deepEqual((await tabs()).data.tabs.find(item => item.sheetId === 7), { sheetId: 7, title: "Existing responses" });
  const reattached = await select(7);
  assert.equal(reattached.status, 200, JSON.stringify(reattached.data));
  assert.notEqual(connection().id, original.id);
  assert.equal(connection().next_row, 10);
  assert.equal(archive(), undefined);
  assert.equal(claims, 2);
  const restored = await submit({ name: "Resumed", amount: 5, comment: "Existing field", followup: "New field" });
  await waitFor(() => job(restored)?.status === "delivered");
  assert.deepEqual(data.get(0), [...initial.get(0), "Received (UTC)", "comment", "followup"]);
  assert.deepEqual(data.get(10).slice(0, 4), ["Resumed", 5, "", restored]);
  assert.deepEqual(data.get(10).slice(5), ["Existing field", "New field"]);
  assert.deepEqual(data.get(5), manualRecord);

  assert.equal((await call(route, { cookie, method: "DELETE" })).status, 200);
  assert.equal(archive().next_row, 11);
  assert.equal((await call(`/forms/${form.id}`, { cookie, method: "DELETE" })).status, 200);
  assert.equal(archive(), undefined);
});
