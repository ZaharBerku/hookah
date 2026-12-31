import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const BRANCH = "0e4c8773-ffad-11e8-ad0d-005056b24375";
const KEY = "carrier-secret-key";
const ROUTE = "app/api/novaposhta/route.ts";
const realFetch = globalThis.fetch;
const realError = console.error;

afterEach(() => {
  globalThis.fetch = realFetch;
  console.error = realError;
});

const FOUND = { success: true, data: [] };

const loadRoute = (carrier = async () => FOUND) => {
  const sent = [];
  const errors = [];
  const client = { ip: "203.0.113.7" };
  console.error = (...args) => errors.push(args);
  globalThis.fetch = async (url, init) => {
    sent.push({ url, init, data: JSON.parse(init.body) });
    const answer = await carrier();
    return { ok: true, status: 200, json: async () => answer };
  };
  const { GET, POST } = createLoader({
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
  })(resolve(src, ROUTE));
  const ask = (query = "") =>
    GET({ url: `https://shop.test/api/lookup?${query}` });
  return { POST, ask, client, sent, errors };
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
  const { ask } = loadRoute();
  const response = await ask("location=ru");
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, FOUND);
  assert.deepEqual(response.headers, {
    "Cache-Control": "public, s-maxage=3600, stale-while-revalidate=3600"
  });
});

test("a lookup the form never makes is refused before the carrier is asked", async () => {
  const { ask, sent } = loadRoute();
  for (const query of [
    "method=save",
    "method=getWarehouseTypes",
    `findByString=${"a".repeat(101)}`,
    "page=51",
    "cityName=Lviv&location=1",
    "cityName=Lviv&location=",
    "cityName=Lviv&x=1",
    "cityName=Lviv&cityName=Lviv",
    "CityName=Lviv"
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
  for (const carrier of failures) {
    const { ask, errors } = loadRoute(carrier);
    const response = await ask("cityName=Lviv");
    assert.equal(response.status, 502);
    assert.deepEqual(response.body, { error: "Carrier unavailable" });
    assert.deepEqual(response.headers, { "Cache-Control": "no-store" });
    assert.equal(errors.length, 1);
    assert.doesNotMatch(JSON.stringify(errors), /secret|Lviv/);
  }
});

test("one address cannot flood the carrier with lookups", async () => {
  const { ask, client, sent } = loadRoute();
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
});

test("saved carrier refs can be resolved outside URLs and shared caches", async () => {
  const { POST, sent } = loadRoute();
  const request = (body) =>
    new Request("https://shop.test/api/novaposhta", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body)
    });
  const response = await POST(
    request({
      method: "getWarehouses",
      settlementRef: "city-1",
      warehouseRef: BRANCH,
      location: "ru"
    })
  );
  assert.equal(response.status, 200);
  assert.match(response.headers["Cache-Control"], /no-store/);
  assert.equal(sent[0].data.methodProperties.Ref, BRANCH);
  assert.equal(sent[0].data.methodProperties.SettlementRef, "city-1");
  assert.equal(sent[0].data.methodProperties.Language, "ru");
  for (const input of [
    { method: "create" },
    { street: "private" },
    { location: [] },
    { warehouseRef: "x".repeat(1025) }
  ])
    assert.equal((await POST(request(input))).status, 400);
  assert.equal(sent.length, 1);
});
