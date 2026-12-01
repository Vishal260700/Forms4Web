import { z } from "zod";
import { loadConfig } from "./config.js";
import { HttpError, parse } from "./primitives.js";
import { openRuntimeStore } from "./runtime-store.js";
import { createRuntime } from "./server.js";

let application;
try {
  const workspace = parse(z.string().uuid(), process.argv[2]);
  const config = loadConfig();
  application = createRuntime(config, await openRuntimeStore(config));
  console.log(await application.billing.startApprovedStarterCheckout(workspace));
} catch (error) {
  console.error(error instanceof HttpError ? error.message : "Could not create an approved Starter checkout.");
  process.exitCode = 1;
} finally {
  await application?.stop();
}
