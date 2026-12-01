import { readFileSync, statSync } from "node:fs";
import { loadConfig } from "./config.js";
import { feedbackModeration } from "./feedback-board.js";
import { HttpError } from "./primitives.js";
import { openRuntimeStore } from "./runtime-store.js";

const usage = `Usage
  npm run feedback:board -- pending
  npm run feedback:board -- ideas
  npm run feedback:board -- publish REQUEST_ID PUBLIC_COPY_JSON_FILE
  npm run feedback:board -- status IDEA_ID open|planned|in_progress|shipped
  npm run feedback:board -- hide IDEA_ID
  npm run feedback:board -- restore IDEA_ID`;
const [action, target, argument, ...rest] = process.argv.slice(2);
const argumentCounts = { pending: 0, ideas: 0, publish: 2, status: 2, hide: 1, restore: 1 };

let store;
try {
  if (!Object.hasOwn(argumentCounts, action) || rest.length || [target, argument].filter(Boolean).length !== argumentCounts[action]) {
    throw new HttpError(400, usage);
  }
  const settings = loadConfig();
  store = await openRuntimeStore(settings);
  const moderation = feedbackModeration(store);
  let result;
  switch (action) {
    case "pending": result = await moderation.pending(); break;
    case "ideas": result = await moderation.ideas(); break;
    case "publish": {
      const file = statSync(argument);
      if (!file.isFile() || file.size > 8_000) throw new HttpError(400, "Choose a JSON file under 8 KB containing public copy.");
      result = await moderation.publish(target, JSON.parse(readFileSync(argument, "utf8")));
      break;
    }
    case "status": result = await moderation.setStatus(target, argument); break;
    case "hide": result = await moderation.setVisible(target, false); break;
    case "restore": result = await moderation.setVisible(target, true); break;
  }
  console.log(JSON.stringify(result, null, 2));
} catch (error) {
  console.error(error instanceof HttpError ? error.message : "Could not run feedback moderation. Check the deployment settings and input file.");
  process.exitCode = 1;
} finally {
  await store?.db.close();
}
