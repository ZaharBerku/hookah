import { NextRequest } from "next/server.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { load, mocks, src } from "./helpers/load-ts.mjs";

const origin = "https://shop.test";
const guest = "G".repeat(43);
const buyer = "A".repeat(43);
const cookie = "__Host-order=" + guest + "; __Host-customer=" + buyer;
const key = "v2." + "K".repeat(43);
const checkout = {
  version: 2,
  idempotencyKey: key,
  name: "Buyer",
  lastName: "Example",
  city: "Kyiv",
  phone: "+380 67 012 34 56",
  locale: "uk",
  deliveryType: "warehouse",
  warehouses: "Branch 1",
  items: [{ compositeId: "sku", quantity: 1 }],
  expectedTotal: 100,
  contactMode: "call"
};
const receipt = {
  transaction_id: "42",
  value: 100,
  currency: "UAH",
  items: [{ item_id: "sku", item_name: "Coal", quantity: 1, price: 100 }]
};
const accepted = {
  ok: true,
  receipt,
  ref: "R".repeat(43),
  revision: 1,
  status: "В обробці",
  replayed: true
};
const realFetch = globalThis.fetch;
const original = { ...process.env };
const calls = [];
const published = [];
const hash = (value) => createHash("sha256").update(value).digest("hex");
mocks.set("@/utils/helpers/getClientIp", {
  getClientIp: async () => "192.0.2.101"
});
mocks.set("@/lib/catalogPublish", {
  publishAfterOrder: (...args) => published.push(args)
});
const post = (body, headers = {}) =>
  load(resolve(src, "app/api/sendOrder/route.ts")).POST(
    new NextRequest(origin + "/api/sendOrder", {
      method: "POST",
      body: JSON.stringify(body),
      headers: {
        "content-type": "application/json",
        "x-customer-action": "1",
        origin,
        cookie,
        ...headers
      }
    })
  );
beforeEach(() => {
  Object.assign(process.env, {
    STRAPI_URL: "http://127.0.0.1:1337",
    ORDER_PORTAL_ENABLED: "true",
    ORDER_PORTAL_API_TOKEN: "portal",
    CUSTOMER_ACCOUNT_ENABLED: "true",
    CUSTOMER_ACCOUNT_API_TOKEN: "account",
    API_TOKEN: "legacy"
  });
  calls.length = published.length = 0;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), init });
    return Response.json({
      ...accepted,
      customerId: "private",
      notification: { phoneNumber: "private" }
    });
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of [
    "STRAPI_URL",
    "ORDER_PORTAL_ENABLED",
    "ORDER_PORTAL_API_TOKEN",
    "CUSTOMER_ACCOUNT_ENABLED",
    "CUSTOMER_ACCOUNT_API_TOKEN",
    "API_TOKEN",
    "ORDERS_PAUSED"
  ]) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

test("lost checkout response is recovered with both server cookies and no repeated publication or private metadata", async () => {
  const response = await post(checkout);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), accepted);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "http://127.0.0.1:1337/api/orders/portal/submit");
  assert.equal(calls[0].body.sessionDigest, hash(guest));
  assert.equal(calls[0].body.customerSessionDigest, hash(buyer));
  assert.equal(calls[0].init.headers.Authorization, "Bearer portal");
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.redirect, "error");
  assert.deepEqual(published, []);
});

test("private submissions never downgrade when cookies, configuration or the submitted version are missing", async () => {
  for (const headers of [
    { origin: "" },
    { "sec-fetch-site": "cross-site" },
    { cookie: "" },
    { "x-customer-action": "" }
  ]) {
    assert.ok((await post(checkout, headers)).status >= 400);
  }
  assert.ok((await post({ ...checkout, version: undefined })).status >= 400);
  assert.ok(
    (await post({ ...checkout, version: 1, idempotencyKey: "legacy123" }))
      .status >= 400
  );
  delete process.env.ORDER_PORTAL_API_TOKEN;
  assert.equal((await post(checkout)).status, 503);
  assert.equal(calls.length, 0);
});

test("pause and rollback prohibit creation while still allowing protected recovery", async () => {
  process.env.ORDERS_PAUSED = "true";
  assert.equal((await post(checkout)).status, 200);
  assert.equal(calls.at(-1).body.paused, true);
  delete process.env.ORDERS_PAUSED;
  process.env.ORDER_PORTAL_ENABLED = "false";
  assert.equal((await post(checkout)).status, 200);
  assert.equal(calls.at(-1).body.paused, true);
});

test("a legacy lookup cannot leak a protected receipt, status or trigger notification", async () => {
  const { placeOrder } = load(resolve(src, "lib/placeOrder.ts"));
  const { name, lastName, city, phone, locale, warehouses, items } = checkout;
  const input = {
    name,
    lastName,
    city,
    phone,
    locale,
    warehouses,
    items,
    idempotencyKey: "legacy123"
  };
  const result = await placeOrder(input, {
    graphql: async () => ({
      data: {
        orders: {
          data: [
            {
              id: "42",
              attributes: {
                requestHash: "v2." + "b".repeat(64),
                status: "Виконано",
                stockReserved: true
              }
            }
          ]
        }
      }
    })
  });
  assert.deepEqual(result, { status: 403, body: { error: "ORDER_ACCESS" } });
  assert.equal(calls.length, 0);
});

test("stripped private form markers and old pending keys cannot start a legacy purchase", async () => {
  const { name, lastName, city, phone, locale, warehouses, items } = checkout;
  const legacy = {
    name,
    lastName,
    city,
    phone,
    locale,
    warehouses,
    items,
    idempotencyKey: "legacy123"
  };
  const stripped = await post(legacy, { cookie: "" });
  assert.equal(stripped.status, 400);
  assert.equal(calls.length, 0);
  const { placeOrder } = load(resolve(src, "lib/placeOrder.ts"));
  let lookups = 0;
  const result = await placeOrder(legacy, {
    recoveryOnly: true,
    graphql: async () => {
      lookups++;
      return { data: { orders: { data: [] } } };
    }
  });
  assert.equal(lookups, 1);
  assert.deepEqual(result, { status: 409, body: { error: "ATTEMPT_CHANGED" } });
});
