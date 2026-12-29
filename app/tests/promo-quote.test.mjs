import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, afterEach, test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { NextRequest } = appRequire("next/server");
const path = resolve(src, "app/api/promocode/route.ts");
const input = {
  name: "WINTER",
  items: [{ compositeId: "101-x", quantity: 2 }]
};
const cost = {
  mode: "cost",
  name: input.name,
  quoteId: "a".repeat(64),
  lines: [
    { ...input.items[0], unitKop: 12345, totalKop: 24690, status: "cost" }
  ],
  goodsKop: 24690,
  packingKop: 2000,
  totalKop: 26690,
  regularKop: 50000
};
const percent = {
  mode: "percent",
  promocode: {
    name: input.name,
    discount: 12,
    minAmount: 1,
    numberOfUses: 2,
    dateStart: "2020-01-01",
    dateEnd: "2099-01-01",
    categories: { data: [{ attributes: { name: "coal" } }] }
  }
};
const oldUrl = process.env.STRAPI_URL;
const oldToken = process.env.API_TOKEN;
const originalFetch = globalThis.fetch;
const answers = [];
const requests = [];
let ip = 0;
const load = createLoader({
  "@/utils/helpers/getClientIp": { getClientIp: () => "10.0.0." + ip }
});
beforeEach(() => {
  ip++;
  requests.length = answers.length = 0;
  process.env.STRAPI_URL = "http://localhost:1337";
  process.env.API_TOKEN = "server-only";
  globalThis.fetch = async (url, init) => {
    requests.push({ url, init });
    const response = answers.shift();
    if (response instanceof Error) throw response;
    return response;
  };
});
afterEach(() => {
  globalThis.fetch = originalFetch;
  if (oldUrl === undefined) delete process.env.STRAPI_URL;
  else process.env.STRAPI_URL = oldUrl;
  if (oldToken === undefined) delete process.env.API_TOKEN;
  else process.env.API_TOKEN = oldToken;
});

const post = async (body = input, headers = {}) => {
  assert.ok(existsSync(path), "the Next promo quote route is missing");
  const response = await load(path).POST(
    new NextRequest("http://localhost/api/promocode", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "browser",
        ...headers
      },
      body: typeof body === "string" ? body : JSON.stringify(body)
    })
  );
  assert.equal(response.headers.get("cache-control"), "no-store");
  return response;
};

test("the cart store and price displays keep zod out of the initial client bundle", () => {
  let loaded = false;
  const loadClient = createLoader({
    "@/componets/atoms": {},
    "@/componets/molecules": {},
    "@/componets/organisms": {},
    "@/hooks": {},
    "@/utils/helpers": {},
    "@/utils/navigation": {},
    get zod() {
      loaded = true;
      return appRequire("zod");
    }
  });
  for (const file of [
    "stores/cart.ts",
    "componets/organisms/CartCard/index.tsx",
    "componets/organisms/OrderAmount/index.tsx",
    "componets/molecules/Modals/ModalProductAddToCart/index.tsx"
  ]) {
    loadClient(resolve(src, file));
    assert.equal(loaded, false, file);
  }
});

test("the quote proxy uses only server credentials and whitelists sale fields in both modes", async () => {
  const extra = { purchasePrice: 3, supplier: "hidden", codes: ["secret"] };
  answers.push(
    Response.json({
      ...cost,
      ...extra,
      lines: [{ ...cost.lines[0], ...extra }]
    }),
    Response.json({
      ...percent,
      ...extra,
      promocode: {
        ...percent.promocode,
        ...extra,
        categories: { data: [{ attributes: { name: "coal", ...extra } }] }
      }
    })
  );
  for (const expected of [cost, percent]) {
    const response = await post();
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), expected);
    const { url, init } = requests.at(-1);
    assert.equal(url, "http://localhost:1337/api/orders/promo-quote");
    assert.equal(init.method, "POST");
    assert.equal(init.cache, "no-store");
    assert.equal(init.headers.Authorization, "Bearer server-only");
    assert.ok(init.signal instanceof AbortSignal);
    assert.deepEqual(JSON.parse(init.body), input);
  }
});

