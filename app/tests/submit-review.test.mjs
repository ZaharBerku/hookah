import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const { submitReview } = load(resolve(src, "lib/submitReview.ts"));
const { createRateLimiter } = load(resolve(src, "lib/rateLimit.ts"));

const PHONE = "+380 96 000 13 85";

let logged = [];

beforeEach(() => {
  logged = [];
  mock.method(console, "error", (...args) => logged.push(args));
});

const serializeLogged = (value) =>
  JSON.stringify(value, (_key, item) =>
    item instanceof Error
      ? {
          name: item.name,
          message: item.message,
          stack: item.stack,
          cause: item.cause
        }
      : item
  );

afterEach(() => {
  mock.restoreAll();
  const text = serializeLogged(logged);
  assert.doesNotMatch(text, /000\s*13\s*85/);
  assert.ok(!text.replace(/\D/g, "").includes("960001385"), text);
});

const form = (overrides = {}) => ({
  odId: 1385,
  firstName: "Ivan",
  lastName: "Petrenko",
  phone: PHONE,
  rating: 5,
  text: "Good one",
  topic: "",
  ...overrides
});

const storedReview = {
  id: "7",
  rating: 5,
  text: "Good one",
  firstName: "Ivan",
  lastName: "Petrenko",
  createdAt: "2026-12-18T10:00:00.000Z"
};

const allow = () => ({
  allowed: true,
  retryAfterSeconds: 0,
  release: () => {}
});

const created = async () => ({
  status: 201,
  body: { review: { ...storedReview, phone: PHONE, hidden: false } }
});

const deps = (overrides = {}) => {
  const calls = [];
  return {
    calls,
    deps: {
      send: async (input) => {
        calls.push(input);
        return (overrides.send ?? created)(input);
      },
      rateLimit: overrides.rateLimit ?? allow
    }
  };
};

test("a valid review reaches the CMS and comes back without the phone", async () => {
  const { calls, deps: injected } = deps();
  const result = await submitReview(JSON.stringify(form()), injected);

  assert.deepEqual(calls, [
    {
      odId: 1385,
      firstName: "Ivan",
      lastName: "Petrenko",
      phone: PHONE,
      rating: 5,
      text: "Good one"
    }
  ]);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true, review: storedReview });
  const json = JSON.stringify(result);
  assert.doesNotMatch(json, /phone/);
  assert.doesNotMatch(json, /000 13 85/);
});

test("a filled trap field looks like success and sends nothing", async () => {
  const { calls, deps: injected } = deps();
  const result = await submitReview(
    JSON.stringify(form({ topic: "https://spam.example" })),
    injected
  );

  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true });
  assert.deepEqual(calls, []);
});

test("a website filled in by the browser's autofill does not drop the review", async () => {
  const { calls, deps: injected } = deps();
  const result = await submitReview(
    JSON.stringify(form({ website: "https://shop.example" })),
    injected
  );

  assert.equal(result.status, 200);
  assert.equal(calls.length, 1);
});

test("the CMS answers map to the form errors", async () => {
  const cases = [
    [403, 403, "NO_ORDER"],
    [409, 409, "DUPLICATE"],
    [429, 429, "TOO_MANY"],
    [400, 400, "INVALID"],
    [404, 404, "PRODUCT_NOT_FOUND"],
    [500, 502, "FAILED"],
    [401, 502, "FAILED"],
    [503, 502, "FAILED"]
  ];
  for (const [cmsStatus, status, error] of cases) {
    const { deps: injected } = deps({
      send: async () => ({ status: cmsStatus, body: { error: "X" } })
    });
    const result = await submitReview(JSON.stringify(form()), injected);
    assert.equal(result.status, status, `CMS ${cmsStatus}`);
    assert.equal(result.body.error, error, `CMS ${cmsStatus}`);
  }

  const { deps: rejecting } = deps({
    send: async () => {
      throw new Error("The operation was aborted due to timeout");
    }
  });
  const failed = await submitReview(JSON.stringify(form()), rejecting);
  assert.equal(failed.status, 502);
  assert.deepEqual(failed.body, { error: "FAILED" });
});

test("a CMS that does not answer in time is reported as late, not failed", async () => {
  let released = 0;
  const { calls, deps: injected } = deps({
    send: async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    },
    rateLimit: () => ({
      allowed: true,
      retryAfterSeconds: 0,
      release: () => (released += 1)
    })
  });
  const result = await submitReview(JSON.stringify(form()), injected);
  assert.equal(result.status, 504);
  assert.deepEqual(result.body, { error: "TIMEOUT" });
  assert.equal(calls.length, 1);
  assert.equal(released, 0);
});

test("the sixth attempt in an hour from one address is refused", async () => {
  const limiter = createRateLimiter({ limit: 5, windowMs: 60 * 60 * 1000 });
  let now = Date.parse("2026-12-18T10:00:00.000Z");
  const { calls, deps: injected } = deps({
    rateLimit: () => limiter.check("203.0.113.7", now)
  });

  for (let attempt = 0; attempt < 5; attempt += 1) {
    const result = await submitReview(JSON.stringify(form()), injected);
    assert.equal(result.status, 200);
    now += 60 * 1000;
  }
  const refused = await submitReview(JSON.stringify(form()), injected);

  assert.equal(refused.status, 429);
  assert.deepEqual(refused.body, { error: "TOO_MANY" });
  assert.equal(refused.headers?.["Retry-After"], String(55 * 60));
  assert.equal(calls.length, 5);
});

