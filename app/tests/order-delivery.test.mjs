import assert from "node:assert/strict";
import { resolve } from "node:path";
import { beforeEach, test } from "node:test";

import { createFakeCms, refusedByTelegram } from "./helpers/fake-cms.mjs";
import { load, src } from "./helpers/load-ts.mjs";

const { deliverOrder, deliveryTimeMs, MIN_SEND_MS } = load(
  resolve(src, "lib/orderDelivery.ts")
);

const PARTS = [{ text: "private part 1" }, { text: "private part 2" }];
const CALL_MS = 2000;
let cms;
let sent;
let logged;

beforeEach((t) => {
  cms = createFakeCms();
  sent = [];
  logged = [];
  t.mock.method(console, "error", (...values) => logged.push(values));
});

const deliver = (deps = {}, options = { render: () => PARTS }) =>
  deliverOrder("7", options, {
    claimNotification: cms.claim,
    sendPart: async (text) => 100 + sent.push(text),
    recordPart: cms.record,
    callMs: CALL_MS,
    timeLeft: () => 60_000,
    ...deps
  });
const httpError = (status, code) =>
  Object.assign(new Error(`Strapi answered ${status}`), { status, code });
const timeout = () => new DOMException("timed out", "TimeoutError");

/** Lets `call` do its work, then loses its first `count` answers. */
const loseAnswers = (call, count) => {
  const calls = [];
  const wrapped = async (...args) => {
    calls.push(args);
    const answer = await call(...args);
    if (calls.length <= count) throw timeout();
    return answer;
  };
  return Object.assign(wrapped, { calls });
};

test("every part is sent in order, each after the CMS handed it out", async () => {
  assert.deepEqual(await deliver(), { outcome: "sent" });
  assert.deepEqual(sent, ["private part 1", "private part 2"]);
  assert.deepEqual(
    cms.registered[0].posts.map(({ messageId }) => messageId),
    [101, 102]
  );
  assert.deepEqual(logged, []);
});

test("nothing is asked without the time for a claim, a send and its record", async () => {
  const needed = deliveryTimeMs(CALL_MS);
  assert.equal(needed, 4 * CALL_MS + MIN_SEND_MS);
  assert.deepEqual(await deliver({ timeLeft: () => needed - 1 }), {
    outcome: "skipped",
    reason: "TIME"
  });
  assert.deepEqual(cms.claims, []);
  assert.equal((await deliver({ timeLeft: () => needed })).outcome, "sent");
});

test("a part handed out too late is given back instead of sent", async () => {
  let left = 60_000;
  const claimNotification = async (...args) => {
    left = 2 * CALL_MS + MIN_SEND_MS - 1;
    return cms.claim(...args);
  };
  assert.deepEqual(await deliver({ claimNotification, timeLeft: () => left }), {
    outcome: "failed",
    reason: "SEND",
    part: 1
  });
  assert.deepEqual(sent, []);
  assert.deepEqual(cms.partsOf("7"), ["waiting", "waiting"]);
});

test("a send gets at most the time that is left after reserving its record", async () => {
  const allowances = [];
  const sendPart = async (text, timeoutMs) => {
    allowances.push(timeoutMs);
    return 100 + sent.push(text);
  };
  // Asked before the claim, before each send and before asking for another part.
  const left = [60_000, 60_000, 60_000, 10_000, 10_000];
  await deliver({ sendPart, timeLeft: () => left.shift() });
  assert.deepEqual(allowances, [8000, 10_000 - 2 * CALL_MS]);
});

test("a call whose answer was lost is repeated by the same owner", async () => {
  const claimNotification = loseAnswers(cms.claim, 1);
  const recordPart = loseAnswers(cms.record, 0);
  assert.deepEqual(await deliver({ claimNotification, recordPart }), {
    outcome: "sent"
  });
  const owners = [...claimNotification.calls, ...recordPart.calls].map(
    ([, { owner }]) => owner
  );
  assert.equal(new Set(owners).size, 1);
  assert.match(owners[0], /^[A-Za-z0-9_-]{16,64}$/);
  assert.equal(claimNotification.calls.length, 2);
  assert.deepEqual(sent, ["private part 1", "private part 2"]);
});

test("a claim that never answers sends nothing and gives the part back", async () => {
  const claimNotification = loseAnswers(cms.claim, 2);
  assert.deepEqual(await deliver({ claimNotification }), {
    outcome: "failed",
    reason: "CLAIM"
  });
  assert.equal(claimNotification.calls.length, 2);
  assert.deepEqual(sent, []);
  assert.deepEqual(cms.partsOf("7"), ["waiting", "waiting"]);
});

test("a refused claim is not repeated and tells data, conflicts and rights apart", async () => {
  for (const [error, reason, message] of [
    [httpError(403), "CLAIM", /answered 403.*"claimNotification" permission/],
    [httpError(404), "CLAIM", /answered 404.*the route is not deployed/],
    [httpError(400, "PARTS_INVALID"), "DATA", /not notified: DATA/],
    [httpError(409, "DELIVERY_CONFLICT"), "CONFLICT", /not notified: CONFLICT/]
  ]) {
    let calls = 0;
    logged = [];
    const result = await deliver({
      claimNotification: async () => {
        calls += 1;
        throw error;
      }
    });
    assert.deepEqual(result, { outcome: "failed", reason });
    assert.equal(calls, 1);
    assert.match(logged[0][0], message);
  }
  assert.deepEqual(sent, []);
});

test("a CMS that does not hand out parts gets no unclaimed message", async () => {
  const result = await deliver({
    claimNotification: async () => ({ notified: false, delivery: null })
  });
  assert.deepEqual(result, { outcome: "failed", reason: "CLAIM" });
  assert.deepEqual(sent, []);
  assert.match(logged[0][0], /deploy the CMS first/);
});

test("the outcome tells a refusal from an unknown result", async () => {
  const outcomes = [];
  const recordPart = async (orderId, outcome) => {
    outcomes.push(outcome.outcome);
    return cms.record(orderId, outcome);
  };
  for (const [failure, result, states] of [
    [refusedByTelegram(), "SEND", ["waiting", "waiting"]],
    [new Error("timed out"), "UNCERTAIN", ["sending", "waiting"]]
  ]) {
    const sendPart = async () => {
      throw failure;
    };
    assert.deepEqual(await deliver({ sendPart, recordPart }), {
      outcome: "failed",
      reason: result,
      part: 1
    });
    assert.deepEqual(cms.partsOf("7"), states);
  }
  assert.deepEqual(outcomes, ["not-sent", "unknown"]);
  assert.match(logged.at(-1)[0], /"resolve"/);
});

test("the same part is never sent twice, whatever the CMS answers", async () => {
  const claimNotification = async () => ({
    notified: false,
    delivery: { state: "next", id: "d", part: 1, total: 2, text: "part" }
  });
  const recordPart = async () => (await claimNotification()).delivery;
  assert.deepEqual(await deliver({ claimNotification, recordPart }), {
    outcome: "failed",
    reason: "INCOMPLETE"
  });
  assert.deepEqual(sent, ["part"]);
});

test("the log carries the order, the part and the message id but no text of the post", async () => {
  const recordPart = async () => {
    throw httpError(403);
  };
  assert.deepEqual(await deliver({ recordPart }), {
    outcome: "failed",
    reason: "MARK",
    part: 1,
    messageIds: [101]
  });
  const text = logged.flat().map(String).join("\n");
  assert.match(text, /Order 7: .*part 1 is not saved\. It is message 101\./);
  assert.doesNotMatch(text, /private/);
});
