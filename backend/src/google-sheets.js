import { randomInt } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { HttpError, cleanInline, consume, digest, id, nowIso, parse, randomToken } from "./primitives.js";
import { canManageWorkspaceForms } from "./workspace-access.js";

const driveFileScope = "https://www.googleapis.com/auth/drive.file";
const oauthAuthorization = "https://accounts.google.com/o/oauth2/v2/auth";
const oauthToken = "https://oauth2.googleapis.com/token";
const spreadsheets = "https://sheets.googleapis.com/v4/spreadsheets";
const stateLifetime = 10 * 60_000;
const testLifetime = 2 * 60_000;
const initialRows = 1000;
const initialColumns = 26;
const maxSheetColumns = 18_278;
const defaultSheetId = 0;
const choosing = 2;
const savingSelection = 3;
const managedSheetKey = "forms4web-managed-tab";
const baseHeaders = ["Submission ID", "Received (UTC)"];
const hasCellValue = value => value !== "" && value != null;
const spreadsheetIdPattern = /^[A-Za-z0-9_-]{10,200}$/;
const authorizeSchema = z.object({ destination: z.enum(["new", "existing"]).default("new") });
const deliverySchema = z.strictObject({ enabled: z.boolean() });
const testFields = Object.freeze({
  name: "Forms4Web test", email: "test@example.test", message: "Sample row from the Forms4Web connection test.",
});
const fileSchema = z.object({ spreadsheetId: z.string().regex(spreadsheetIdPattern) });
const selectSchema = z.union([
  fileSchema.extend({
    tabName: z.string().trim().min(1).max(90).refine(value => !/[\[\]:*?/\\\x00-\x1f\x7f]/.test(value), "Use a valid spreadsheet tab name."),
  }).strict(),
  fileSchema.extend({ sheetId: z.number().int().min(0).max(0x7fffffff) }).strict(),
]);

class GoogleError extends Error {
  constructor(status, reason) {
    super("Google Sheets could not complete the request.");
    this.status = status;
    this.reason = reason;
  }
}

function unlinkRequired(error) {
  if (!(error instanceof GoogleError)) return false;
  return error.reason === "invalid_grant" || [401, 404].includes(error.status)
    || (error.status === 403 && !["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded"].includes(error.reason));
}

function splitCells(source) {
  const fragments = [];
  let start = 0;
  while (start < source.length) {
    let end = Math.min(source.length, start + 40_000);
    // Keep UTF-16 pairs together when splitting long JSON into literal cells.
    if (end < source.length && /[\uD800-\uDBFF]/.test(source[end - 1])) end--;
    fragments.push(source.slice(start, end));
    start = end;
  }
  return fragments;
}

function legacyRowValues(submission, fields) {
  const fragments = splitCells(JSON.stringify(fields));
  const preview = (value, limit) => String(value ?? "").slice(0, limit);
  return [submission.id, submission.created_at, preview(fields.name, 200), preview(fields.email, 320),
    preview(fields.message, 5000), ...Array.from({ length: 4 }, (_, index) => fragments[index] ?? "")];
}

function literalFieldCells(fields) {
  return new Map(Object.entries(fields).map(([name, value]) => [name,
    typeof value === "string" || Array.isArray(value) ? splitCells(Array.isArray(value) ? JSON.stringify(value) : value) : [value],
  ]));
}

function extendColumns(columns, fields, sourceHeaders = baseHeaders) {
  const known = new Map(sourceHeaders.filter(label => !baseHeaders.includes(label)).map(label => [label, 1]));
  for (const [name, index] of columns) known.set(name, Math.max(known.get(name) ?? 0, index + 1));
  const additional = [];
  for (const [name, cells] of fields) {
    for (let index = known.get(name) ?? 0; index < Math.max(cells.length, 1); index++) additional.push([name, index]);
  }
  return additional.length ? [...columns, ...additional] : columns;
}

function sheetColumns(columns, sourceHeaders = baseHeaders) {
  const headers = [...sourceHeaders, ...baseHeaders.filter(label => !sourceHeaders.includes(label))];
  const taken = new Set(headers);
  const mapped = headers.map(label => baseHeaders.includes(label) ? { label } : { label, name: label, part: 0 });
  for (const [name, part] of columns) {
    let label = part ? `${name} (part ${part + 1})` : name;
    while (taken.has(label)) label = "Field: " + label;
    taken.add(label);
    mapped.push({ label, name, part });
  }
  return mapped;
}

function existingTable(values) {
  const occupied = values.findLastIndex(row => row.some(hasCellValue));
  if (occupied === -1) return { nextRow: 1 };
  const firstRow = values[0];
  const headers = firstRow.slice(0, firstRow.findLastIndex(hasCellValue) + 1);
  if (!headers.length || new Set(headers).size !== headers.length || headers.some(label =>
    typeof label !== "string" || !label || label !== label.trim() || label.startsWith("=")) ||
    values.some(row => row.slice(headers.length).some(hasCellValue))) {
    throw new HttpError(409, "Use an empty tab or put unique plain-text headers in row 1 with all data under those headers.");
  }
  if (headers.length + baseHeaders.filter(label => !headers.includes(label)).length > maxSheetColumns) {
    throw new HttpError(409, "This tab needs space for the submission ID and received time. Choose another tab.");
  }
  return { sourceHeaders: headers, nextRow: occupied + 1 };
}

function managedMetadataId(sheetId) {
  // A stable provider ID makes claiming the same tab from two forms mutually exclusive.
  const hash = Buffer.from(digest(`${managedSheetKey}:${sheetId}`), "base64url");
  return hash.readUInt32BE(0) % 0x7fffffff + 1;
}

const managedForm = formId => "form:" + formId;

function isConnectedTab(connection, spreadsheetId, sheetId) {
  return connection?.spreadsheet_id === spreadsheetId && connection.sheet_id === sheetId;
}