test("a mistyped form does not use up an attempt", async () => {
  const limiter = createRateLimiter({ limit: 5, windowMs: 60 * 60 * 1000 });
  const now = Date.parse("2026-12-18T10:00:00.000Z");
  const { calls, deps: injected } = deps({
    rateLimit: () => limiter.check("203.0.113.7", now)
  });

  const mistakes = [
    { phone: "0960001385" },
    { rating: 6 },
    { rating: 4.5 },
    { firstName: "" },
    { text: "x".repeat(1001) }
  ];
  for (const mistake of mistakes) {
    const result = await submitReview(JSON.stringify(form(mistake)), injected);
    assert.equal(result.status, 400);
    assert.equal(result.body.error, "INVALID");
    assert.deepEqual(result.body.fields, Object.keys(mistake));
  }
  const result = await submitReview(JSON.stringify(form()), injected);

  assert.equal(result.status, 200);
  assert.equal(calls.length, 1);
});

test("review text is passed on as typed", async () => {
  const text = "<b>x</b> https://a.b </script>\nsecond line\r\n\n  third";
  const { calls, deps: injected } = deps();
  await submitReview(JSON.stringify(form({ text })), injected);

  assert.equal(calls[0].text, text);
});

test("a body that is too large or not JSON is invalid and sends nothing", async () => {
  for (const rawBody of [null, "", "{", "[]", "42"]) {
    const { calls, deps: injected } = deps();
    const result = await submitReview(rawBody, injected);
    assert.equal(result.status, 400);
    assert.deepEqual(result.body, { error: "INVALID", fields: [] });
    assert.deepEqual(calls, []);
  }
});

test("a failing CMS does not lift the limit", async () => {
  const answers = [
    async () => {
      throw new Error("fetch failed");
    },
    async () => ({ status: 500, body: null })
  ];
  for (const answer of answers) {
    const limiter = createRateLimiter({ limit: 5, windowMs: 60 * 60 * 1000 });
    const now = Date.parse("2026-12-18T10:00:00.000Z");
    const { calls, deps: injected } = deps({
      send: answer,
      rateLimit: () => limiter.check("203.0.113.7", now)
    });

    const statuses = [];
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const result = await submitReview(JSON.stringify(form()), injected);
      statuses.push(result.status);
    }

    assert.ok(calls.length <= 5, `send called ${calls.length} times`);
    assert.deepEqual(statuses.slice(0, 6), [502, 502, 502, 502, 502, 429]);
  }
});

test("a created review with a malformed body still counts as success", async () => {
  const { deps: injected } = deps({
    send: async () => ({
      status: 201,
      body: { review: { id: "7", rating: "5", phone: PHONE } }
    })
  });
  const result = await submitReview(JSON.stringify(form()), injected);

  assert.equal(result.status, 200);
  assert.deepEqual(result.body, { ok: true });
  assert.equal(logged.length, 1);
  assert.doesNotMatch(JSON.stringify(logged), /"5"|"7"/);
});

test("a created review without text comes back with empty text", async () => {
  const { text, ...withoutText } = storedReview;
  const { deps: injected } = deps({
    send: async () => ({ status: 201, body: { review: withoutText } })
  });
  const result = await submitReview(
    JSON.stringify(form({ text: undefined })),
    injected
  );

  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    ok: true,
    review: { ...storedReview, text: null }
  });
});

test("any filled trap value sends nothing", async () => {
  for (const topic of [true, 1, ["x"], {}, "x"]) {
    const { calls, deps: injected } = deps();
    const result = await submitReview(
      JSON.stringify(form({ topic })),
      injected
    );
    assert.equal(result.status, 200, JSON.stringify(topic));
    assert.deepEqual(result.body, { ok: true });
    assert.deepEqual(calls, [], JSON.stringify(topic));
  }
  for (const topic of [undefined, null, ""]) {
    const { calls, deps: injected } = deps();
    await submitReview(JSON.stringify(form({ topic })), injected);
    assert.equal(calls.length, 1, JSON.stringify(topic));
  }
});

test("a product id beyond the CMS integer range is invalid", async () => {
  for (const odId of [1e308, 2147483648]) {
    const { calls, deps: injected } = deps();
    const result = await submitReview(JSON.stringify(form({ odId })), injected);

    assert.equal(result.status, 400, String(odId));
    assert.deepEqual(result.body, { error: "INVALID", fields: ["odId"] });
    assert.deepEqual(calls, []);
  }
  const { calls, deps: injected } = deps();
  await submitReview(JSON.stringify(form({ odId: 2147483647 })), injected);
  assert.equal(calls.length, 1);
});

test("the CMS invalid fields are passed on without values", async () => {
  const { deps: injected } = deps({
    send: async () => ({
      status: 400,
      body: { fields: ["phone", PHONE, "<x>", "phone", 7] }
    })
  });
  const result = await submitReview(JSON.stringify(form()), injected);

  assert.equal(result.status, 400);
  assert.deepEqual(result.body, { error: "INVALID", fields: ["phone"] });
});
