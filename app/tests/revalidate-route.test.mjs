import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { load, mocks, src } from "./helpers/load-ts.mjs";

const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server");

const SECRET = "test-revalidate-secret-0123456789";
let refreshes;
let refreshFailure;
mocks.set("@/lib/catalogCache", {
  refreshCatalog: () => {
    if (refreshFailure) throw refreshFailure;
    refreshes += 1;
  }
});

mocks.set("next-intl/middleware", { default: () => () => null });
mocks.set("@/utils/navigation", {});

const route = load(resolve(src, "app/api/revalidate/route.ts"));
const { matcher } = load(resolve(src, "middleware.ts")).config;

const call = (authorization) =>
  route.POST(
    new NextRequest("http://localhost/api/revalidate", {
      method: "POST",
      headers: authorization === undefined ? {} : { authorization }
    })
  );

const at = async (ms, callback) => {
  const now = Date.now;
  Date.now = () => ms;
  try {
    return await callback();
  } finally {
    Date.now = now;
  }
};

let clock = 1_000_000;
const originalSecret = process.env.REVALIDATE_SECRET;
const originalConsoleError = console.error;
beforeEach(() => {
  refreshes = 0;
  refreshFailure = null;
  clock += 60_000;
  process.env.REVALIDATE_SECRET = SECRET;
});
afterEach(() => {
  if (originalSecret === undefined) delete process.env.REVALIDATE_SECRET;
  else process.env.REVALIDATE_SECRET = originalSecret;
  console.error = originalConsoleError;
});

test("the route renders per request and only answers POST", () => {
  assert.equal(route.dynamic, "force-dynamic");
  assert.equal(typeof route.POST, "function");
  assert.equal(route.GET, undefined);
});

test("without a configured secret the route refuses and refreshes nothing", async () => {
  delete process.env.REVALIDATE_SECRET;
  const logged = [];
  console.error = (message) => logged.push(message);
  const response = await call(`Bearer ${SECRET}`);
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "NOT_CONFIGURED" });
  assert.equal(refreshes, 0);
  assert.equal(logged.length, 1);
  assert.doesNotMatch(String(logged[0]), new RegExp(SECRET));
});

test("a missing or wrong token is rejected without refreshing", async () => {
  for (const authorization of [
    undefined,
    "",
    "Bearer",
    "Bearer ",
    SECRET,
    `Basic ${SECRET}`,
    `Bearer ${SECRET}x`,
    `Bearer ${SECRET.slice(0, -1)}`,
    `bearer ${SECRET}`
  ]) {
    const response = await call(authorization);
    assert.equal(response.status, 401, String(authorization));
    assert.deepEqual(await response.json(), { error: "UNAUTHORIZED" });
  }
  assert.equal(refreshes, 0);
});

test("the right token refreshes the catalog and reports when", async () => {
  const response = await at(clock, () => call(`Bearer ${SECRET}`));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    revalidatedAt: new Date(clock).toISOString()
  });
  assert.equal(refreshes, 1);
});

test("every authorized call refreshes and reports its own time", async () => {
  const first = await at(clock, () => call(`Bearer ${SECRET}`));
  const second = await at(clock + 1, () => call(`Bearer ${SECRET}`));
  const third = await at(clock + 2, () => call(`Bearer ${SECRET}`));
  assert.equal(refreshes, 3);
  assert.deepEqual(
    await Promise.all([first, second, third].map((r) => r.json())),
    [0, 1, 2].map((offset) => ({
      ok: true,
      revalidatedAt: new Date(clock + offset).toISOString()
    }))
  );
});

test("a failed refresh fails the call and the next call tries again", async () => {
  refreshFailure = new Error("static generation store missing");
  await assert.rejects(
    at(clock, () => call(`Bearer ${SECRET}`)),
    /store missing/
  );
  refreshFailure = null;
  const response = await at(clock + 1, () => call(`Bearer ${SECRET}`));
  assert.equal(response.status, 200);
  assert.equal(refreshes, 1);
});

test("the locale middleware does not run for the route", () => {
  const { pathToRegexp } = require("next/dist/compiled/path-to-regexp");
  for (const pattern of matcher) {
    assert.equal(pathToRegexp(pattern).test("/api/revalidate"), false, pattern);
  }
  assert.ok(matcher.some((pattern) => pathToRegexp(pattern).test("/uk/cart")));
});