export function createGoogleSheets(config, store, fetchGoogle = fetch, formIntegrations) {
  const { db, pack, unpack, transaction } = store;
  const redirectUri = config.origin + "/api/google-sheets/callback";
  const enabled = Boolean(config.googleSheets);
  const pickerAvailable = Boolean(config.googleSheetsPicker);
  const reserveRow = db.prepare(`
    UPDATE google_sheets_connections SET next_row = next_row + 1
    WHERE form_id = ? AND id = ? AND status = 'active' RETURNING id, credentials, next_row - 1 AS row
  `);

  async function readBoundedJson(response, maxBytes) {
    if (!response.body) return null;
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new HttpError(409, "This tab is too large to check safely. Choose a smaller tab or create a new one.");
      }
      chunks.push(chunk.value);
    }
    try { return JSON.parse(Buffer.concat(chunks, size).toString()); }
    catch { return null; }
  }

  async function request(url, options = {}, maxBytes) {
    const response = await fetchGoogle(url, { ...options, redirect: "error", signal: AbortSignal.timeout(8000) });
    const body = maxBytes && response.ok ? await readBoundedJson(response, maxBytes) : await response.json().catch(() => null);
    if (!response.ok) throw new GoogleError(response.status, body?.error?.errors?.[0]?.reason ?? body?.error);
    if (!body) throw new GoogleError(502);
    return body;
  }

  function token(parameters) {
    return request(oauthToken, {
      method: "POST",
      body: new URLSearchParams({
        client_id: config.GOOGLE_SHEETS_CLIENT_ID, client_secret: config.GOOGLE_SHEETS_CLIENT_SECRET,
        ...parameters,
      }),
    });
  }

  function credentials(result, priorRefreshToken) {
    const { access_token: accessToken, refresh_token: refreshToken = priorRefreshToken, expires_in: interval } = result;
    if (typeof accessToken !== "string" || typeof refreshToken !== "string" || !accessToken || !refreshToken
      || !Number.isFinite(interval) || interval <= 0) throw new GoogleError(502);
    return { accessToken, refreshToken, expiresAt: Date.now() + interval * 1000 };
  }

  function sheetsRequest(accessToken, path = "", body, maxBytes) {
    const options = { headers: { Authorization: "Bearer " + accessToken } };
    if (body !== undefined) {
      options.method = "POST";
      options.headers["Content-Type"] = "application/json";
      options.body = JSON.stringify(body);
    }
    return request(spreadsheets + path, options, maxBytes);
  }

  async function writeRows(accessToken, spreadsheetId, sheetId, rows) {
    const result = await sheetsRequest(accessToken, "/" + spreadsheetId + "/values:batchUpdateByDataFilter", {
      valueInputOption: "RAW",
      data: rows.map(([row, values, column = 0]) => ({
        dataFilter: { gridRange: { sheetId, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: column, endColumnIndex: column + values.length } },
        majorDimension: "ROWS",
        values: [values],
      })),
    });
    if (result.totalUpdatedRows !== rows.length) throw new GoogleError(502);
  }

  function readGrid(accessToken, spreadsheetId) {
    return sheetsRequest(accessToken, "/" + spreadsheetId + "?fields=sheets(properties(sheetId,title,gridProperties(rowCount,columnCount)))");
  }

  async function inspectTabs(accessToken, spreadsheetId) {
    const result = await sheetsRequest(accessToken, "/" + spreadsheetId + "?fields=sheets(properties(sheetId,title,sheetType,gridProperties(rowCount,columnCount)),developerMetadata(metadataId,metadataKey,metadataValue))");
    if (!Array.isArray(result.sheets)) throw new GoogleError(502);
    return result.sheets;
  }

  const managedTab = tab => tab.developerMetadata?.find(metadata => metadata.metadataKey === managedSheetKey);
  const gridTab = tab => (tab.properties?.sheetType ?? "GRID") === "GRID"
    && Number.isSafeInteger(tab.properties?.sheetId) && typeof tab.properties?.title === "string";

  function canSelectTab(tab, formId, stateDigest, locallyKnown) {
    if (!gridTab(tab)) return false;
    const marker = managedTab(tab);
    if (!marker) return true;
    const value = marker.metadataValue;
    return value === managedForm(formId) || value === stateDigest || (locallyKnown && /^[\w-]{43}$/.test(value ?? ""));
  }

  async function readCells(accessToken, spreadsheetId, gridRange) {
    const projections = await sheetsRequest(accessToken, "/" + spreadsheetId + "/values:batchGetByDataFilter", {
      dataFilters: [{ gridRange }],
      valueRenderOption: "FORMULA",
    }, 1_000_000);
    const range = projections.valueRanges?.[0]?.valueRange;
    if (!range || (range.values !== undefined && (!Array.isArray(range.values) || !range.values.every(Array.isArray)))) throw new GoogleError(502);
    return range.values ?? [];
  }

  async function prepareSelectedSheet({ secret, sheetId: newSheetId }, { spreadsheetId, tabName, sheetId: existingSheetId }, { formId, current, stateDigest }) {
    const path = "/" + spreadsheetId;
    const tabs = await inspectTabs(secret.accessToken, spreadsheetId);
    const adopted = existingSheetId !== undefined;
    const sheetId = existingSheetId ?? newSheetId;
    const existing = tabs.find(tab => tab.properties?.sheetId === sheetId);
    const title = adopted ? existing?.properties.title : tabName;
    const gridRows = adopted ? existing?.properties.gridProperties?.rowCount : initialRows;
    const reconnecting = adopted && isConnectedTab(current, spreadsheetId, sheetId);
    const result = { sheetId, title, gridRows, adopted, nextRow: 1, reconnecting, columns: [] };
    const previous = adopted && await db.prepare(`SELECT next_row, column_layout FROM google_sheets_detached_tabs
      WHERE form_id = ? AND spreadsheet_id = ? AND sheet_id = ?`).get(formId, spreadsheetId, sheetId);
    if ((await claimedTabs(formId, spreadsheetId)).has(sheetId)) throw new HttpError(409, "This tab is already managed by another form. Choose another tab.");
    const owner = managedForm(formId);
    let marker;
    const changeRequests = [];

    if (adopted) {
      if (!existing || !gridTab(existing) || !Number.isSafeInteger(gridRows) || gridRows < 1) {
        throw new HttpError(409, "This tab is no longer available. Choose another tab.");
      }
      if (!canSelectTab(existing, formId, stateDigest, reconnecting || previous)) {
        throw new HttpError(409, "This tab is already managed by an integration. Choose another tab.");
      }
      marker = managedTab(existing);
      if (!reconnecting) {
        Object.assign(result, existingTable(await readCells(secret.accessToken, spreadsheetId, { sheetId })));
        if (previous) {
          result.nextRow = Math.max(result.nextRow, previous.next_row);
          const { columns, sourceHeaders = baseHeaders } = unpack(previous.column_layout);
          const headers = result.sourceHeaders;
          if (Array.isArray(columns) && headers?.length >= sourceHeaders.length) {
            const expected = sheetColumns(columns, sourceHeaders);
            if (headers.every((label, index) => label === expected[index]?.label)) {
              result.columns = columns;
              result.sourceHeaders = sourceHeaders;
            }
          }
        }
      }
      if (!reconnecting && !result.sourceHeaders) {
        const count = existing.properties.gridProperties.columnCount;
        if (!Number.isSafeInteger(count) || count < 1) throw new GoogleError(502);
        if (count < baseHeaders.length) changeRequests.push({ appendDimension: { sheetId, dimension: "COLUMNS", length: baseHeaders.length - count } });
      }
    } else if (existing) {
      marker = managedTab(existing);
      if (![owner, stateDigest].includes(marker?.metadataValue) || existing.properties.title !== tabName) {
        throw new HttpError(409, "That tab could not be reused. Start a new spreadsheet selection to try again.");
      }
    } else {
      if (tabs.some(tab => tab.properties?.title?.toLowerCase() === tabName.toLowerCase())) {
        throw new HttpError(409, "A tab with that name already exists. Choose a different tab name.");
      }
      changeRequests.push({ addSheet: { properties: { sheetId, title, gridProperties: { rowCount: initialRows, columnCount: initialColumns, frozenRowCount: 1 } } } });
    }

    if (!reconnecting && !result.sourceHeaders && (adopted || !existing)) {
      changeRequests.push({ updateCells: {
        start: { sheetId, rowIndex: 0, columnIndex: 0 }, fields: "userEnteredValue",
        rows: [{ values: baseHeaders.map(stringValue => ({ userEnteredValue: { stringValue } })) }],
      } });
    }
    if (!marker) {
      changeRequests.push({ createDeveloperMetadata: { developerMetadata: {
        metadataId: managedMetadataId(sheetId), metadataKey: managedSheetKey, metadataValue: owner, location: { sheetId }, visibility: "PROJECT",
      } } });
    } else if (marker.metadataValue !== owner) {
      if (!Number.isSafeInteger(marker.metadataId)) throw new GoogleError(502);
      changeRequests.push({ updateDeveloperMetadata: {
        dataFilters: [{ developerMetadataLookup: { metadataId: marker.metadataId, metadataKey: managedSheetKey, metadataValue: marker.metadataValue } }],
        developerMetadata: { metadataValue: owner }, fields: "metadataValue",
      } });
    }
    if (!changeRequests.length) return result;
    if (!await stillAuthorized(stateDigest)) throw new HttpError(409, "Google authorization expired. Start again from the integration settings.");
    const changed = await sheetsRequest(secret.accessToken, path + ":batchUpdate", { requests: changeRequests });
    if (marker && marker.metadataValue !== owner) {
      const updates = changed.replies?.at(-1)?.updateDeveloperMetadata?.developerMetadata;
      if (!updates?.some(item => item.metadataId === marker.metadataId && item.metadataValue === owner)) {
        throw new HttpError(409, "The Google tab changed. Refresh the selection and try again.");
      }
    }
    return result;
  }

  async function findForm(req, formId) {
    if (req.query.workspace !== undefined && req.query.workspace !== req.actor.workspace) {
      throw new HttpError(409, "The active workspace changed. Reload the page to continue.");
    }
    const form = await db.prepare("SELECT id, name FROM forms WHERE id = ? AND workspace = ?").get(formId, req.actor.workspace);
    if (!form) throw new HttpError(404, "Form not found.");
    return form;
  }

  async function linked(formId) {
    return await db.prepare("SELECT * FROM google_sheets_connections WHERE form_id = ?").get(formId);
  }

  async function claimedTabs(formId, spreadsheetId) {
    const rows = await db.prepare(`
      SELECT sheet_id FROM google_sheets_connections WHERE spreadsheet_id = ? AND form_id <> ?
      UNION SELECT sheet_id FROM google_sheets_detached_tabs WHERE spreadsheet_id = ? AND form_id <> ?
    `).all(spreadsheetId, formId, spreadsheetId, formId);
    return new Set(rows.map(row => row.sheet_id));
  }

  async function rememberTab(connection) {
    if (!connection) return;
    const { columns, sourceHeaders } = unpack(connection.credentials);
    // Retain the reservation even if the corresponding Google write is still in flight.
    await db.prepare(`
      INSERT INTO google_sheets_detached_tabs (form_id, spreadsheet_id, sheet_id, next_row, column_layout)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (form_id, spreadsheet_id, sheet_id) DO UPDATE SET
        next_row = CASE WHEN excluded.next_row > google_sheets_detached_tabs.next_row
          THEN excluded.next_row ELSE google_sheets_detached_tabs.next_row END,
        column_layout = excluded.column_layout
    `).run(connection.form_id, connection.spreadsheet_id, connection.sheet_id, connection.next_row, pack({ columns, sourceHeaders }));
  }

  async function stillAuthorized(stateDigest) {
    const actor = await db.prepare(`
      SELECT forms.name, forms.workspace, sessions.user_id AS id, workspaces.plan, memberships.role
      FROM google_sheets_oauth_states AS states
      JOIN sessions ON sessions.digest = states.session_digest
      JOIN forms ON forms.id = states.form_id
      JOIN workspaces ON workspaces.id = forms.workspace
      JOIN memberships ON memberships.workspace = forms.workspace AND memberships.user_id = sessions.user_id
      WHERE states.state_digest = ? AND states.expires_at > ? AND sessions.expires_at > ?
        AND sessions.workspace = forms.workspace AND workspaces.plan <> 'free' AND memberships.active = 1
    `).get(stateDigest, Date.now(), Date.now());
    return actor && await canManageWorkspaceForms(db, actor) ? actor : null;
  }

  function assertPicker(req) {
    if (!pickerAvailable) throw new HttpError(503, "Google spreadsheet selection is unavailable on this deployment.");
    if (req.actor.plan === "free") throw new HttpError(403, "Google Sheets requires a paid plan.");
  }

  async function selectionState(formId, sessionDigest) {
    return await db.prepare(`
      SELECT * FROM google_sheets_oauth_states
      WHERE form_id = ? AND session_digest = ? AND claimed = ? AND expires_at > ?
    `).get(formId, sessionDigest, choosing, Date.now());
  }

  async function activeConnection(connectionId) {
    const connection = await db.prepare(`
      SELECT connections.* FROM google_sheets_connections AS connections
      JOIN forms ON forms.id = connections.form_id JOIN workspaces ON workspaces.id = forms.workspace
      WHERE connections.id = ? AND connections.status = 'active' AND workspaces.plan <> 'free'
    `).get(connectionId);
    return connection && await formIntegrations.canSendSheet(connection.form_id, connectionId) ? connection : null;
  }

  async function uiState(row, actor, formId) {
    const { plan } = actor;
    const pending = !row && enabled && await db.prepare("SELECT 1 FROM google_sheets_oauth_states WHERE form_id = ? AND expires_at > ?")
      .get(formId, Date.now());
    return {
      configured: enabled,
      available: enabled && plan !== "free",
      ...(pickerAvailable && { pickerAvailable: true, selectionPending: Boolean(await selectionState(formId, actor.digest)) }),
      ...(pending && { pending: true }),
      connection: row ? {
        url: "https://docs.google.com/spreadsheets/d/" + row.spreadsheet_id + "/edit#gid=" + row.sheet_id,
        tabName: row.sheet_title,
        status: row.status,
        connectedAt: row.created_at,
        lastDeliveredAt: row.last_delivered_at,
      } : null,
    };
  }

  function createRouter(auth, dispatch) {
    const router = Router();
    const { protectMutation, requireSession, requireFormManager, readSession } = auth;
    const route = "/forms/:id/google-sheets";

    router.get(route, requireSession, requireFormManager, async (req, res) => {
      const form = await findForm(req, req.params.id);
      res.json(await uiState(await linked(form.id), req.actor, form.id));
    });

    router.post(route + "/tests", protectMutation, requireSession, requireFormManager, async (req, res) => {
      const form = await findForm(req, req.params.id);
      if (!enabled) throw new HttpError(503, "Google Sheets is not configured for this deployment.");
      if (req.actor.plan === "free") throw new HttpError(403, "Google Sheets requires a paid plan.");
      await consume(db, "google-sheets-test:" + req.actor.workspace, 5, 60_000);
      const testId = await transaction(async () => {
        const link = await linked(form.id);
        if (!link || !await activeConnection(link.id)) throw new HttpError(409, "Connect or resume Google Sheets before sending a test.");
        const row = await reserveRow.get(form.id, link.id);
        if (!row) throw new HttpError(409, "The Google Sheets connection changed. Reopen the integration and try again.");
        return await dispatch.enqueue("google-sheets", {
          connectionId: row.id, row: row.row,
          test: { formId: form.id, destinationId: row.id, sampleId: "forms4web-test-" + id(), createdAt: nowIso() },
        }, { expiresIn: testLifetime });
      });
      dispatch.kick();
      res.status(202).json({ id: testId, status: "queued" });
    });

    router.get(route + "/tests/:testId", requireSession, requireFormManager, async (req, res) => {
      const form = await findForm(req, req.params.id);
      const { testId } = req.params;
      const row = await db.prepare(`SELECT payload, status, expires_at FROM dispatch_jobs
        WHERE id = ? AND kind = 'google-sheets' AND submission_id IS NULL`).get(testId);
      if (!row || unpack(row.payload).test?.formId !== form.id) throw new HttpError(404, "Google Sheets test not found.");
      const status = row.status === "queued" && row.expires_at <= Date.now() ? "failed" : row.status;
      res.json({ id: testId, status });
    });

    router.patch(route, protectMutation, requireSession, requireFormManager, async (req, res) => {
      const form = await findForm(req, req.params.id);
      const { enabled: deliveryEnabled } = parse(deliverySchema, req.body);
      if (deliveryEnabled && !enabled) throw new HttpError(503, "Google Sheets is not configured for this deployment.");
      if (deliveryEnabled && req.actor.plan === "free") throw new HttpError(403, "Google Sheets requires a paid plan.");
      const status = deliveryEnabled ? "active" : "paused";
      // Invalidate previously reserved delivery jobs, including after an immediate resume.
      const connection = await db.prepare(`
        UPDATE google_sheets_connections
        SET id = CASE WHEN status = 'active' AND ? = 'paused' THEN ? ELSE id END, status = ?
        WHERE form_id = ? AND status IN ('active', 'paused') RETURNING *
      `).get(status, id(), status, form.id);
      if (!connection) {
        if (await linked(form.id)) throw new HttpError(409, "Reconnect Google Sheets before changing delivery.");
        throw new HttpError(404, "This form has no connected spreadsheet.");
      }
      res.json(await uiState(connection, req.actor, form.id));
    });

    router.post(route + "/authorize", protectMutation, requireSession, requireFormManager, async (req, res) => {
      const form = await findForm(req, req.params.id);
      const { destination } = parse(authorizeSchema, req.body ?? {});
      if (!enabled) throw new HttpError(503, "Google Sheets is not configured for this deployment.");
      if (req.actor.plan === "free") throw new HttpError(403, "Google Sheets requires a paid plan.");
      if (destination === "existing") assertPicker(req);
      await consume(db, "google-sheets-authorize:" + req.actor.id, 12, 60 * 60_000);
      const state = randomToken();
      const verifier = randomToken();
      await transaction(async () => {
        await formIntegrations.canConnectSheet(form.id);
        const existing = await linked(form.id);
        if (destination === "new" && existing && existing.status !== "needs_reconnect") throw new HttpError(409, "This form already has a connected spreadsheet.");
        const pending = await db.prepare("SELECT claimed, expires_at FROM google_sheets_oauth_states WHERE form_id = ?").get(form.id);
        if (pending && [1, savingSelection].includes(pending.claimed) && pending.expires_at > Date.now()) throw new HttpError(409, "The Google connection is already being completed.");
        await db.prepare("DELETE FROM google_sheets_oauth_states WHERE form_id = ?").run(form.id);
        await db.prepare(`
          INSERT INTO google_sheets_oauth_states (state_digest, form_id, session_digest, verifier, expires_at)
          VALUES (?, ?, ?, ?, ?)
        `).run(digest(state), form.id, req.actor.digest, pack({ verifier, destination }), Date.now() + stateLifetime);
      });
      const url = new URL(oauthAuthorization);
      url.search = new URLSearchParams({
        client_id: config.GOOGLE_SHEETS_CLIENT_ID, redirect_uri: redirectUri, response_type: "code",
        scope: driveFileScope, access_type: "offline", prompt: "consent", state,
        code_challenge: digest(verifier), code_challenge_method: "S256",
      });
      res.json({ url: url.href });
    });

    router.get("/google-sheets/callback", async (req, res) => {
      res.set("Referrer-Policy", "no-referrer");
      res.vary("Accept");
      const browserReturn = req.accepts(["json", "html"]) === "html";
      const rejectReturn = (status, message) => {
        if (browserReturn) return res.redirect(303, "/app/forms?google-sheets=restart");
        throw new HttpError(status, message);
      };
      const formReturn = (formId, result) => res.redirect(303, `/app/forms/${formId}/integrations?google-sheets=${result}`);
      const actor = await readSession(req);
      if (!actor) return rejectReturn(401, "Sign in to continue.");
      if (!await canManageWorkspaceForms(db, actor)) return rejectReturn(403, "This workspace requires form editing access.");
      const { state, code } = req.query;
      if (!enabled || typeof state !== "string" || !/^[\w-]{43}$/.test(state)) {
        return rejectReturn(400, "This Google connection request is invalid. Restart it from form settings.");
      }
      const stateDigest = digest(state);
      const now = Date.now();
      const flow = await db.prepare(`
        UPDATE google_sheets_oauth_states SET claimed = 1
        WHERE state_digest = ? AND session_digest = ? AND claimed = 0 AND expires_at > ?
          AND form_id IN (SELECT id FROM forms WHERE workspace = ?) RETURNING *
      `).get(stateDigest, actor.digest, now, actor.workspace);
      if (!flow) {
        if (browserReturn) {
          const previous = await db.prepare(`
            SELECT states.form_id, states.expires_at, states.claimed
            FROM google_sheets_oauth_states AS states JOIN forms ON forms.id = states.form_id
            WHERE states.state_digest = ? AND states.session_digest = ? AND forms.workspace = ?
          `).get(stateDigest, actor.digest, actor.workspace);
          if (previous?.expires_at <= now) return formReturn(previous.form_id, "expired");
          if (previous?.claimed === choosing) return formReturn(previous.form_id, "choose");
        }
        return rejectReturn(400, "This Google connection request has expired. Restart it from form settings.");
      }
      const back = result => formReturn(flow.form_id, result);
      let retained = false;
      try {
        if (req.query.error === "access_denied") return back("cancelled");
        if (req.query.error || typeof code !== "string" || !code || code.length > 4096 || !await stillAuthorized(stateDigest)) return back("failed");
        await formIntegrations.canConnectSheet(flow.form_id);
        const saved = unpack(flow.verifier);
        const tokens = await token({ grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: saved.verifier ?? saved });
        if (tokens.scope && !tokens.scope.split(/\s+/).includes(driveFileScope)) return back("failed");
        const secret = credentials(tokens);
        const form = await stillAuthorized(stateDigest);
        if (!form) return back("failed");
        if (saved.destination === "existing") {
          if (!pickerAvailable) return back("failed");
          const selection = { secret, sheetId: randomInt(1, 0x80000000) };
          retained = Boolean((await db.prepare("UPDATE google_sheets_oauth_states SET verifier = ?, claimed = ?, expires_at = ? WHERE state_digest = ?")
            .run(pack(selection), choosing, Date.now() + stateLifetime, stateDigest)).changes);
          return back(retained ? "choose" : "failed");
        }
        const existing = await linked(flow.form_id);
        if (existing) {
          if (existing.status !== "needs_reconnect") return back("failed");
          const details = await readGrid(secret.accessToken, existing.spreadsheet_id);
          if (!details.sheets?.some(sheet => sheet.properties?.sheetId === existing.sheet_id)) return back("failed");
          if (!await stillAuthorized(stateDigest)) return back("failed");
          const updated = await db.prepare("UPDATE google_sheets_connections SET credentials = ?, status = 'active' WHERE id = ? AND credentials = ? AND status = 'needs_reconnect'")
            .run(pack({ ...unpack(existing.credentials), ...secret }), existing.id, existing.credentials);
          return back(updated.changes ? "connected" : "failed");
        }
        const spreadsheet = await sheetsRequest(secret.accessToken, "?fields=spreadsheetId", {
          properties: { title: "Forms4Web - " + cleanInline(form.name) },
          sheets: [{ properties: { sheetId: defaultSheetId, title: "Submissions", gridProperties: { rowCount: initialRows, columnCount: initialColumns, frozenRowCount: 1 } } }],
        });
        if (typeof spreadsheet.spreadsheetId !== "string" || !spreadsheetIdPattern.test(spreadsheet.spreadsheetId) || !await stillAuthorized(stateDigest)) return back("failed");
        await writeRows(secret.accessToken, spreadsheet.spreadsheetId, defaultSheetId, [[0, baseHeaders]]);
        const connected = await transaction(async () => {
          if (!await stillAuthorized(stateDigest)) return false;
          await formIntegrations.canConnectSheet(flow.form_id);
          await db.prepare(`
            INSERT INTO google_sheets_connections (id, form_id, spreadsheet_id, credentials, created_at, next_row, grid_rows)
            VALUES (?, ?, ?, ?, ?, 1, ?)
          `).run(id(), flow.form_id, spreadsheet.spreadsheetId, pack({ ...secret, columns: [] }), nowIso(), initialRows);
          return true;
        });
        return back(connected ? "connected" : "failed");
      } catch {
        return back("failed");
      } finally {
        if (!retained) await db.prepare("DELETE FROM google_sheets_oauth_states WHERE state_digest = ?").run(stateDigest);
      }
    });

    router.post(route + "/picker-token", protectMutation, requireSession, requireFormManager, async (req, res) => {
      const form = await findForm(req, req.params.id);
      assertPicker(req);
      const flow = await selectionState(form.id, req.actor.digest);
      if (!flow) throw new HttpError(409, "Your spreadsheet selection expired. Start a new connection to continue.");
      const { secret } = unpack(flow.verifier);
      if (secret.expiresAt <= Date.now()) throw new HttpError(409, "Google authorization expired. Start a new connection to continue.");
      res.json({ accessToken: secret.accessToken, developerKey: config.GOOGLE_SHEETS_PICKER_KEY, appId: config.GOOGLE_SHEETS_PICKER_APP_ID });
    });

    router.post(route + "/picker-tabs", protectMutation, requireSession, requireFormManager, async (req, res) => {
      const form = await findForm(req, req.params.id);
      assertPicker(req);
      const { spreadsheetId } = parse(fileSchema, req.body);
      const flow = await selectionState(form.id, req.actor.digest);
      if (!flow) throw new HttpError(409, "Your spreadsheet selection expired. Start a new connection to continue.");
      await consume(db, "google-sheets-tabs:" + req.actor.id, 40, 60 * 60_000);
      const { secret } = unpack(flow.verifier);
      if (secret.expiresAt <= Date.now()) throw new HttpError(409, "Google authorization expired. Start a new connection to continue.");
      try {
        const tabs = await inspectTabs(secret.accessToken, spreadsheetId);
        const current = await linked(form.id);
        const blocked = await claimedTabs(form.id, spreadsheetId);
        const previous = await db.prepare("SELECT sheet_id FROM google_sheets_detached_tabs WHERE form_id = ? AND spreadsheet_id = ?")
          .all(form.id, spreadsheetId);
        const known = new Set(previous.map(row => row.sheet_id));
        if (current?.spreadsheet_id === spreadsheetId) known.add(current.sheet_id);
        res.json({ tabs: tabs.filter(tab => canSelectTab(tab, form.id, flow.state_digest, known.has(tab.properties?.sheetId))
          && !blocked.has(tab.properties.sheetId))
          .map(tab => ({ sheetId: tab.properties.sheetId, title: tab.properties.title,
            ...(isConnectedTab(current, spreadsheetId, tab.properties.sheetId) && { current: true }),
          })) });
      } catch (error) {
        if (unlinkRequired(error)) throw new HttpError(403, "Choose a spreadsheet you can edit from the same Google account.");
        throw new HttpError(502, "Google Sheets could not load the available tabs. Try again.");
      }
    });

    router.post(route + "/selection", protectMutation, requireSession, requireFormManager, async (req, res) => {
      const form = await findForm(req, req.params.id);
      assertPicker(req);
      const destination = parse(selectSchema, req.body);
      await consume(db, "google-sheets-select:" + req.actor.id, 24, 60 * 60_000);
      const flow = await transaction(async () => {
        await formIntegrations.canConnectSheet(form.id);
        return await db.prepare(`
          UPDATE google_sheets_oauth_states SET claimed = ?
          WHERE form_id = ? AND session_digest = ? AND claimed = ? AND expires_at > ? RETURNING *
        `).get(savingSelection, form.id, req.actor.digest, choosing, Date.now());
      });
      if (!flow) throw new HttpError(409, "Your spreadsheet selection expired or is already being saved.");
      try {
        const selection = unpack(flow.verifier);
        if (selection.secret.expiresAt <= Date.now()) throw new HttpError(409, "Google authorization expired. Start a new connection to continue.");
        const original = await linked(form.id);
        const target = await prepareSelectedSheet(selection, destination, { formId: form.id, current: original, stateDigest: flow.state_digest });
        const connection = await transaction(async () => {
          if (!await stillAuthorized(flow.state_digest)) throw new HttpError(409, "Google authorization ended before this destination could be saved.");
          await formIntegrations.canConnectSheet(form.id);
          if ((await claimedTabs(form.id, destination.spreadsheetId)).has(target.sheetId)) {
            throw new HttpError(409, "This tab is already managed by another form. Choose another tab.");
          }
          const current = await linked(form.id);
          if (current?.id !== original?.id) throw new HttpError(409, "The connected tab changed. Start a new spreadsheet selection.");
          const status = current?.status === "paused" ? "paused" : "active";
          if (target.reconnecting) {
            await db.prepare("UPDATE google_sheets_connections SET credentials = ?, status = ?, sheet_title = ? WHERE id = ?")
              .run(pack({ ...unpack(current.credentials), ...selection.secret }), status, target.title, current.id);
          } else {
            const removed = await db.prepare("DELETE FROM google_sheets_connections WHERE form_id = ? RETURNING *").get(form.id);
            await rememberTab(removed);
            await db.prepare(`
              INSERT INTO google_sheets_connections (id, form_id, spreadsheet_id, credentials, created_at, next_row, grid_rows, sheet_id, sheet_title, status)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(id(), form.id, destination.spreadsheetId, pack({
              ...selection.secret, columns: target.columns, adopted: target.adopted, sourceHeaders: target.sourceHeaders,
            }), nowIso(), target.nextRow, target.gridRows, target.sheetId, target.title, status);
            await db.prepare("DELETE FROM google_sheets_detached_tabs WHERE form_id = ? AND spreadsheet_id = ? AND sheet_id = ?")
              .run(form.id, destination.spreadsheetId, target.sheetId);
          }
          await db.prepare("DELETE FROM google_sheets_oauth_states WHERE state_digest = ?").run(flow.state_digest);
          return await linked(form.id);
        });
        res.json(await uiState(connection, req.actor, form.id));
      } catch (error) {
        await db.prepare("UPDATE google_sheets_oauth_states SET claimed = ? WHERE state_digest = ? AND claimed = ?")
          .run(choosing, flow.state_digest, savingSelection);
        if (error instanceof HttpError) throw error;
        if (unlinkRequired(error)) throw new HttpError(403, "Choose a spreadsheet you can edit from the same Google account.");
        throw new HttpError(502, "Google Sheets could not save this tab. Try again.");
      }
    });

    router.delete(route + "/selection", protectMutation, requireSession, requireFormManager, async (req, res) => {
      const form = await findForm(req, req.params.id);
      await db.prepare(`DELETE FROM google_sheets_oauth_states WHERE form_id = ? AND session_digest = ? AND claimed = ?`)
        .run(form.id, req.actor.digest, choosing);
      res.json({ ok: true });
    });

    router.delete(route, protectMutation, requireSession, requireFormManager, async (req, res) => {
      const form = await findForm(req, req.params.id);
      await transaction(async () => {
        await db.prepare("DELETE FROM google_sheets_oauth_states WHERE form_id = ?").run(form.id);
        const removed = await db.prepare("DELETE FROM google_sheets_connections WHERE form_id = ? RETURNING *").get(form.id);
        await rememberTab(removed);
      });
      res.json(await uiState(null, req.actor, form.id));
    });

    return router;
  }

  async function schedule(formId, connectionId, submissionId, enqueue) {
    if (!enabled) return;
    const row = await reserveRow.get(formId, connectionId);
    if (!row) return;
    const secret = unpack(row.credentials);
    const job = { connectionId: row.id, row: row.row };
    if (Array.isArray(secret.columns)) {
      const submission = await db.prepare("SELECT fields FROM submissions WHERE id = ? AND form_id = ?").get(submissionId, formId);
      if (!submission) return;
      const columns = extendColumns(secret.columns, literalFieldCells(unpack(submission.fields)), secret.sourceHeaders);
      const sourceHeaders = secret.sourceHeaders ?? baseHeaders;
      const width = sourceHeaders.length + baseHeaders.filter(label => !sourceHeaders.includes(label)).length + columns.length;
      if (width > maxSheetColumns) job.exceedsColumns = true;
      else if (columns !== secret.columns) {
        // The row reservation locks the same connection for all column assignments.
        await db.prepare("UPDATE google_sheets_connections SET credentials = ? WHERE id = ?")
          .run(pack({ ...secret, columns }), row.id);
      }
    }
    await enqueue("google-sheets", job, { submissionId });
  }

  async function refresh(connection) {
    const previous = unpack(connection.credentials);
    const tokenChanged = next => next.expiresAt !== previous.expiresAt
      || next.accessToken !== previous.accessToken || next.refreshToken !== previous.refreshToken;
    const starting = await activeConnection(connection.id);
    if (!starting) return null;
    const current = unpack(starting.credentials);
    if (tokenChanged(current)) return current;
    let result;
    try {
      result = await token({ grant_type: "refresh_token", refresh_token: previous.refreshToken });
    } catch (error) {
      const latest = await activeConnection(connection.id);
      if (latest) {
        const concurrentRefresh = unpack(latest.credentials);
        if (tokenChanged(concurrentRefresh)) return concurrentRefresh;
      }
      throw error;
    }
    const updated = credentials(result, previous.refreshToken);
    for (let attempt = 0; attempt < 5; attempt++) {
      const latest = await activeConnection(connection.id);
      if (!latest) return null;
      const state = unpack(latest.credentials);
      if (tokenChanged(state)) return state;
      const merged = { ...state, ...updated };
      const saved = await db.prepare("UPDATE google_sheets_connections SET credentials = ? WHERE id = ? AND credentials = ?")
        .run(pack(merged), connection.id, latest.credentials);
      if (saved.changes) return merged;
    }
    throw new GoogleError(502);
  }

  async function ensureGrid(accessToken, connection, row, width, isActive) {
    if (!await isActive()) return false;
    if (width === null && row < connection.grid_rows) return true;
    const result = await readGrid(accessToken, connection.spreadsheet_id);
    if (!await isActive() || !await activeConnection(connection.id)) return false;
    const sheetId = connection.sheet_id;
    const properties = result.sheets?.find(entry => entry.properties?.sheetId === sheetId)?.properties?.gridProperties;
    if (!properties || !Number.isInteger(properties.rowCount)) throw new GoogleError(404);
    const size = row < properties.rowCount ? properties.rowCount : Math.ceil((row + 1) / initialRows) * initialRows;
    const requests = [];
    if (size > properties.rowCount) {
      requests.push({ appendDimension: { sheetId, dimension: "ROWS", length: size - properties.rowCount } });
    }
    if (width !== null && !Number.isInteger(properties.columnCount)) throw new GoogleError(502);
    if (width > properties.columnCount) {
      requests.push({ appendDimension: { sheetId, dimension: "COLUMNS", length: width - properties.columnCount } });
    }
    if (requests.length) await sheetsRequest(accessToken, "/" + connection.spreadsheet_id + ":batchUpdate", { requests });
    await db.prepare("UPDATE google_sheets_connections SET grid_rows = ? WHERE id = ? AND grid_rows < ?").run(size, connection.id, size);
    return true;
  }

  async function deliver(job, submissionId, isActive) {
    if (!enabled || !await isActive()) return "skipped";
    let connection = await activeConnection(job.connectionId);
    if (!connection) return "skipped";
    if (job.exceedsColumns) return "failed";
    const sample = submissionId === null && job.test?.formId === connection.form_id;
    const submission = sample
      ? { id: job.test.sampleId, created_at: job.test.createdAt }
      : await db.prepare("SELECT id, fields, created_at FROM submissions WHERE id = ? AND form_id = ?").get(submissionId, connection.form_id);
    if (!submission) return "skipped";
    const fields = sample ? testFields : unpack(submission.fields);

    async function write(secret) {
      if (!secret || !await isActive()) return "skipped";
      const latest = await activeConnection(connection.id);
      if (!latest) return "skipped";
      const { columns, adopted, sourceHeaders = baseHeaders } = unpack(latest.credentials);
      const mapped = Array.isArray(columns);
      let rows;
      let expected;
      let record;
      if (mapped) {
        const cells = literalFieldCells(fields);
        const layout = sheetColumns(columns, sourceHeaders);
        expected = layout.map(({ label }) => label);
        record = layout.map(({ label, name, part }) => {
          if (name !== undefined) return cells.get(name)?.[part] ?? "";
          return label === baseHeaders[0] ? submission.id : submission.created_at;
        });
        rows = [[0, expected], [job.row, record]];
      } else {
        record = legacyRowValues(submission, fields);
        rows = [[job.row, record]];
      }
      if ((adopted || sample) && mapped) {
        const [existingHeader = []] = await readCells(secret.accessToken, latest.spreadsheet_id, {
          sheetId: latest.sheet_id, startRowIndex: 0, endRowIndex: 1,
        });
        const width = existingHeader.findLastIndex(hasCellValue) + 1;
        if (width < sourceHeaders.length ||
          existingHeader.slice(0, Math.min(width, expected.length)).some((value, index) => value !== expected[index])) return "failed";
        if (width > expected.length) {
          const current = await activeConnection(connection.id);
          if (!current) return "skipped";
          // Another submission may have added schema columns while this job was reading the sheet.
          if (unpack(current.credentials).columns?.length > columns.length) throw new GoogleError(409);
          return "failed";
        }
        if (width === expected.length) rows.shift();
        else rows[0] = [0, expected.slice(width), width];
      }
      const ready = await ensureGrid(secret.accessToken, latest, job.row, expected?.length ?? null, isActive);
      if (!ready || !await isActive() || !await activeConnection(connection.id)) return "skipped";
      if ((adopted && mapped) || sample) {
        const [current] = await readCells(secret.accessToken, latest.spreadsheet_id, {
          sheetId: latest.sheet_id, startRowIndex: job.row, endRowIndex: job.row + 1,
        });
        if (current?.some(hasCellValue)) {
          const idColumn = mapped ? expected.indexOf(baseHeaders[0]) : 0;
          const matches = current[idColumn] === submission.id &&
            record.every((value, index) => (current[index] ?? "") === value) && !current.slice(record.length).some(hasCellValue);
          if (!matches) return "failed";
          // The previous provider call completed. Keep the supplied sheet row intact on retry.
          rows.length = 0;
        }
        if (!await isActive() || !await activeConnection(connection.id)) return "skipped";
      }
      if (rows.length) await writeRows(secret.accessToken, latest.spreadsheet_id, latest.sheet_id, rows);
      if (!sample) await db.prepare("UPDATE google_sheets_connections SET last_delivered_at = ? WHERE id = ?").run(nowIso(), connection.id);
      return "delivered";
    }

    try {
      const current = unpack(connection.credentials);
      if (current.expiresAt <= Date.now() + 60_000) {
        const updated = await refresh(connection);
        connection = await activeConnection(job.connectionId);
        return connection ? await write(updated) : "skipped";
      }
      try {
        return await write(current);
      } catch (error) {
        if (!(error instanceof GoogleError) || error.status !== 401) throw error;
        if (!await isActive() || !await activeConnection(connection.id)) return "skipped";
        const updated = await refresh(connection);
        connection = await activeConnection(job.connectionId);
        return connection ? await write(updated) : "skipped";
      }
    } catch (error) {
      if (!unlinkRequired(error)) throw error;
      if (connection) await db.prepare("UPDATE google_sheets_connections SET status = 'needs_reconnect' WHERE id = ? AND credentials = ?")
        .run(connection.id, connection.credentials);
      return "failed";
    }
  }

  return { createRouter, schedule, deliver };
}
