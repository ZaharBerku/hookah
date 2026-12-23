import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

const { GET } = createLoader({
  "next/server": {
    NextResponse: {
      json: (body, init = {}) => ({
        body,
        status: init.status ?? 200,
        headers: init.headers ?? {}
      })
    }
  }
})(resolve(src, "app/api/get-location/route.ts"));

const ask = async (headers) => {
  globalThis.fetch = async () => {
    assert.fail("the location must not be asked from an outside service");
  };
  return GET(new Request("https://shop.test/api/get-location", { headers }));
};

const PRIVATE = { "Cache-Control": "private, no-store" };

test("the visitor's city is read from the platform headers", async () => {
  const response = await ask({
    "x-vercel-ip-city": "%D0%9B%D1%8C%D0%B2%D1%96%D0%B2",
    "x-vercel-ip-country-region": "46",
    "x-vercel-ip-country": "UA",
    "x-forwarded-for": "203.0.113.7"
  });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, {
    city: "Львів",
    region: "46",
    country: "UA"
  });
  assert.deepEqual(response.headers, PRIVATE);
});

test("an unknown location is a private 404", async () => {
  const response = await ask({});
  assert.equal(response.status, 404);
  assert.deepEqual(response.body, { error: "Location unknown" });
  assert.deepEqual(response.headers, PRIVATE);
});
