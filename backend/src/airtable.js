import { HttpError } from "./primitives.js";

const api = "https://api.airtable.com/v0";
const fieldId = /^fld[A-Za-z0-9]{14}$/;
const textLimit = 100_000;
const textTypes = new Set(["singleLineText", "multilineText"]);

export function createAirtable(fetcher = fetch) {
  function request(path, token, body) {
    return fetcher(api + path, {
      method: body ? "PATCH" : "GET", redirect: "error", signal: AbortSignal.timeout(8_000),
      headers: { Authorization: `Bearer ${token}`, ...(body && { "Content-Type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
    });
  }

  async function validate(token, selection) {
    let response;
    try {
      response = await request(`/meta/bases/${selection.baseId}/tables`, token);
    } catch {
      throw new HttpError(502, "Could not reach Airtable. Try again shortly.");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 401) throw new HttpError(400, "Airtable rejected the personal access token.");
      if ([400, 403, 404].includes(response.status)) {
        throw new HttpError(400, "Airtable could not read this base. Check its ID, the token’s schema.bases:read scope, and its access to the base.");
      }
      if (response.status === 429) throw new HttpError(429, "Airtable is rate limiting requests. Try again shortly.");
      throw new HttpError(502, "Airtable could not verify the base. Try again shortly.");
    }
    const schema = await response.json().catch(() => null);
    if (!Array.isArray(schema?.tables)) throw new HttpError(502, "Airtable returned an invalid table schema. Try again shortly.");
    const table = schema.tables.find(item => item?.id === selection.tableId);
    if (!Array.isArray(table?.fields)) throw new HttpError(400, "Choose a table in the selected Airtable base.");
    const fields = table.fields.filter(field => fieldId.test(field?.id));
    const findColumn = column => fields.find(field => field.id === column) ?? fields.find(field => field.name === column);
    const key = findColumn(selection.submissionColumn);
    const payload = findColumn(selection.responseColumn);
    if (key?.type !== "singleLineText") throw new HttpError(400, "The submission ID column must be a single line text field.");
    if (payload?.type !== "multilineText") throw new HttpError(400, "The response JSON column must be a long text field.");
    const used = new Set([key.id, payload.id]);
    const mappings = selection.mappings.map(({ source, column }) => {
      const target = findColumn(column);
      if (!textTypes.has(target?.type)) throw new HttpError(400, "Each mapped Airtable column must be a single line or long text field.");
      if (used.has(target.id)) throw new HttpError(400, "Choose a different Airtable column for each mapping.");
      used.add(target.id);
      return { source, id: target.id, multiline: target.type === "multilineText" };
    });
    return { token, selection, keyColumnId: key.id, payloadColumnId: payload.id, mappings };
  }

  async function send({ token, selection, keyColumnId, payloadColumnId, mappings, event }, canSend, test) {
    const payload = JSON.stringify({
      ...(test && { test: true }),
      form: event.form.name, submissionId: event.id, submittedAt: event.createdAt, fields: event.fields,
    });
    const fields = { [keyColumnId]: event.id, [payloadColumnId]: payload };
    for (const { source, id, multiline } of mappings) {
      if (!Object.hasOwn(event.fields, source)) continue;
      const value = event.fields[source];
      fields[id] = Array.isArray(value) ? value.join(multiline ? "\n" : ", ") : String(value);
    }
    if (Object.values(fields).some(value => value.length > textLimit)) return { status: "failed" };
    if (!await canSend()) return { status: "canceled" };
    let response;
    try {
      response = await request(`/${selection.baseId}/${selection.tableId}`, token, {
        performUpsert: { fieldsToMergeOn: [keyColumnId] }, records: [{ fields }],
      });
    } catch (error) {
      if (!test) throw error;
      return { status: "failed", timedOut: error?.name === "TimeoutError" };
    }
    await response.body?.cancel().catch(() => {});
    if (!test && (response.status === 429 || response.status >= 500)) throw new Error("Airtable delivery can be retried.");
    return { status: response.ok ? "delivered" : "failed", httpStatus: response.status };
  }

  return { validate, send };
}
