import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const LVIV = "db5c88f5-391c-11dd-90d9-001a92567626";
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

const carrierAnswer = (date) => ({
  ok: true,
  json: async () => ({ success: true, data: [{ DeliveryDate: { date } }] })
});

const loadRoute = (ip = "203.0.113.7") => {
  const client = { ip };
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
      env: { NOVA_API: "https://carrier.test/json", NOVA_API_KEY: "key" }
    },
    "@/utils/helpers/getClientIp": { getClientIp: async () => client.ip }
  })(resolve(src, "app/api/delivery-date/route.ts"));
  const ask = (query) =>
    GET({ url: `https://shop.test/api/delivery-date?${query}` });
  return { ask, client };
};

test("the estimate comes back as a range the shared cache may keep", async () => {
  const asked = [];
  globalThis.fetch = async (url, init) => {
    asked.push([url, JSON.parse(init.body).methodProperties]);
    return carrierAnswer(
      asked.length === 1 ? "2026-12-24 00:00:00" : "2026-12-25 00:00:00"
    );
  };
  const { ask } = loadRoute();
  const response = await ask(`cityRef=${LVIV}&type=courier`);
  assert.equal(response.status, 200);
  assert.deepEqual(response.body, { from: "2026-12-24", to: "2026-12-25" });
  assert.match(
    response.headers["Cache-Control"],
    /^public, max-age=0, s-maxage=\d+$/
  );
  assert.equal(asked.length, 2);
  assert.equal(asked[0][0], "https://carrier.test/json/");
  assert.equal(asked[0][1].CityRecipient, LVIV);
  assert.equal(asked[0][1].ServiceType, "WarehouseDoors");
});

test("a wrong city or delivery type is refused before the carrier is asked", async () => {
  let asked = 0;
  globalThis.fetch = async () => {
    asked += 1;
    return carrierAnswer("2026-12-24 00:00:00");
  };
  const { ask } = loadRoute();
  assert.equal((await ask("cityRef=Lviv&type=warehouse")).status, 400);
  assert.equal((await ask(`cityRef=${LVIV}&type=drone`)).status, 400);
  assert.equal(asked, 0);
});

test("a carrier failure or an impossible date leaves no estimate", async () => {
  const { ask } = loadRoute();
  globalThis.fetch = async () => carrierAnswer("2026-13-01 00:00:00");
  assert.equal((await ask(`cityRef=${LVIV}&type=warehouse`)).status, 502);
  globalThis.fetch = async () => ({ ok: false, json: async () => ({}) });
  assert.equal((await ask(`cityRef=${LVIV}&type=warehouse`)).status, 502);
  globalThis.fetch = async () => {
    throw new Error("timeout");
  };
  const errors = [];
  const realError = console.error;
  console.error = (...args) => errors.push(args);
  try {
    assert.equal((await ask(`cityRef=${LVIV}&type=warehouse`)).status, 502);
  } finally {
    console.error = realError;
  }
  assert.equal(errors.length, 1);
});

test("one address cannot flood the carrier with estimate requests", async () => {
  let asked = 0;
  globalThis.fetch = async () => {
    asked += 1;
    return carrierAnswer("2026-12-24 00:00:00");
  };
  const { ask, client } = loadRoute();
  let last;
  for (let attempt = 0; attempt < 400 && last?.status !== 429; attempt += 1) {
    last = await ask(`cityRef=${LVIV}&type=warehouse`);
  }
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers["Retry-After"]) > 0);
  assert.equal(last.headers["Cache-Control"], "no-store");
  const before = asked;
  assert.equal((await ask(`cityRef=${LVIV}&type=warehouse`)).status, 429);
  assert.equal(asked, before);
  client.ip = "203.0.113.8";
  assert.equal((await ask(`cityRef=${LVIV}&type=warehouse`)).status, 200);
});
