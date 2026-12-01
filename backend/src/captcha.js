import { HttpError, normalizeDomain } from "./primitives.js";

export const captchaConfig = {
  hcaptcha: { field: "h-captcha-response", url: "https://api.hcaptcha.com/siteverify" },
  turnstile: { field: "cf-turnstile-response", url: "https://challenges.cloudflare.com/turnstile/v0/siteverify" },
  recaptcha: { field: "g-recaptcha-response", url: "https://www.google.com/recaptcha/api/siteverify" },
  "recaptcha-v3": { field: "g-recaptcha-response", url: "https://www.google.com/recaptcha/api/siteverify" },
};

const v3Action = "forms4web_submit";
const legacyV3Action = "contact";
export const legacyV3Field = "recaptcha_response";
const v3MinimumScore = 0.5;

export function captchaProviders(plan) {
  return plan === "free" ? ["hcaptcha"] : Object.keys(captchaConfig);
}

function matchesManagedDomain(hostname, domain) {
  return Boolean(hostname && (hostname === domain || hostname.endsWith("." + domain)));
}

export function supportsManagedHcaptcha(settings, managedHcaptcha) {
  if (!managedHcaptcha) return false;
  const { allowedDomain } = managedHcaptcha;
  if (!allowedDomain) return true;
  const sites = [...(settings.websiteUrl ? [settings.websiteUrl] : []), ...(settings.domains ?? [])];
  return sites.length > 0 && sites.every(site => {
    try { return matchesManagedDomain(normalizeDomain(site), allowedDomain); }
    catch { return false; }
  });
}

export function validateCaptchaSettings(settings, previous, input, plan, managedHcaptcha) {
  const { captchaProvider: provider } = settings;
  if (provider !== "recaptcha-v3") {
    if (input.allowLegacyRecaptchaV3) throw new HttpError(400, "Legacy reCAPTCHA embeds require Google reCAPTCHA v3.");
    settings.allowLegacyRecaptchaV3 = false;
  }
  if (provider !== "hcaptcha") {
    if (input.captchaManaged) throw new HttpError(400, "Managed keys are available for hCaptcha.");
    settings.captchaManaged = false;
  }
  if (provider === "none") {
    settings.captchaSecret = "";
    settings.captchaSiteKey = "";
    if (input.captchaProvider === "none" && !input.autoresponseMessage) settings.autoresponseMessage = "";
    if (settings.autoresponseMessage) throw new HttpError(400, "Enable CAPTCHA before adding an autoresponder.");
    return;
  }

  const providerChanged = provider !== previous.captchaProvider;
  const updatedKeys = ["captchaSecret", "captchaSiteKey"].some(key => (
    input[key] !== undefined && input[key] !== (previous[key] ?? "")
  ));
  const enablesLegacyV3 = settings.allowLegacyRecaptchaV3 && !previous.allowLegacyRecaptchaV3;
  if (!captchaProviders(plan).includes(provider) && (providerChanged || updatedKeys || enablesLegacyV3)) {
    throw new HttpError(403, "This CAPTCHA provider requires a paid plan.");
  }
  if (settings.captchaManaged) {
    if (!managedHcaptcha && !previous.captchaManaged) throw new HttpError(503, "Managed hCaptcha is unavailable on this deployment.");
    if (managedHcaptcha?.allowedDomain && !supportsManagedHcaptcha(settings, managedHcaptcha)) {
      const domains = settings.domains ?? [];
      const previousDomains = previous.domains ?? [];
      const websiteChanged = settings.websiteUrl !== previous.websiteUrl || domains.length !== previousDomains.length ||
        domains.some(domain => !previousDomains.includes(domain));
      if (!previous.captchaManaged || websiteChanged) {
        throw new HttpError(400, "Managed hCaptcha requires a website under " + managedHcaptcha.allowedDomain + ". Choose hCaptcha with your own keys for other domains.");
      }
    }
    settings.captchaSecret = "";
    settings.captchaSiteKey = "";
    return;
  }
  if (providerChanged && !input.captchaSiteKey) settings.captchaSiteKey = "";
  if (!settings.captchaSecret || ((providerChanged || previous.captchaManaged) && !input.captchaSecret)) {
    throw new HttpError(400, "Enter the CAPTCHA secret for the selected provider.");
  }
  if (["hcaptcha", "recaptcha-v3"].includes(provider) && !settings.captchaSiteKey) {
    throw new HttpError(400, "Enter the public CAPTCHA site key for the selected provider.");
  }
}

export async function verifyCaptcha(settings, input, source, managedHcaptcha) {
  if (settings.captchaProvider === "none") return;
  const { field, url } = captchaConfig[settings.captchaProvider];
  const legacyV3 = settings.captchaProvider === "recaptcha-v3" && settings.allowLegacyRecaptchaV3 && !Object.hasOwn(input, field);
  const token = input[legacyV3 ? legacyV3Field : field];
  if (typeof token !== "string" || !token.trim() || token.length > 4096) {
    throw new HttpError(400, "Complete the CAPTCHA challenge and try again.");
  }
  const credentials = settings.captchaManaged
    ? managedHcaptcha
    : { secret: settings.captchaSecret, siteKey: settings.captchaSiteKey };
  if (!credentials) throw new HttpError(503, "CAPTCHA verification is temporarily unavailable.");
  if (credentials.allowedDomain && !matchesManagedDomain(source, credentials.allowedDomain)) {
    throw new HttpError(403, "Managed hCaptcha does not support the website that sent this request.");
  }
  const body = new URLSearchParams({ secret: credentials.secret, response: token });
  if (settings.captchaProvider === "hcaptcha") body.set("sitekey", credentials.siteKey);

  let result;
  try {
    const response = await fetch(url, {
      method: "POST", body, redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("CAPTCHA verification unavailable");
    result = await response.json();
  } catch {
    throw new HttpError(503, "CAPTCHA verification is temporarily unavailable.");
  }

  const suppliedHostname = typeof result?.hostname === "string" && result.hostname !== "not-provided";
  const wrongHostname = source && suppliedHostname && source !== normalizeDomain(result.hostname);
  const invalidScore = settings.captchaProvider === "recaptcha-v3" && (
    result?.action !== (legacyV3 ? legacyV3Action : v3Action) ||
    !Number.isFinite(result?.score) || result.score < v3MinimumScore || result.score > 1
  );
  if (result?.success !== true || result["error-codes"]?.length || wrongHostname || invalidScore) {
    throw new HttpError(400, "The CAPTCHA challenge could not be verified. Try again.");
  }
}
