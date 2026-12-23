import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const {
  CARRIER_METHODS,
  LOOKUP_CACHE,
  LOOKUP_TEXT_LIMIT,
  carrierBody,
  locationFromHeaders,
  parseCarrierLookup
} = createLoader({})(resolve(src, "lib/carrierLookup.ts"));

const REF = "8d5a980d-391c-11dd-90d9-001a92567626";
const parse = (query) => parseCarrierLookup(new URLSearchParams(query));
const bodyOf = (query) => carrierBody(parse(query).request, "key");

const CLIENT_QUERIES = [
  { location: "uk", cityName: "Львів" },
  { location: "ru", cityName: "" },
  {
    location: "uk",
    method: "getWarehouses",
    settlementRef: REF,
    findByString: "Відділення №1"
  },
  {
    location: "ru",
    method: "getWarehouses",
    settlementRef: REF,
    findByString: ""
  },
  { location: "uk", method: "getWarehouses", warehouseRef: REF }
];

test("every lookup the checkout form sends is accepted", () => {
  assert.deepEqual(
    [...CARRIER_METHODS].sort(),
    ["getWarehouses", "searchSettlements"].sort()
  );
  for (const query of CLIENT_QUERIES) {
    assert.equal(parse(query).ok, true, JSON.stringify(query));
  }
  for (const method of CARRIER_METHODS) {
    assert.equal(parse({ method }).request.method, method);
  }
});

test("a method the client never sends is refused", () => {
  for (const method of [
    "getWarehouseTypes",
    "save",
    "__proto__",
    "constructor",
    "toString",
    ""
  ]) {
    assert.deepEqual(parse({ method }), { ok: false }, method);
  }
});

test("a parameter the route does not read is refused", () => {
  for (const query of [
    "x=1",
    "cityName=Lviv&utm_source=a",
    "apiKey=other",
    "__proto__=1",
    "constructor=1",
    "=1",
    "CityName=Lviv",
    "Method=getWarehouses",
    "Page=2",
    "LOCATION=ru"
  ]) {
    assert.deepEqual(parse(query), { ok: false }, query);
  }
});

test("a parameter may appear only once", () => {
  for (const name of [
    "method=getWarehouses",
    "page=1",
    "location=uk",
    "cityName=Lviv",
    "findByString=1",
    "settlementRef=a",
    "typeOfWarehouseRef=b",
    "warehouseRef=c"
  ]) {
    assert.equal(parse(name).ok, true, name);
    assert.deepEqual(parse(`${name}&${name}`), { ok: false }, name);
  }
  assert.deepEqual(parse("cityName=Lviv&cityName="), { ok: false });
});

test("each text input is capped", () => {
  assert.equal(LOOKUP_TEXT_LIMIT, 100);
  for (const name of [
    "cityName",
    "findByString",
    "settlementRef",
    "typeOfWarehouseRef",
    "warehouseRef"
  ]) {
    assert.equal(parse({ [name]: "ї".repeat(100) }).ok, true, name);
    assert.equal(parse({ [name]: "a".repeat(101) }).ok, false, name);
  }
});

test("the page is a whole number from 1 to 50", () => {
  assert.equal(parse({}).request.page, 1);
  assert.equal(parse({ page: "1" }).request.page, 1);
  assert.equal(parse({ page: "50" }).request.page, 50);
  for (const page of ["0", "51", "1.5", "abc", "-1", "", "01", "1e1", " 2"]) {
    assert.equal(parse({ page }).ok, false, `page=${page}`);
  }
});

test("the language is uk or ru", () => {
  for (const [location, language] of [
    ["uk", "uk"],
    ["ru", "ru"],
    ["en", "uk"],
    ["", "uk"],
    ["__proto__", "uk"]
  ]) {
    assert.equal(parse({ location }).request.language, language);
  }
  assert.equal(parse({}).request.language, "uk");
});

test("the carrier is asked exactly as before", () => {
  assert.deepEqual(bodyOf({ cityName: "Львів", location: "ru" }), {
    apiKey: "key",
    modelName: "Address",
    calledMethod: "searchSettlements",
    methodProperties: {
      FindByString: "",
      SettlementRef: "",
      TypeOfWarehouseRef: "",
      CityName: "Львів",
      Limit: "15",
      Page: "1",
      Language: "ru"
    }
  });
  assert.deepEqual(
    bodyOf({
      method: "getWarehouses",
      settlementRef: REF,
      typeOfWarehouseRef: "type",
      findByString: "вул.",
      warehouseRef: REF,
      page: "3"
    }),
    {
      apiKey: "key",
      modelName: "Address",
      calledMethod: "getWarehouses",
      methodProperties: {
        FindByString: "вул.",
        SettlementRef: REF,
        TypeOfWarehouseRef: "type",
        CityName: "",
        Limit: "15",
        Page: "3",
        Language: "uk",
        Ref: REF
      }
    }
  );
});

test("a found lookup is kept by the shared cache for an hour", () => {
  assert.equal(
    LOOKUP_CACHE,
    "public, s-maxage=3600, stale-while-revalidate=86400"
  );
});

test("the location comes from the platform's geo headers", () => {
  assert.deepEqual(
    locationFromHeaders(
      new Headers({
        "x-vercel-ip-city": "%D0%9A%D0%B8%D1%97%D0%B2",
        "x-vercel-ip-country-region": "30",
        "x-vercel-ip-country": "UA"
      })
    ),
    { city: "Київ", region: "30", country: "UA" }
  );
  assert.deepEqual(
    locationFromHeaders(new Headers({ "x-vercel-ip-city": "%E0%A4%A" })),
    { city: "%E0%A4%A", region: "", country: "" }
  );
  assert.equal(locationFromHeaders(new Headers()), null);
  assert.equal(
    locationFromHeaders(new Headers({ "x-vercel-ip-country": "UA" })),
    null
  );
  assert.equal(
    locationFromHeaders(new Headers({ "x-vercel-ip-city": "" })),
    null
  );
});
