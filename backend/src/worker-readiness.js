import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";

const freshness = 5 * 60_000;
const workerRoles = new Set(["delivery", "analytics", "cleanup"]);

export function workerReadinessKeys(config) {
  if (!workerRoles.has(config.RUNTIME_ROLE)) return [];
  return config.RUNTIME_ROLE === "delivery" ? config.deliveryLanes.map(lane => "delivery:" + lane) : [config.RUNTIME_ROLE];
}

function readinessPath(config) {
  const path = config.FORMS4WEB_WORKER_READINESS_PATH || process.env.FORMS4WEB_WORKER_READINESS_PATH
    || join(tmpdir(), "forms4web-" + config.RUNTIME_ROLE + ".readiness");
  if (!isAbsolute(path)) throw new Error("FORMS4WEB_WORKER_READINESS_PATH must be an absolute path.");
  return path;
}

async function processIdentity(pid) {
  process.kill(pid, 0);
  if (process.platform !== "linux") return null;
  const status = await readFile("/proc/" + pid + "/stat", "utf8");
  const fields = status.slice(status.lastIndexOf(")") + 2).trim().split(/\s+/);
  // The tail begins at field 3 (state). Field 22 is start time in clock ticks.
  if (!/^\d+$/.test(fields[19]) || ["Z", "X", "x"].includes(fields[0])) {
    throw new Error("The worker process is unavailable.");
  }
  return fields[19];
}

export function createWorkerReadiness(config) {
  const keys = new Set(workerReadinessKeys(config));
  if (!keys.size) return { reset: async () => {}, report: async () => {} };
  const path = readinessPath(config);
  const records = {};
  let identity;
  let pending = Promise.resolve();

  function save() {
    async function persist() {
      const temporary = path + "." + randomUUID() + ".tmp";
      try {
        const content = JSON.stringify({ pid: process.pid, identity, role: config.RUNTIME_ROLE, records });
        await writeFile(temporary, content, { encoding: "utf8", flag: "wx", mode: 0o600 });
        await rename(temporary, path);
      } finally {
        await rm(temporary, { force: true }).catch(() => {});
      }
    }
    const write = pending.then(persist);
    pending = write.catch(() => {});
    return write;
  }

  return {
    async reset() {
      identity = await processIdentity(process.pid);
      for (const key of keys) delete records[key];
      await save();
    },
    async report(name, successful) {
      if (!keys.has(name)) return;
      records[name] = { at: Date.now(), successful: successful === true };
      await save().catch(() => console.error("Forms4Web could not update local worker readiness."));
    },
  };
}

export async function isLocalWorkerReady(config) {
  const keys = workerReadinessKeys(config);
  if (!keys.length) return false;
  try {
    const file = await open(readinessPath(config), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let state;
    try {
      const stats = await file.stat();
      if (!stats.isFile() || stats.size > 4096 || stats.uid !== process.getuid() || (stats.mode & 0o077)) return false;
      state = JSON.parse(await file.readFile("utf8"));
    } finally {
      await file.close();
    }
    if (state.role !== config.RUNTIME_ROLE || !Number.isSafeInteger(state.pid) || state.pid < 1) return false;
    if (state.identity !== await processIdentity(state.pid)) return false;
    const now = Date.now();
    return keys.every(name => {
      const result = state.records?.[name];
      return result?.successful === true && Number.isSafeInteger(result.at) && result.at <= now && now - result.at <= freshness;
    });
  } catch {
    return false;
  }
}
