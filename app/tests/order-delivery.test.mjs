import assert from "node:assert/strict";
import { resolve } from "node:path";
import { beforeEach, test } from "node:test";
import { inspect } from "node:util";

import { createFakeCms, refusedByTelegram } from "./helpers/fake-cms.mjs";
import { load, src } from "./helpers/load-ts.mjs";

const { deliverOrder, deliveryDeps, deliveryTimeMs, MIN_SEND_MS } = load(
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
  const before = Date.now();
  assert.deepEqual(await deliver({ claimNotification, recordPart }), {
    outcome: "sent"
  });
  const owners = [...claimNotification.calls, ...recordPart.calls].map(
    ([, { owner }]) => owner
  );
  assert.equal(new Set(owners).size, 1);
  const [, startedAt] = /^(\d{13})-[0-9a-f-]{36}$/.exec(owners[0]) ?? [];
  assert.ok(startedAt >= before && startedAt <= Date.now(), owners[0]);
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

test("after two lost answers the outcome is saved once more without asking for the next part", async () => {
  const recordPart = loseAnswers(cms.record, 2);
  assert.deepEqual(await deliver({ recordPart }), {
    outcome: "failed",
    reason: "INCOMPLETE"
  });
  const receipts = recordPart.calls.map(([, { part, messageId, more }]) => [
    part,
    messageId,
    more
  ]);
  assert.deepEqual(receipts, [
    [1, 101, true],
    [1, 101, true],
    [1, 101, false]
  ]);
  assert.deepEqual(cms.partsOf("7"), ["sent", "waiting"]);
  assert.deepEqual(await deliver(), { outcome: "sent" });
  assert.deepEqual(sent, ["private part 1", "private part 2"]);
});

test("the outcome is not saved a third time without the time for a call", async () => {
  let left = 60_000;
  const recordPart = loseAnswers(async (...args) => {
    left = CALL_MS - 1;
    return cms.record(...args);
  }, 3);
  const result = await deliver({ recordPart, timeLeft: () => left });
  assert.equal(result.reason, "MARK");
  assert.equal(recordPart.calls.length, 2);
});

test("a CMS without deliveries by part never gets a call that would silence the order", async (t) => {
  const order = { notified: false, calls: [] };
  const previous = process.env.STRAPI_URL;
  process.env.STRAPI_URL = "http://strapi.test";
  t.after(() => {
    if (previous === undefined) delete process.env.STRAPI_URL;
    else process.env.STRAPI_URL = previous;
  });
  let lost = 2;
  let handOut;
  t.mock.method(globalThis, "fetch", async (url) => {
    const action = url.split("/").at(-1);
    order.calls.push(action);
    // The deployed CMS marks the order before it looks at the body.
    if (action === "mark-notified") order.notified = true;
    if (lost > 0) {
      lost -= 1;
      throw timeout();
    }
    const delivery = handOut;
    handOut = undefined;
    return Response.json({
      data: { id: 7, claimed: true, notified: false, delivery }
    });
  });
  const real = {
    ...deliveryDeps(CALL_MS, Date.now() + 60_000),
    sendPart: async (text) => 100 + sent.push(text)
  };
  for (const lostAnswers of [2, 0]) {
    lost = lostAnswers;
    assert.deepEqual(await deliver(real), {
      outcome: "failed",
      reason: "CLAIM"
    });
  }
  assert.deepEqual(sent, []);

  // The CMS was rolled back between the claim and the receipt.
  const attempt = "a".repeat(24);
  handOut = { state: "next", id: "d", part: 1, total: 1, attempt, text: "one" };
  assert.deepEqual(await deliver(real), {
    outcome: "failed",
    reason: "MARK",
    part: 1,
    attempt,
    messageIds: [101]
  });
  assert.deepEqual([...new Set(order.calls)], ["claim-notification"]);
  assert.equal(order.notified, false);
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
    const { attempt, ...outcome } = await deliver({ sendPart, recordPart });
    assert.deepEqual(outcome, { outcome: "failed", reason: result, part: 1 });
    assert.deepEqual(cms.partsOf("7"), states);
    if (result === "SEND") continue;
    assert.match(logged.at(-1)[0], /"resolve"/);
    assert.ok(logged.at(-1)[0].includes(attempt));
  }
  assert.deepEqual(outcomes, ["not-sent", "unknown"]);
  assert.match(logged[0][0], /part 1 was not sent/);
  assert.match(logged[1][0], /Telegram did not confirm part 1/);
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
  const { attempt, ...result } = await deliver({ recordPart });
  assert.deepEqual(result, {
    outcome: "failed",
    reason: "MARK",
    part: 1,
    messageIds: [101]
  });
  assert.match(attempt, /^[a-f0-9]{24}$/);
  const text = logged.flat().map(String).join("\n");
  assert.match(
    text,
    /Order 7: .*not confirmed whether the outcome of part 1 is saved\. .*message 101\b.*do not delete/
  );
  assert.ok(text.includes(attempt));
  assert.doesNotMatch(text, /not saved/);
  assert.doesNotMatch(text, /private/);
});

test("a failed render or send does not log exceptions or nested causes", async () => {
  const fail = () => {
    throw new Error("private text", {
      cause: { code: "private details", error: new Error("private post") }
    });
  };
  assert.equal((await deliver({}, { render: fail })).reason, "DATA");
  assert.equal((await deliver({ sendPart: fail })).reason, "UNCERTAIN");
  assert.doesNotMatch(inspect(logged, { depth: null }), /private/);
});