test("the quote proxy caps streamed and declared body sizes and rejects invalid or extra fields", async () => {
  assert.equal((await post(input, { "Content-Length": "30000" })).status, 413);
  assert.equal((await post("x".repeat(30000))).status, 413);
  for (const invalid of [
    "{",
    null,
    { ...input, name: " " },
    { ...input, name: "A".repeat(101) },
    { ...input, name: "abc\0def" },
    { ...input, cost: 12 },
    { ...input, items: [] },
    { ...input, items: Array(21).fill(input.items[0]) },
    { ...input, items: [{ ...input.items[0], price: 1 }] },
    { ...input, items: [{ compositeId: "c".repeat(201), quantity: 1 }] },
    { ...input, items: [{ compositeId: "c", quantity: 1.5 }] },
    { ...input, items: [{ compositeId: "c", quantity: 0 }] },
    { ...input, items: Array(11).fill(input.items[0]) }
  ])
    assert.equal((await post(invalid)).status, 400);
  assert.equal(requests.length, 0);
});

test("the quote proxy exposes known business errors without raw upstream details", async () => {
  for (const error of [
    "PROMOCODE_MIN_AMOUNT",
    "PROMOCODE_INVALID",
    "OUT_OF_STOCK",
    "INVALID_ORDER"
  ]) {
    answers.push(
      Response.json(
        {
          error: {
            message: "secret",
            details: { code: error, minAmount: 40, purchasePrice: 24 }
          }
        },
        { status: 400 }
      )
    );
    const response = await post();
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), {
      error,
      ...(error === "PROMOCODE_MIN_AMOUNT" && { minAmount: 40 })
    });
  }
  for (const response of [
    new Error("server-only"),
    new Response("server-only"),
    Response.json({ ...cost, name: "OTHER" }),
    Response.json({ ...cost, totalKop: 1 }),
    Response.json({ ...cost, lines: [{ ...cost.lines[0], quantity: 4 }] }),
    Response.json({
      ...cost,
      lines: [{ ...cost.lines[0], compositeId: "other" }]
    }),
    Response.json({ ...cost, lines: [{ ...cost.lines[0], totalKop: 12300 }] }),
    Response.json({ ...cost, quoteId: "forged" }),
    Response.json({ ...cost, packingKop: 0.03 }),
    Response.json({
      ...percent,
      promocode: { ...percent.promocode, name: "OTHER" }
    }),
    Response.json({ error: { details: { code: "secret" } } }, { status: 403 })
  ]) {
    answers.push(response);
    const result = await post();
    assert.equal(result.status, 502);
    assert.deepEqual(await result.json(), { error: "UPSTREAM_ERROR" });
  }
});

test("the quote proxy retries only a marked busy response once within a bounded wait", async () => {
  const busy = (headers) => new Response("secret", { status: 503, headers });
  const marked = { "Retry-After": "0", "X-Request-Not-Started": "1" };
  answers.push(busy(marked), Response.json(cost));
  assert.deepEqual(await (await post()).json(), cost);
  assert.equal(requests.length, 2);
  assert.equal(requests[0].init.body, requests[1].init.body);
  answers.push(
    busy(marked),
    busy(marked),
    busy({ "Retry-After": "1" }),
    busy({ "X-Request-Not-Started": "1" })
  );
  for (const expected of [4, 5, 6]) {
    const response = await post();
    assert.equal(response.status, 503);
    assert.equal(requests.length, expected);
    assert.doesNotMatch(await response.text(), /secret/);
  }
});

test("the quote proxy limits checks by IP before upstream requests", async () => {
  for (let i = 0; i < 30; i++) {
    answers.push(Response.json(cost));
    assert.equal((await post()).status, 200);
  }
  const rejected = await post();
  assert.equal(rejected.status, 429);
  assert.ok(Number(rejected.headers.get("Retry-After")) > 0);
  assert.equal(requests.length, 30);
  ip++;
  answers.push(Response.json(cost));
  assert.equal((await post()).status, 200);
});

test("the quote proxy fails closed without a server token and skips retries that exceed the timeout", async () => {
  delete process.env.API_TOKEN;
  assert.equal((await post()).status, 502);
  assert.equal(requests.length, 0);
  process.env.API_TOKEN = "test-server";
  const { strapiPromoQuote } = load(resolve(src, "lib/strapi.ts"));
  answers.push(
    new Response("busy", {
      status: 503,
      headers: { "Retry-After": "1", "X-Request-Not-Started": "1" }
    })
  );
  assert.equal((await strapiPromoQuote(input, 100)).status, 503);
  assert.equal(requests.length, 1);
});
