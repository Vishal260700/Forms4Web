import { resolve } from "node:path";
import { z } from "zod";
import { capacityEntries } from "./capacity-catalog.js";

export const day = 86_400_000;
export const expiredInvitationRetention = 7 * day;
export const spamHistoryDays = plan => plan === "free" ? 7 : 30;
export const spamHistoryCutoff = (plan, asOf) => new Date(Date.parse(asOf) - spamHistoryDays(plan) * day).toISOString();
export const plans = Object.freeze({
  free: { submissions: 250, teammateSeats: 0, retentionDays: 30, fileBytes: 0, files: 0, attachmentStorageBytes: 0, apiKeys: false, autoresponders: false, notificationRecipients: 1, notificationAddresses: 2 },
  starter: { submissions: 5000, teammateSeats: 0, retentionDays: 90, fileBytes: 0, files: 0, attachmentStorageBytes: 0, apiKeys: false, autoresponders: false, notificationRecipients: 3, notificationAddresses: 5 },
  pro: { submissions: 10000, teammateSeats: 3, retentionDays: 365, fileBytes: 5_000_000, files: 2, attachmentStorageBytes: 5_000_000_000, apiKeys: true, autoresponders: true, notificationRecipients: 5, notificationAddresses: 10 },
  business: { submissions: 20000, teammateSeats: 10, retentionDays: 365, fileBytes: 10_000_000, files: 3, attachmentStorageBytes: 10_000_000_000, apiKeys: true, autoresponders: true, notificationRecipients: 10, notificationAddresses: 20 },
});

const optionalEmail = z.string().email().optional();
const optionalLimit = z.coerce.number().int().nonnegative().optional();
const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  HOST: z.string().default("127.0.0.1"),
  PORT: z.coerce.number().int().min(0).max(65535).default(8787),
  APP_ORIGIN: z.string().url().default("http://127.0.0.1:4173"),
  PUBLIC_ORIGIN: z.string().url().optional(),
  PUBLIC_API_ORIGIN: z.string().url().optional(),
  DATA_PATH: z.string().default("./data/forms4web.sqlite"),
  DATABASE_URL: z.string().url().optional(),
  DATABASE_POOL_SIZE: z.coerce.number().int().min(1).max(50).default(10),
  RUNTIME_ROLE: z.enum(["all", "api", "delivery", "analytics", "cleanup"]).default("all"),
  DELIVERY_LANES: z.string().default("email,sheets,webhook"),
  GLOBAL_ATTACHMENT_STORAGE_BYTES: z.coerce.number().int().min(1).default(20_000_000_000),
  MIN_FREE_STORAGE_BYTES: z.coerce.number().int().min(0).default(1_073_741_824),
  DATA_ENCRYPTION_KEY: z.string().optional(),
  AUTH_SECRET: z.string().optional(),
  COGNITO_USER_POOL_ID: z.string().regex(/^[a-z0-9-]+_[a-zA-Z0-9]+$/).optional(),
  INVITATION_REPLY_TO: optionalEmail,
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
  SMTP_MESSAGE_MAX_BYTES: z.coerce.number().int().positive().default(40_000_000),
  SMTP_MONTHLY_NOTIFICATION_RECIPIENTS: optionalLimit,
  SMTP_MONTHLY_TRANSACTIONAL_RECIPIENTS: optionalLimit,
  SMTP_MONTHLY_ATTACHMENT_BYTES: optionalLimit,
  SMTP_USER: z.string().optional(),
  SMTP_PASSWORD: z.string().optional(),
  SMTP_FROM: optionalEmail,
  SUPPORT_EMAIL: optionalEmail,
  DPA_PDF_PATH: z.string().optional(),
  DPA_DOWNLOAD_DATE_FIELD: z.string().trim().min(1).max(150).optional(),
  HCAPTCHA_SITE_KEY: z.string().trim().min(1).max(200).regex(/^[A-Za-z0-9_-]+$/).optional(),
  HCAPTCHA_SECRET: z.string().trim().min(1).max(500).optional(),
  HCAPTCHA_ALLOWED_DOMAIN: z.string().trim().toLowerCase().max(253).regex(
    /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/,
    "Enter a bare domain for HCAPTCHA_ALLOWED_DOMAIN.",
  ).optional(),
  GOOGLE_SIGN_IN_CLIENT_ID: z.string().optional(),
  GOOGLE_SIGN_IN_CLIENT_SECRET: z.string().optional(),
  GOOGLE_SIGN_IN_ONLY: z.enum(["0", "1"]).default("0").transform(value => value === "1"),
  GOOGLE_SHEETS_CLIENT_ID: z.string().optional(),
  GOOGLE_SHEETS_CLIENT_SECRET: z.string().optional(),
  GOOGLE_SHEETS_PICKER_KEY: z.string().optional(),
  GOOGLE_SHEETS_PICKER_APP_ID: z.string().regex(/^\d+$/).optional(),
  TELEGRAM_BOT_TOKEN: z.string().regex(/^\d+:[A-Za-z0-9_-]+$/).optional(),
  TELEGRAM_BOT_USERNAME: z.string().regex(/^[A-Za-z0-9_]{2,29}bot$/i).optional(),
  TELEGRAM_WEBHOOK_SECRET: z.string().regex(/^[A-Za-z0-9_-]{32,256}$/).optional(),
  FRONTEND_DIST: z.string().default("../frontend/dist"),
  DOCS_DIST: z.string().min(1).optional(),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  STRIPE_SECRET_KEY: z.string().optional(),
  STRIPE_WEBHOOK_SECRET: z.string().optional(),
  STRIPE_PORTAL_CONFIGURATION_ID: z.string().regex(/^bpc_[a-zA-Z0-9]+$/).optional(),
  STRIPE_STARTER_YEAR_PRICE_ID: z.string().optional(),
  STRIPE_PRO_MONTH_PRICE_ID: z.string().optional(),
  STRIPE_PRO_YEAR_PRICE_ID: z.string().optional(),
  STRIPE_BUSINESS_MONTH_PRICE_ID: z.string().optional(),
  STRIPE_BUSINESS_YEAR_PRICE_ID: z.string().optional(),
  STRIPE_WHITE_LABEL_MONTH_PRICE_ID: z.string().optional(),
  STRIPE_WHITE_LABEL_YEAR_PRICE_ID: z.string().optional(),
  ...Object.fromEntries(capacityEntries.flatMap(([, { envPrefix }]) => ["MONTH", "YEAR"].map(interval =>
    ["STRIPE_" + envPrefix + "_" + interval + "_PRICE_ID", z.string().optional()]))),
});

