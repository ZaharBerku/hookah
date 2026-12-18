import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterEach, beforeEach, mock, test } from "node:test";

import { load, mocks, src } from "./helpers/load-ts.mjs";

const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server");

mocks.set("@/utils/helpers/getClientIp", { getClientIp: () => "1.2.3.4" });

const route = load(resolve(src, "app/api/reviews/route.ts"));
const { POST } = route;

const form = {
  odId: 1385,
  firstName: "Ivan",
  lastName: "Petrenko",
  phone: "+380 96 000 13 85",
  rating: 5,
  text: "Good one",
  topic: ""
};

const post = (body) =>
  POST(
    new NextRequest("http://localhost/api/reviews", { method: "POST", body })
  );

let fetchCalls;
const secret = process.env.REVALIDATE_SECRET;

beforeEach(() => {
  fetchCalls = [];
  mock.method(globalThis, "fetch", async (...args) => {
    fetchCalls.push(args);
    return new Response(null, { status: 500 });
  });
  mock.method(console, "error", () => {});
});

afterEach(() => {
  mock.restoreAll();
  if (secret === undefined) delete process.env.REVALIDATE_SECRET;
  else process.env.REVALIDATE_SECRET = secret;
});

test("without the CMS secret the review fails without calling the CMS", async () => {
  process.env.REVALIDATE_SECRET = "";
  const response = await post(JSON.stringify(form));

  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "FAILED" });
  assert.equal(fetchCalls.length, 0);
});

test("an oversized body is invalid and does not reach the CMS", async () => {
  process.env.REVALIDATE_SECRET = "secret";
  const response = await post(
    JSON.stringify({ ...form, text: "x".repeat(6000) })
  );

  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: "INVALID", fields: [] });
  assert.equal(fetchCalls.length, 0);
});

test("a CMS call that runs out of time answers 504 and any other failure 502", async () => {
  process.env.REVALIDATE_SECRET = "secret";
  mock.method(globalThis, "fetch", async (...args) => {
    fetchCalls.push(args);
    throw new DOMException(
      "The operation was aborted due to timeout",
      "TimeoutError"
    );
  });
  const late = await post(JSON.stringify(form));
  assert.equal(late.status, 504);
  assert.deepEqual(await late.json(), { error: "TIMEOUT" });
  assert.ok(fetchCalls.at(-1)[1].signal instanceof AbortSignal);

  mock.method(globalThis, "fetch", async () => {
    throw new TypeError("fetch failed");
  });
  const failed = await post(JSON.stringify(form));
  assert.equal(failed.status, 502);
  assert.deepEqual(await failed.json(), { error: "FAILED" });
});

test("the route may run longer than its wait for the CMS", () => {
  assert.equal(typeof route.maxDuration, "number");
  assert.ok(
    route.maxDuration > 10 && route.maxDuration <= 15,
    String(route.maxDuration)
  );
});
