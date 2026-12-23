import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const BRANCH = "0e4c8773-ffad-11e8-ad0d-005056b24375";
const KEY = "carrier-secret-key";
const LOOKUP_ROUTE = "app/api/novaposhta/route.ts";
const TYPES_ROUTE = "app/api/warehouseTypes/route.ts";
const realFetch = globalThis.fetch;
const realError = console.error;

afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

const FOUND = { success: true, data: [] };

const loadRoute = (route = LOOKUP_ROUTE, carrier = async () => FOUND) => {
  const sent = [];
  const errors = [];
  const client = { ip: "203.0.113.7" };
  console.error = (...args) => errors.push(args);
  globalThis.fetch = async (url, init) => {
    sent.push({ url, init, data: JSON.parse(init.body) });
    const answer = await carrier();
    return { ok: true, status: 200, json: async () => answer };
  };
  const { GET } = createLoader({
    "next/server": {
      NextResponse: {
        json: (body, init = {}) => ({
          body,
          status: init.status ?? 200,
          headers: init.headers ?? {}
        })
      }
    },
    "@/utils/config": {
      env: { NOVA_API: "https://carrier.test/json", NOVA_API_KEY: KEY }
    },
    "@/utils/helpers/getClientIp": { getClientIp: async () => client.ip }
  })(resolve(src, route));
  const ask = (query = "") =>
    GET({ url: `https://shop.test/api/lookup?${query}` });
  return { ask, client, sent, errors };
};

test("a branch is looked up by the carrier's own id", async () => {
  const { ask, sent } = loadRoute();
  await ask(`method=getWarehouses&warehouseRef=${BRANCH}`);
  assert.equal(sent[0].data.calledMethod, "getWarehouses");
  assert.equal(sent[0].data.methodProperties.Ref, BRANCH);
});

test("city and branch searches are sent as before", async () => {
  const { ask, sent } = loadRoute();
  await ask("cityName=Lviv&location=uk");
  assert.equal(sent[0].url, "https://carrier.test/json/");
  assert.ok(sent[0].init.signal instanceof AbortSignal);
  assert.deepEqual(sent[0].data, {
    apiKey: KEY,
    modelName: "Address",
    calledMethod: "searchSettlements",
    methodProperties: {
      FindByString: "",
      SettlementRef: "",
      TypeOfWarehouseRef: "",
      CityName: "Lviv",
      Limit: "15",
      Page: "1",
      Language: "uk"
    }
  });
  await ask("method=getWarehouses&settlementRef=abc");
  assert.equal("Ref" in sent[1].data.methodProperties, false);
});

test("a found answer may be kept by the shared cache", async () => {
  for (const [route, cache] of [
    [LOOKUP_ROUTE, "public, s-maxage=3600, stale-while-revalidate=86400"],
    [TYPES_ROUTE, "public, s-maxage=86400, stale-while-revalidate=604800"]
  ]) {
    const { ask } = loadRoute(route);
    const response = await ask("location=ru");
    assert.equal(response.status, 200);
    assert.deepEqual(response.body, FOUND);
    assert.deepEqual(response.headers, { "Cache-Control": cache });
  }
});

test("warehouse types are asked in the shop's languages only", async () => {
  const { ask, sent } = loadRoute(TYPES_ROUTE);
  await ask("location=en&method=save");
  assert.equal(sent[0].data.calledMethod, "getWarehouseTypes");
  assert.deepEqual(sent[0].data.methodProperties, { Language: "uk" });
});

test("a lookup the form never makes is refused before the carrier is asked", async () => {
  const { ask, sent } = loadRoute();
  for (const query of [
    "method=save",
    "method=getWarehouseTypes",
    `findByString=${"a".repeat(101)}`,
    "page=51"
  ]) {
    const response = await ask(query);
    assert.equal(response.status, 400, query);
    assert.deepEqual(response.body, { error: "Invalid request" });
    assert.equal(response.headers["Cache-Control"], "no-store");
  }
  assert.equal(sent.length, 0);
});

test("a carrier failure is neither cached nor logged with the key", async () => {
  const failures = [
    async () => ({
      success: false,
      data: [],
      errors: [`key ${KEY} is wrong`],
      errorCodes: ["20000100038"]
    }),
    async () => {
      throw new Error(`connect failed for ${KEY}`);
    }
  ];
  for (const route of [LOOKUP_ROUTE, TYPES_ROUTE]) {
    for (const carrier of failures) {
      const { ask, errors } = loadRoute(route, carrier);
      const response = await ask("cityName=Lviv");
      assert.equal(response.status, 502);
      assert.deepEqual(response.body, { error: "Carrier unavailable" });
      assert.deepEqual(response.headers, { "Cache-Control": "no-store" });
      assert.equal(errors.length, 1);
      assert.doesNotMatch(JSON.stringify(errors), /secret|Lviv/);
    }
  }
});

test("one address cannot flood the carrier with lookups", async () => {
  for (const route of [LOOKUP_ROUTE, TYPES_ROUTE]) {
    const { ask, client, sent } = loadRoute(route);
    for (let attempt = 0; attempt < 120; attempt += 1) {
      assert.equal((await ask()).status, 200);
    }
    const refused = await ask();
    assert.equal(refused.status, 429);
    assert.ok(Number(refused.headers["Retry-After"]) > 0);
    assert.equal(refused.headers["Cache-Control"], "no-store");
    assert.equal(sent.length, 120);
    client.ip = "203.0.113.8";
    assert.equal((await ask()).status, 200);
  }
});
