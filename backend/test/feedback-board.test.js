import assert from "node:assert/strict";
import { once } from "node:events";
import { test } from "node:test";
import { loadConfig } from "../src/config.js";
import { feedbackModeration } from "../src/feedback-board.js";
import { createApp } from "../src/server.js";

test("public feedback requires opted-in moderation and signed-in votes are unique and reversible", async t => {
  const config = loadConfig({ NODE_ENV: "test", DATA_PATH: ":memory:" });
  const application = createApp(config);
  const server = application.app.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    const closed = once(server, "close");
    server.close();
    server.closeAllConnections();
    await closed;
    await application.stop();
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const moderation = feedbackModeration(application.runtimeStore);

  async function request(path, { body, cookie, method = body ? "POST" : "GET", origin = config.origin } = {}) {
    const headers = { Origin: origin };
    if (cookie) headers.Cookie = cookie;
    if (body) headers["Content-Type"] = "application/json";
    const result = await fetch(base + path, { headers, method, body: body && JSON.stringify(body) });
    return { status: result.status, data: await result.json(), cookie: result.headers.getSetCookie()[0]?.split(";")[0] };
  }

  async function sendFeedback(email, extra = {}) {
    const result = await request("/support", {
      body: { type: "feedback", name: "Private Sender", email, subject: "Private subject", message: "Private account context", ...extra },
    });
    assert.equal(result.status, 202);
    return result.data.requestId;
  }

  async function signIn(email) {
    const challenge = await request("/auth/request", { body: { email } });
    assert.equal(challenge.status, 200);
    const verified = await request("/auth/verify", { body: { email, code: challenge.data.devCode } });
    assert.equal(verified.status, 200);
    return verified.cookie;
  }

  const listing = "/feedback/ideas";
  const privateId = await sendFeedback("private@example.test");
  const supportId = await sendFeedback("support@example.test", { considerForBoard: true, type: "support" });
  const candidate = await sendFeedback("candidate@example.test", { considerForBoard: true });
  const copy = { title: "  Export grouped submissions\n ", summary: "Group related entries in a downloadable export.", status: "planned" };

  assert.deepEqual((await moderation.pending()).map(row => row.id), [candidate]);
  assert.deepEqual((await request(listing)).data, { canVote: false, ideas: [], nextOffset: null });
  for (const unavailable of [privateId, supportId]) {
    await assert.rejects(() => moderation.publish(unavailable, copy), { status: 404 });
  }
  const approved = await moderation.publish(candidate, copy);
  assert.notEqual(approved.id, candidate);
  await assert.rejects(() => moderation.publish(candidate, copy), { status: 409 });
  assert.deepEqual(await moderation.pending(), []);

  const publicList = await request(listing + "?status=planned");
  assert.equal(publicList.status, 200);
  assert.deepEqual(publicList.data, { canVote: false, ideas: [{ ...approved, summary: copy.summary, votes: 0, voted: false }], nextOffset: null });
  assert.equal(publicList.data.ideas[0].title, "Export grouped submissions");
  assert.doesNotMatch(JSON.stringify(publicList.data), /Private|@example|candidate@example.test/);
  assert.equal((await request(listing + "?status=shipped")).data.ideas.length, 0);

  const link = `${listing}/${approved.id}/vote`;
  const cast = (cookie, voted, origin) => request(link, { cookie, body: { voted }, origin, method: "PUT" });
  assert.equal((await cast(undefined, true)).status, 401);
  const first = await signIn("first@example.test");
  const second = await signIn("second@example.test");
  assert.equal((await cast(first, true, "https://untrusted.example.test")).status, 403);
  assert.deepEqual((await cast(first, true)).data, { votes: 1, voted: true });
  assert.deepEqual((await cast(first, true)).data, { votes: 1, voted: true });
  assert.deepEqual((await cast(second, true)).data, { votes: 2, voted: true });
  assert.deepEqual((await cast(first, false)).data, { votes: 1, voted: false });
  assert.equal((await request(listing, { cookie: second })).data.ideas[0].voted, true);
  assert.equal((await request(listing, { cookie: first })).data.ideas[0].voted, false);
  assert.equal((await request(listing)).data.ideas[0].voted, false);

  await moderation.setStatus(approved.id, "shipped");
  assert.equal((await request(listing + "?status=shipped")).data.ideas[0].id, approved.id);
  await moderation.setVisible(approved.id, false);
  assert.equal((await request(listing)).data.ideas.length, 0);
  assert.equal((await cast(second, true)).status, 404);
  await moderation.setVisible(approved.id, true);
  application.store.db.prepare("DELETE FROM support_requests WHERE id = ?").run(candidate);
  const retained = (await request(listing, { cookie: second })).data.ideas[0];
  assert.equal(retained.title, approved.title);
  assert.equal(retained.votes, 1);
  assert.equal(retained.voted, true);
});