export function loadConfig(environment = process.env) {
  const defined = Object.fromEntries(Object.entries(environment).filter(([, value]) => value !== ""));
  const env = envSchema.parse(defined);
  const production = env.NODE_ENV === "production";
  const origins = Object.fromEntries([
    ["APP_ORIGIN", env.APP_ORIGIN],
    ["PUBLIC_ORIGIN", env.PUBLIC_ORIGIN ?? env.APP_ORIGIN],
    ["PUBLIC_API_ORIGIN", env.PUBLIC_API_ORIGIN ?? env.APP_ORIGIN],
  ].map(([name, value]) => {
    const url = new URL(value);
    if (url.pathname !== "/" || url.username || url.password || url.search || url.hash ||
      !["https:", "http:"].includes(url.protocol)) {
      throw new Error(name + " must be a bare HTTP or HTTPS origin.");
    }
    if (production && url.protocol !== "https:") throw new Error("Production " + name + " must use HTTPS.");
    return [name, url.origin];
  }));
  if (env.DATABASE_URL && !["postgres:", "postgresql:"].includes(new URL(env.DATABASE_URL).protocol)) {
    throw new Error("DATABASE_URL must be a PostgreSQL URL.");
  }
  if (production && env.RUNTIME_ROLE !== "all" && !env.DATABASE_URL) {
    throw new Error("Separate production runtime roles require DATABASE_URL.");
  }
  const deliveryLanes = [...new Set(env.DELIVERY_LANES.split(",").map(lane => lane.trim()))];
  if (deliveryLanes.some(lane => !["email", "sheets", "webhook"].includes(lane))) {
    throw new Error("DELIVERY_LANES accepts email, sheets and webhook.");
  }
  const prices = {
    starter: { year: env.STRIPE_STARTER_YEAR_PRICE_ID },
    pro: { month: env.STRIPE_PRO_MONTH_PRICE_ID, year: env.STRIPE_PRO_YEAR_PRICE_ID },
    business: { month: env.STRIPE_BUSINESS_MONTH_PRICE_ID, year: env.STRIPE_BUSINESS_YEAR_PRICE_ID },
  };
  const whiteLabelPrices = { month: env.STRIPE_WHITE_LABEL_MONTH_PRICE_ID, year: env.STRIPE_WHITE_LABEL_YEAR_PRICE_ID };
  const capacityPrices = Object.fromEntries(capacityEntries.map(([sku, { envPrefix }]) => [sku, {
    month: env["STRIPE_" + envPrefix + "_MONTH_PRICE_ID"],
    year: env["STRIPE_" + envPrefix + "_YEAR_PRICE_ID"],
  }]));
  if (production) {
    if (!env.AUTH_SECRET || Buffer.byteLength(env.AUTH_SECRET) < 32) throw new Error("Set AUTH_SECRET to at least 32 bytes.");
    if (!env.DATA_ENCRYPTION_KEY) throw new Error("Set DATA_ENCRYPTION_KEY before deploying.");
    if (!env.SMTP_HOST || !env.SMTP_FROM || !env.SUPPORT_EMAIL) {
      throw new Error("Set SMTP_HOST, SMTP_FROM and SUPPORT_EMAIL before deploying.");
    }
  }
  if (Boolean(env.SMTP_USER) !== Boolean(env.SMTP_PASSWORD)) throw new Error("Set both SMTP_USER and SMTP_PASSWORD.");
  if (env.SMTP_HOST && !env.SMTP_FROM) throw new Error("Set SMTP_FROM to enable SMTP.");
  if (env.DPA_PDF_PATH && !env.DPA_PDF_PATH.toLowerCase().endsWith(".pdf")) throw new Error("DPA_PDF_PATH must point to a PDF.");
  if (env.DPA_DOWNLOAD_DATE_FIELD && !env.DPA_PDF_PATH) throw new Error("Set DPA_PDF_PATH before enabling the DPA download date field.");
  if (Boolean(env.HCAPTCHA_SITE_KEY) !== Boolean(env.HCAPTCHA_SECRET)) {
    throw new Error("Set both HCAPTCHA_SITE_KEY and HCAPTCHA_SECRET to enable managed hCaptcha.");
  }
  const googleSignIn = Boolean(env.GOOGLE_SIGN_IN_CLIENT_ID && env.GOOGLE_SIGN_IN_CLIENT_SECRET);
  if (Boolean(env.GOOGLE_SIGN_IN_CLIENT_ID) !== Boolean(env.GOOGLE_SIGN_IN_CLIENT_SECRET)) {
    throw new Error("Set both GOOGLE_SIGN_IN_CLIENT_ID and GOOGLE_SIGN_IN_CLIENT_SECRET.");
  }
  if (env.GOOGLE_SIGN_IN_ONLY && !googleSignIn) {
    throw new Error("Configure Google sign-in credentials before enabling Google-only sign-in.");
  }
  const googleSheets = Boolean(env.GOOGLE_SHEETS_CLIENT_ID && env.GOOGLE_SHEETS_CLIENT_SECRET);
  if (Boolean(env.GOOGLE_SHEETS_CLIENT_ID) !== Boolean(env.GOOGLE_SHEETS_CLIENT_SECRET)) {
    throw new Error("Set both GOOGLE_SHEETS_CLIENT_ID and GOOGLE_SHEETS_CLIENT_SECRET to enable Google Sheets.");
  }
  if (googleSheets && !env.DATA_ENCRYPTION_KEY) throw new Error("Google Sheets requires DATA_ENCRYPTION_KEY to protect credentials.");
  const googleSheetsPicker = Boolean(env.GOOGLE_SHEETS_PICKER_KEY && env.GOOGLE_SHEETS_PICKER_APP_ID);
  if ((env.GOOGLE_SHEETS_PICKER_KEY || env.GOOGLE_SHEETS_PICKER_APP_ID) && (!googleSheetsPicker || !googleSheets)) {
    throw new Error("Google Picker requires Google Sheets OAuth, a browser API key and the Google Cloud project number.");
  }
  const telegramCredentials = [env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_BOT_USERNAME, env.TELEGRAM_WEBHOOK_SECRET];
  const managedTelegram = telegramCredentials.every(Boolean);
  if (telegramCredentials.some(Boolean) && !managedTelegram) {
    throw new Error("Set TELEGRAM_BOT_TOKEN, TELEGRAM_BOT_USERNAME and TELEGRAM_WEBHOOK_SECRET to enable managed Telegram.");
  }
  const stripe = Boolean(env.STRIPE_SECRET_KEY);
  if (env.STRIPE_PORTAL_CONFIGURATION_ID && !stripe) throw new Error("The Stripe portal configuration requires a Stripe key.");
  if (stripe && (!env.STRIPE_WEBHOOK_SECRET || [prices.pro, prices.business].some(plan => !plan.month || !plan.year))) {
    throw new Error("Stripe requires all four recurring price IDs and a webhook signing secret.");
  }
  if (Boolean(whiteLabelPrices.month) !== Boolean(whiteLabelPrices.year) || (whiteLabelPrices.month && !stripe)) {
    throw new Error("Email branding removal requires Stripe and both add-on price IDs.");
  }
  for (const [sku, { month, year }] of Object.entries(capacityPrices)) {
    if (Boolean(month) !== Boolean(year) || (month && !stripe)) {
      throw new Error("The " + sku + " add-on requires Stripe and both add-on price IDs.");
    }
  }
  const configuredPrices = [...Object.values(prices), whiteLabelPrices, ...Object.values(capacityPrices)]
    .flatMap(Object.values).filter(Boolean);
  if (stripe && new Set(configuredPrices).size !== configuredPrices.length) {
    throw new Error("Configure a separate Stripe price for each plan and interval.");
  }
  return {
    ...env,
    origin: origins.APP_ORIGIN,
    publicOrigin: origins.PUBLIC_ORIGIN,
    publicApiOrigin: origins.PUBLIC_API_ORIGIN,
    production,
    googleSignIn,
    googleSheets,
    googleSheetsPicker,
    managedTelegram,
    managedHcaptcha: env.HCAPTCHA_SITE_KEY ? {
      siteKey: env.HCAPTCHA_SITE_KEY, secret: env.HCAPTCHA_SECRET, allowedDomain: env.HCAPTCHA_ALLOWED_DOMAIN,
    } : null,
    prices,
    whiteLabelPrices,
    capacityPrices,
    stripe,
    deliveryLanes,
    frontend: resolve(env.FRONTEND_DIST),
  };
}
