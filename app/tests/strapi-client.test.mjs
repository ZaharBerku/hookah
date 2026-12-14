import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const { claimOrderNotification, markOrderNotified } = load(
  resolve(src, "lib/strapi.ts")
);

const originalFetch = globalThis.fetch;
const originalEnv = {
  STRAPI_URL: process.env.STRAPI_URL,
  API_TOKEN: process.env.API_TOKEN
};
afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const [name, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
});

test("marking an order notified posts to its own action with the server token", async () => {
  process.env.STRAPI_URL = "http://strapi.test";
  process.env.API_TOKEN = "test-token";
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    return { ok: true, status: 200 };
  };
  const posts = [{ messageId: 31, text: "post text" }];
  await markOrderNotified("12/../x", posts, 1500);
  assert.equal(requests.length, 1);
  assert.equal(
    requests[0].url,
    "http://strapi.test/api/orders/12%2F..%2Fx/mark-notified"
  );
  assert.equal(requests[0].init.method, "POST");
  assert.deepEqual(JSON.parse(requests[0].init.body), { posts });
  assert.equal(requests[0].init.headers.Authorization, "Bearer test-token");
  assert.ok(requests[0].init.signal instanceof AbortSignal);
});

test("a refused mark is reported as an error", async () => {
  globalThis.fetch = async () => ({ ok: false, status: 403 });
  await assert.rejects(markOrderNotified("7", []), /403/);
});

test("claiming a notification posts to its own action and reads the claim", async () => {
  process.env.STRAPI_URL = "http://strapi.test";
  process.env.API_TOKEN = "test-token";
  const requests = [];
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    return {
      ok: true,
      status: 200,
      json: async () => ({ data: { id: 7, claimed: true, notified: false } })
    };
  };
  assert.deepEqual(await claimOrderNotification("7", 1500), {
    claimed: true,
    notified: false
  });
  assert.equal(
    requests[0].url,
    "http://strapi.test/api/orders/7/claim-notification"
  );
  assert.equal(requests[0].init.method, "POST");
  assert.equal(requests[0].init.headers.Authorization, "Bearer test-token");
});

test("a refused claim is reported as an error carrying the HTTP status", async () => {
  for (const status of [403, 500]) {
    globalThis.fetch = async () => ({
      ok: false,
      status,
      json: async () => ({ error: { status, details: {} } })
    });
    await assert.rejects(claimOrderNotification("7"), (error) => {
      assert.equal(error.status, status);
      assert.match(error.message, new RegExp(String(status)));
      return true;
    });
  }
});

test("a claim route that Strapi does not know is reported with its HTTP status", async () => {
  const unknownRoutes = [
    {
      status: 404,
      json: async () => ({
        data: null,
        error: {
          status: 404,
          name: "NotFoundError",
          message: "Not Found",
          details: {}
        }
      })
    },
    {
      status: 405,
      json: async () => {
        throw new SyntaxError("Unexpected token M");
      }
    }
  ];
  for (const answer of unknownRoutes) {
    globalThis.fetch = async () => ({ ok: false, ...answer });
    await assert.rejects(claimOrderNotification("7"), (error) => {
      assert.equal(error.status, answer.status);
      return true;
    });
  }
});

test("a 404 whose body cannot be read blocks the claim instead of counting as a missing route", async () => {
  const timeout = new DOMException(
    "The operation was aborted due to timeout",
    "TimeoutError"
  );
  globalThis.fetch = async () => ({
    ok: false,
    status: 404,
    json: async () => {
      throw timeout;
    }
  });
  await assert.rejects(claimOrderNotification("7"), (error) => {
    assert.equal(error, timeout);
    assert.equal(error.status, undefined);
    return true;
  });
});

test("a claim for an order that no longer exists is refused without an error", async () => {
  globalThis.fetch = async () => ({
    ok: false,
    status: 404,
    json: async () => ({
      data: null,
      error: {
        status: 404,
        name: "NotFoundError",
        message: "Order not found",
        details: { code: "ORDER_NOT_FOUND" }
      }
    })
  });
  assert.deepEqual(await claimOrderNotification("7"), {
    claimed: false,
    notified: false
  });
});
