import sanitizeHtml from "sanitize-html";
import { htmlEscape, linePairs } from "./primitives.js";

const premiumLayouts = new Set(["modern", "elegant", "compact", "bold", "dark", "custom"]);
export const notificationLayouts = Object.freeze(["plain", "summary", "letter", "minimal", ...premiumLayouts]);
export const notificationHtmlLimit = 12_000;
export const allowsCustomNotification = plan => plan === "pro" || plan === "business";
export const requiresPaidNotificationLayout = layout => premiumLayouts.has(layout);
export const attachmentInboxNotice = "Download the attachments from the submission inbox.";
export const emailFieldPattern = /\{\{\s*([^{}]{1,100}?)\s*\}\}|\{field:([^{}]{1,100}?)\}/g;
const customFieldPattern = /\{\{\s*([^{}]{1,600}?)\s*\}\}|\{field:([^{}]{1,600}?)\}/g;
const htmlFieldEntities = { "&amp;": "&", "&lt;": "<", "&gt;": ">" };

const presetThemes = {
  minimal: {
    surface: "padding:22px 8px;border-top:3px solid #89729f",
    heading: "font-size:22px;font-weight:600",
    field: "border-bottom:1px solid #e4dfe9;padding:8px 0",
    label: "color:#544269;font-size:14px",
  },
  modern: {
    outer: "background:#ede7f7;",
    surface: "background:#ffffff;border-radius:16px;padding:24px",
    heading: "background:#efe9fa;color:#452b69;border-radius:10px;padding:16px 18px;font-size:25px",
    field: "background:#f5f1fa;border-radius:8px;padding:10px 14px;margin-bottom:10px",
    label: "color:#533c72;font-size:14px",
  },
  elegant: {
    outer: "background:#fcf5e8;font-family:Georgia,serif;",
    surface: "background:#fffefd;border:1px solid #ba9b75;padding:26px",
    heading: "font-family:Georgia,serif;font-size:28px;color:#573b2a;border-bottom:1px solid #ba9b75;padding:0 0 14px",
    field: "padding:7px 0 13px",
    label: "font-style:italic;color:#734b36",
    link: "#74432d",
  },
  compact: {
    outer: "font-size:14px;",
    surface: "padding:16px 12px;border:1px solid #ccd5dd;background:#fbfdff",
    heading: "font-size:20px;border-bottom:2px solid #48677b;padding-bottom:8px",
    field: "padding:7px 8px;border-bottom:1px solid #d9e0e7;vertical-align:top;overflow-wrap:anywhere",
    label: "background:#eaf0f5;color:#324c5d;text-align:left;width:34%",
    link: "#2d5975",
    table: true,
  },
  bold: {
    outer: "background:#fff3e3;",
    surface: "background:#fffffc;padding:24px;border:2px solid #be6b28",
    heading: "background:#5d2e43;color:#ffffff;padding:15px 18px;font-size:30px",
    field: "border-left:4px solid #be6b28;background:#fff2e4;padding:9px 12px;margin-bottom:9px",
    label: "color:#633327",
    link: "#7d3526",
  },
  dark: {
    outer: "background:#141327;color:#f6f2ff;color-scheme:dark;",
    surface: "background:#24213b;border-radius:12px;border:1px solid #706292;padding:24px",
    heading: "color:#dfd1ff;font-size:26px;border-bottom:1px solid #706292;padding-bottom:12px",
    field: "background:#302c49;border-radius:7px;padding:10px 12px;margin-bottom:9px",
    label: "color:#dad0f0;font-size:14px",
    link: "#f3c2ff",
  },
};

