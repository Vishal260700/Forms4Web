import { spawnSync } from "node:child_process";
import { closeSync, constants, fstatSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { capacityEntries } from "../backend/src/capacity-catalog.js";
import { loadConfig } from "../backend/src/config.js";

const directory = fileURLToPath(new URL(".", import.meta.url));
const parameter = "/forms4web/production/config";
const maxBytes = 4096;
const stripePriceNames = [
  "STARTER_YEAR", "PRO_MONTH", "PRO_YEAR", "BUSINESS_MONTH", "BUSINESS_YEAR",
  "WHITE_LABEL_MONTH", "WHITE_LABEL_YEAR",
  ...capacityEntries.flatMap(([, { envPrefix }]) => ["MONTH", "YEAR"].map(interval => envPrefix + "_" + interval)),
].map(name => "STRIPE_" + name + "_PRICE_ID");

const providerNames = new Set([
  "STRIPE_SECRET_KEY", "STRIPE_WEBHOOK_SECRET", "STRIPE_PORTAL_CONFIGURATION_ID", ...stripePriceNames,
  "GOOGLE_SIGN_IN_CLIENT_ID", "GOOGLE_SIGN_IN_CLIENT_SECRET", "GOOGLE_SIGN_IN_ONLY",
  "COGNITO_USER_POOL_ID", "INVITATION_REPLY_TO",
  "GOOGLE_SHEETS_CLIENT_ID", "GOOGLE_SHEETS_CLIENT_SECRET", "GOOGLE_SHEETS_PICKER_KEY", "GOOGLE_SHEETS_PICKER_APP_ID",
  "TELEGRAM_BOT_TOKEN", "TELEGRAM_BOT_USERNAME", "TELEGRAM_WEBHOOK_SECRET",
  "HCAPTCHA_SITE_KEY", "HCAPTCHA_SECRET", "HCAPTCHA_ALLOWED_DOMAIN",
]);

function command(bin, args, label) {
  const execution = spawnSync(bin, args, { encoding: "utf8", timeout: 45_000, env: { ...process.env, AWS_PAGER: "" } });
  if (execution.status !== 0) throw new Error(label + " failed.");
  return execution.stdout;
}

function parseEnvironment(contents, label) {
  const entries = new Map();
  for (const [index, line] of contents.split(/\r?\n/).entries()) {
    if (!line.trim() || line.trimStart().startsWith("#")) continue;
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (!match || entries.has(match[1])) throw new Error(label + " has an invalid or repeated assignment on line " + (index + 1) + ".");
    entries.set(match[1], match[2]);
  }
  return entries;
}

function readProviderFile(path) {
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = fstatSync(file);
    if (!info.isFile() || info.uid !== process.getuid() || (info.mode & 0o077) || info.size > maxBytes) {
      throw new Error("The provider file must be a private regular file owned by the caller and no larger than 4096 bytes.");
    }
    const entries = parseEnvironment(readFileSync(file, "utf8"), "The provider file");
    if (!entries.size) throw new Error("The provider file has no settings.");
    for (const [name, value] of entries) {
      if (!providerNames.has(name)) throw new Error("The provider file includes a setting outside the supported provider list.");
      if (!value || /[\s\x00-\x1f\x7f'"#]/.test(value)) throw new Error("Set a single unquoted value for " + name + ".");
    }
    return entries;
  } finally {
    closeSync(file);
  }
}

function validateEnvironment(entries, updates) {
  const values = Object.fromEntries(entries);
  if ([...updates.keys()].some(key => key.startsWith("STRIPE_"))) {
    if (!/^(?:sk|rk)_live_[A-Za-z0-9]+$/.test(values.STRIPE_SECRET_KEY ?? "")) {
      throw new Error("Production Stripe configuration requires a live Stripe secret or restricted key.");
    }
    if (!/^whsec_[A-Za-z0-9]+$/.test(values.STRIPE_WEBHOOK_SECRET ?? "")) {
      throw new Error("Production Stripe configuration requires its webhook signing secret.");
    }
    for (const name of stripePriceNames) {
      if (values[name] && !/^price_[A-Za-z0-9]+$/.test(values[name])) throw new Error("Provide a Stripe Price ID for " + name + ".");
    }
  }
  try {
    loadConfig({ ...values, NODE_ENV: "production", RUNTIME_ROLE: "api" });
  } catch {
    throw new Error("The merged production settings failed validation. Check the provider setup and required credential groups.");
  }
}

function configure(path, apply) {
  const updates = readProviderFile(path);
  const secretArn = command("terraform", ["-chdir=" + directory, "output", "-raw", "postgres_master_secret_arn"], "Reading the Terraform deployment").trim();
  const deployment = /^arn:aws:secretsmanager:([a-z0-9-]+):([0-9]{12}):secret:/.exec(secretArn);
  if (!deployment) throw new Error("Could not identify the Forms4Web deployment from Terraform.");
  const [, region, account] = deployment;
  function aws(args, label) {
    const output = command("aws", ["--profile", "personal", "--region", region, ...args, "--output", "json"], label);
    try {
      return JSON.parse(output);
    } catch {
      throw new Error(label + " returned an invalid response.");
    }
  }
  if (aws(["sts", "get-caller-identity", "--query", "Account"], "Verifying the personal AWS account") !== account) {
    throw new Error("The personal AWS account does not match the Terraform deployment.");
  }

  const readParameter = () => aws([
    "ssm", "get-parameter", "--name", parameter, "--with-decryption",
  ], "Reading the runtime parameter").Parameter;
  const current = readParameter();
  if (current.Type !== "SecureString") throw new Error("Unexpected runtime parameter type.");
  const entries = parseEnvironment(current.Value, "The runtime parameter");
  const changes = [...updates].filter(([name, value]) => entries.get(name) !== value);
  const merged = new Map([...entries, ...changes]);
  validateEnvironment(merged, updates);
  const value = [...merged].map(([name, item]) => name + "=" + item).join("\n") + "\n";
  if (Buffer.byteLength(value) > maxBytes) throw new Error("The merged runtime settings would exceed the 4096-byte Standard SecureString limit.");
  if (!changes.length) return console.log("The provider settings already match version " + current.Version + ".");
  if (!apply) return console.log("Validated " + changes.length + " provider settings for parameter version " + current.Version + ".");
  const { Parameters: [metadata] } = aws([
    "ssm", "describe-parameters", "--parameter-filters", "Key=Name,Option=Equals,Values=" + parameter,
  ], "Reading parameter metadata");
  if (metadata?.Version !== current.Version) throw new Error("The runtime parameter changed during validation. Run the command again.");
  if (metadata.Type !== "SecureString" || !metadata.KeyId || metadata.Tier !== "Standard") {
    throw new Error("Expected an encrypted Standard runtime parameter with an existing KMS key.");
  }

  const temp = mkdtempSync(join(tmpdir(), "forms4web-providers-"));
  try {
    const request = join(temp, "parameter.json");
    writeFileSync(request, JSON.stringify({
      Name: parameter, Type: "SecureString", KeyId: metadata.KeyId, Tier: metadata.Tier, Overwrite: true, Value: value,
    }), { mode: 0o600 });
    const result = aws(["ssm", "put-parameter", "--cli-input-json", "file://" + request], "Saving the provider settings");
    const stored = readParameter();
    if (stored.Version !== result.Version || stored.Value !== value) {
      throw new Error("The saved runtime parameter could not be verified. Check the current version before releasing.");
    }
    console.log("Verified provider settings in runtime parameter version " + stored.Version + ". Redeploy the current verified image to load them.");
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

try {
  const [path, option, ...rest] = process.argv.slice(2);
  if (!path || (option !== undefined && option !== "--apply") || rest.length) {
    throw new Error("Usage: node infra/configure-providers.mjs PROVIDER_ENV [--apply]");
  }
  configure(path, option === "--apply");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
