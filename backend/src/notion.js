import { cleanInline, HttpError } from "./primitives.js";

const api = "https://api.notion.com/v1";
const apiVersion = "2025-09-03";
const maxContentLength = 48_000;
const chunkLength = 1800;

export function normalizeNotionDataSourceId(value) {
  const match = /^([a-f0-9]{8})-?([a-f0-9]{4})-?([a-f0-9]{4})-?([a-f0-9]{4})-?([a-f0-9]{12})$/i.exec(value || "");
  if (!match || ![32, 36].includes(value.length)) throw new HttpError(400, "Enter the data source ID copied from Notion.");
  return match.slice(1).join("-").toLowerCase();
}

const richText = content => ({ type: "text", text: { content } });
const paragraph = content => ({ type: "paragraph", paragraph: { rich_text: [richText(content)] } });

function pageBody({ dataSourceId, titlePropertyId, event }) {
  const test = event.event === "webhook.test";
  const title = test ? "Forms4Web test" : `New submission for ${cleanInline(event.form.name)}`;
  let content = test ? "This page verifies the Forms4Web Notion connection." :
    `Submitted at: ${event.createdAt}\nSubmission ID: ${event.id}`;
  for (const [name, value] of Object.entries(event.fields)) {
    const field = Array.isArray(value) ? value.join("\n") : String(value);
    content += `\n\n${cleanInline(name)}: ${field.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "")}`;
    if (content.length > maxContentLength) {
      content = content.slice(0, maxContentLength) + "…\n\nOpen the submission in Forms4Web for the full response.";
      break;
    }
  }
  const children = [];
  content = content.toWellFormed();
  for (let start = 0; start < content.length;) {
    let end = Math.min(start + chunkLength, content.length);
    if (content.codePointAt(end - 1) > 0xffff) end--;
    children.push(paragraph(content.slice(start, end)));
    start = end;
  }
  return {
    parent: { type: "data_source_id", data_source_id: dataSourceId },
    properties: { [titlePropertyId]: { type: "title", title: [richText(title.slice(0, 200).toWellFormed())] } },
    children,
  };
}

export class NotionRateLimitError extends Error {
  constructor(retryAfter) {
    super("Notion rate limited the request.");
    this.retryAfterMs = /^\d{1,8}$/.test(retryAfter || "") ? Number(retryAfter) * 1000 : 0;
  }
}

export function createNotion(fetcher = fetch) {
  function request(path, token, body) {
    return fetcher(api + path, {
      method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.timeout(8_000),
      headers: { Authorization: `Bearer ${token}`, "Notion-Version": apiVersion, ...(body && { "Content-Type": "application/json" }) },
      ...(body && { body: JSON.stringify(body) }),
    });
  }

  async function validate(token, dataSourceId) {
    let response;
    try {
      response = await request(`/data_sources/${dataSourceId}`, token);
    } catch {
      throw new HttpError(502, "Could not reach Notion. Try again shortly.");
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      if (response.status === 401) throw new HttpError(400, "Notion rejected the connection token.");
      if ([400, 403, 404].includes(response.status)) {
        throw new HttpError(400, "Notion could not find or read this data source. Check its ID and connect the original database to your Notion integration.");
      }
      throw new HttpError(502, "Notion could not verify the data source. Try again shortly.");
    }
    const source = await response.json().catch(() => null);
    const title = Object.values(source?.properties || {}).find(property => property?.type === "title");
    if (source?.object !== "data_source" || source.in_trash || source.archived || typeof title?.id !== "string" || !title.id) {
      throw new HttpError(400, "Choose an active Notion data source with a title property.");
    }
    return title.id;
  }

  async function send(job, canSend, test) {
    const body = pageBody(job);
    if (!await canSend()) return { status: "canceled" };
    let response;
    try {
      response = await request("/pages", job.token, body);
    } catch (error) {
      return { status: "failed", timedOut: error?.name === "TimeoutError" };
    }
    await response.body?.cancel().catch(() => {});
    if (!test && [429, 529].includes(response.status)) throw new NotionRateLimitError(response.headers.get("retry-after"));
    return { status: response.ok ? "delivered" : "failed", httpStatus: response.status };
  }

  return { validate, send };
}