const colors = /^(?:#(?:[a-f\d]{3}|[a-f\d]{4}|[a-f\d]{6}|[a-f\d]{8})|[a-z]{1,24}|(?:rgb|hsl)a?\([\d.,% /-]{1,40}\))$/i;
const size = /^(?:0|[1-9]\d?px)$/;
const spacing = /^(?:0|[1-9]\d?px)(?: +(?:0|[1-9]\d?px)){0,3}$/;

const safeMarkup = {
  allowedTags: ["a", "b", "blockquote", "br", "caption", "code", "div", "em", "h1", "h2", "h3", "h4",
    "hr", "i", "li", "ol", "p", "pre", "small", "span", "strong", "table", "tbody", "td", "th", "thead", "tr", "u", "ul"],
  allowedAttributes: { "*": ["style"], a: ["href"] },
  allowedStyles: { "*": {
    color: [colors], background: [colors], "background-color": [colors], "border-color": [colors],
    "border-style": [/^(?:solid|dashed|dotted|none)$/], "border-width": [size], "border-radius": [spacing],
    "font-family": [/^[a-z ,"'-]{1,80}$/i], "font-size": [size],
    "font-weight": [/^(?:normal|bold|[1-9]00)$/], "font-style": [/^(?:normal|italic)$/],
    "line-height": [/^[1-3](?:\.\d{1,2})?$/, size],
    "text-align": [/^(?:left|center|right|justify)$/], "text-decoration": [/^(?:none|underline|line-through)$/],
    padding: [spacing], margin: [spacing],
  } },
  allowedSchemes: ["https"],
  allowProtocolRelative: false,
  nestingLimit: 20,
  nonTextTags: ["embed", "iframe", "math", "noembed", "noframes", "noscript", "object", "option", "plaintext", "script",
    "style", "svg", "template", "textarea", "xmp"],
  transformTags: { a: (tagName, { href, style }) => ({ tagName, attribs: { ...safeLink(href), ...(style ? { style } : {}) } }) },
};

function safeLink(href) {
  if (!href || /[{}]/.test(href)) return {};
  try {
    const url = new URL(href);
    if (url.protocol === "https:" && !url.username && !url.password) return { href: url.href };
  } catch {
    return {};
  }
  return {};
}

export function cleanNotificationHtml(source) {
  return sanitizeHtml(source, safeMarkup).trim();
}

function customTemplateParts(source) {
  return cleanNotificationHtml(source).split(/(<[^>]+>)/g);
}

function customFieldName(name) {
  return name.trim().replace(/&(?:amp|lt|gt);/g, entity => htmlFieldEntities[entity]);
}

export function previewFieldNames(text, html) {
  const names = new Set();
  for (const value of text) {
    for (const [, legacy, named] of (value ?? "").matchAll(emailFieldPattern)) names.add((legacy ?? named).trim());
  }
  if (html) {
    for (const [index, part] of customTemplateParts(html).entries()) {
      if (index % 2) continue;
      for (const [, legacy, named] of part.matchAll(customFieldPattern)) names.add(customFieldName(legacy ?? named));
    }
  }
  names.delete("form.name");
  return [...names];
}

function escapedValue(value) {
  return htmlEscape(Array.isArray(value) ? value.join(", ") : value).replace(/\r?\n/g, "<br>");
}

function renderPresetFields(theme, fields) {
  const entries = Object.entries(fields);
  if (theme.table) {
    return `<table style="width:100%;border-collapse:collapse;table-layout:fixed;margin:16px 0"><tbody>${entries.map(([name, value]) =>
      `<tr><th scope="row" style="${theme.field};${theme.label}">${htmlEscape(name)}</th><td style="${theme.field}">${escapedValue(value)}</td></tr>`,
    ).join("")}</tbody></table>`;
  }
  return `<dl style="margin:16px 0">${entries.map(([name, value]) =>
    `<div style="${theme.field};overflow-wrap:anywhere"><dt style="font-weight:bold;${theme.label}">${htmlEscape(name)}</dt><dd style="margin:2px 0 0">${escapedValue(value)}</dd></div>`,
  ).join("")}</dl>`;
}

function renderCustomBody(source, formName, fields) {
  let remaining = 128_000;
  // The sanitized serialization escapes angle brackets in both text and attributes.
  const html = customTemplateParts(source).map((part, index) => {
    if (index % 2) return part;
    return part.replace(customFieldPattern, (_, key, fieldKey) => {
      if (remaining < 0) return "";
      const name = customFieldName(key ?? fieldKey);
      const value = name === "form.name" ? formName : Object.hasOwn(fields, name) ? fields[name] : "";
      const escaped = escapedValue(value);
      remaining -= escaped.length;
      return remaining >= 0 ? escaped : "";
    });
  }).join("");
  return remaining >= 0 ? html : "";
}

function renderLogo(logoUrl, preview) {
  if (!logoUrl) return "";
  if (preview) return '<p style="color:#685775;font-size:14px;margin:0 0 18px">Your logo appears here in the delivered email.</p>';
  return `<img alt="" src="${htmlEscape(logoUrl)}" style="max-width:180px;max-height:70px;margin-bottom:18px">`;
}

export function renderNotification({
  layout, preheader, intro, formName, fields, inboxUrl, notificationHtml, notificationLogoUrl, preview, metadata, attachmentsInInbox,
  attachmentLinks = [],
}, whiteLabel, paidLayoutsAllowed = false) {
  const heading = "New submission for " + formName;
  const inboxLabel = whiteLabel ? "Open the submission" : "Open the submission in Forms4Web";
  const source = Object.fromEntries([
    ["Page address", metadata?.site_url], ["IP address", metadata?.ip_address], ["User agent", metadata?.user_agent],
  ].filter(([, value]) => value));
  const hasSource = Object.keys(source).length > 0;
  const text = [...(preheader ? [preheader, ""] : []), heading, "", ...(intro ? [intro, ""] : []), ...linePairs(fields),
    ...(hasSource ? ["", "Submission source", ...linePairs(source)] : []),
    ...(attachmentsInInbox ? ["", attachmentInboxNotice] : []),
    ...(attachmentLinks.length ? ["", "Attachments", ...attachmentLinks.flatMap(({ name, url }) => [name, url])] : []),
    "", inboxLabel + ". Workspace access is required.", inboxUrl].join("\n");
  if (requiresPaidNotificationLayout(layout) && !paidLayoutsAllowed) return { text };
  const custom = layout === "custom" && notificationHtml
    ? renderCustomBody(notificationHtml, formName, fields) : "";
  const theme = Object.hasOwn(presetThemes, layout) ? presetThemes[layout] : null;
  if (layout !== "summary" && layout !== "letter" && !theme && !custom) return { text };

  const detail = custom || (theme ? renderPresetFields(theme, fields) : layout === "summary"
    ? `<dl style="margin:16px 0">${Object.entries(fields).map(([name, value]) =>
      `<dt style="font-weight:bold;margin:14px 0 2px">${htmlEscape(name)}</dt><dd style="margin:0;overflow-wrap:anywhere">${escapedValue(value)}</dd>`,
    ).join("")}</dl>`
    : `<div style="border-left:2px solid #b5a6bf;padding-left:18px;margin:20px 0">${Object.entries(fields).map(([name, value]) =>
      `<p style="margin:0 0 14px;overflow-wrap:anywhere"><strong>${htmlEscape(name)}</strong><br>${escapedValue(value)}</p>`,
    ).join("")}</div>`);
  const surface = theme ? `max-width:580px;margin:auto;${theme.surface}` : layout === "summary"
    ? "max-width:580px;margin:auto;background:#fffdfb;border:1px solid #d0c3da;border-radius:12px;padding:26px"
    : "max-width:580px;margin:auto;padding:24px 8px";
  const outer = theme ? theme.outer ?? "" : layout === "summary" ? "background:#f5edf8;" : "";
  const headingStyle = theme ? `line-height:1.2;margin:0 0 16px;overflow-wrap:anywhere;${theme.heading}`
    : "font-size:24px;line-height:1.2;margin:0 0 16px;overflow-wrap:anywhere";
  const emailPreview = preheader
    ? `<div aria-hidden="true" style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${htmlEscape(preheader)}</div>`
    : "";
  const sourceHtml = hasSource ? `<h2 style="font-size:16px;margin:20px 0 8px">Submission source</h2><dl>${Object.entries(source).map(([label, value]) =>
    `<dt><strong>${label}</strong></dt><dd style="margin:0 0 8px;overflow-wrap:anywhere">${escapedValue(value)}</dd>`).join("")}</dl>` : "";
  const linkStyle = `color:${theme?.link ?? "#61378a"};text-decoration:underline`;
  const filesHtml = attachmentLinks.length ?
    `<h2 style="font-size:16px;margin:20px 0 8px">Attachments</h2><ul>${attachmentLinks.map(({ name, url }) =>
      `<li style="overflow-wrap:anywhere"><a style="${linkStyle}" href="${htmlEscape(url)}">${htmlEscape(name)}</a></li>`).join("")}</ul>` : "";
  const html = `<!doctype html><html lang="en"><body style="margin:0;color:#281d37;font:16px/1.55 Arial,sans-serif;${outer}padding:20px">
${emailPreview}<main style="${surface}">${custom ? renderLogo(notificationLogoUrl, preview) : `<h1 style="${headingStyle}">${htmlEscape(heading)}</h1>`}
${intro ? `<p style="margin:0 0 16px;overflow-wrap:anywhere">${escapedValue(intro)}</p>` : ""}${detail}${sourceHtml}${attachmentsInInbox ? `<p>${attachmentInboxNotice}</p>` : ""}${filesHtml}
<p style="margin:20px 0 0"><a style="${linkStyle}" href="${htmlEscape(inboxUrl)}">${inboxLabel}</a><br>Workspace access is required.</p></main></body></html>`;
  return { text, html };
}

export function renderAutoresponse({ intro, logoUrl, fields, preview }) {
  const text = [intro, ...(fields ? ["", ...linePairs(fields)] : [])].join("\n");
  if (!logoUrl && !fields) return { text };
  const logo = renderLogo(logoUrl, preview);
  const details = fields ? `<dl>${Object.entries(fields).map(([label, value]) => `<dt><strong>${htmlEscape(label)}</strong></dt><dd>${escapedValue(value)}</dd>`).join("")}</dl>` : "";
  return {
    text,
    html: `<!doctype html><html lang="en"><body style="font:16px/1.55 Arial,sans-serif;color:#281d37;padding:20px"><main style="max-width:580px;margin:auto;overflow-wrap:anywhere">${logo}<p>${escapedValue(intro)}</p>${details}</main></body></html>`,
  };
}
