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
      customerId: "private"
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

test("a protected checkout refreshes every accepted SKU even when the notification already reflects an edit", async () => {
  const items = [
    { compositeId: "10-coal", quantity: 1 },
    { compositeId: "10-other", quantity: 1 }
  ];
  const sale = {
    ...accepted,
    replayed: false,
    receipt: {
      ...receipt,
      value: 150,
      items: [
        { ...receipt.items[0], item_id: "10-coal" },
        { item_id: "10-other", item_name: "Other", quantity: 1, price: 50 }
      ]
    }
  };
  const notification = {
    notifiedAt: "2026-12-29T09:12:00.000Z",
    order: [
      { ...items[0], odId: 10, name: "Coal", salePricing: { unitKop: 10000 } }
    ]
  };
  globalThis.fetch = async () => Response.json({ ...sale, notification });
  const response = await post({
    ...checkout,
    items,
    expectedTotal: undefined,
    pricingVersion: 1,
    quoteId: "Q".repeat(43),
    packingState: "none",
    expectedGoodsKop: 15000,
    expectedTotalKop: 15000
  });
  assert.deepEqual(await response.json(), sale);
  assert.deepEqual(published, [
    [[{ compositeId: "10-coal", odId: 10 }, { compositeId: "10-other" }], "42"]
  ]);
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

test("an authorized retry finishes a pending delivery without a sweep or publication", async () => {
  const { submitCheckout } = load(resolve(src, "lib/checkoutV2.ts"));
  const notification = {
    name: "Buyer",
    lastName: "Example",
    phoneNumber: checkout.phone,
    address: checkout.city,
    department: checkout.warehouses,
    order: [{ compositeId: "sku", name: "Coal", quantity: 1, price: 100 }]
  };
  globalThis.fetch = async () => Response.json({ ...accepted, notification });
  const events = [];
  const response = await submitCheckout(
    new NextRequest(origin + "/api/sendOrder", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-customer-action": "1",
        cookie,
        origin
      }
    }),
    checkout,
    "127.0.0.1",
    {
      onOrderAccepted: () => events.push("publish"),
      canSweep: () => true,
      graphql: () => events.push("sweep"),
      delivery: {
        timeLeft: () => 60000,
        callMs: 2000,
        claimNotification: async (id, { parts }) => {
          events.push(["claim", id, parts.length]);
          return {
            delivery: {
              state: "next",
              id: "a",
              part: 1,
              total: 1,
              attempt: "b",
              text: "pending part"
            }
          };
        },
        sendPart: async (text) => {
          events.push(["send", text]);
          return 123;
        },
        recordPart: async (id, { messageId }) => {
          events.push(["record", id, messageId]);
          return { state: "done" };
        }
      }
    }
  );
  assert.deepEqual(await response.json(), accepted);
  assert.deepEqual(events, [
    ["claim", "42", 1],
    ["send", "pending part"],
    ["record", "42", 123]
  ]);
});

test("a disabled storefront never forwards account proof when submitting a guest checkout", async () => {
  process.env.CUSTOMER_ACCOUNT_ENABLED = "false";
  await post(checkout);
  assert.equal(calls[0].body.customerSessionDigest, undefined);
  assert.equal(calls[0].body.accountCookiePresent, true);
});

test("a retired attempt reaches the form without private order data", async () => {
  globalThis.fetch = async () =>
    Response.json(
      { error: "ATTEMPT_UNUSED", ...accepted, customerId: "private" },
      { status: 409 }
    );
  const response = await post(checkout);
  assert.equal(response.status, 409);
  assert.deepEqual(await response.json(), { error: "ATTEMPT_UNUSED" });
});

test("protected cost checkout passes exact amounts, separate packing and actionable quote errors", async () => {
  const order = {
    ...checkout,
    expectedTotal: 143.45,
    promocode: "WINTER",
    promoQuoteId: "a".repeat(64)
  };
  const paid = {
    ...receipt,
    value: 143.45,
    packing: 20,
    items: [{ ...receipt.items[0], price: 123.45 }]
  };
  globalThis.fetch = async (_, init) => {
    calls.push(JSON.parse(init.body));
    return Response.json({
      ...accepted,
      receipt: { ...paid, promoTerms: "private" }
    });
  };
  const response = await post(order);
  assert.equal(response.status, 200);
  assert.deepEqual(calls[0].checkout, order);
  assert.deepEqual(await response.json(), { ...accepted, receipt: paid });
  for (const failure of [
    { error: "PROMOCODE_CHANGED" },
    { error: "TOTAL_CHANGED", expectedTotal: 144.45 }
  ]) {
    globalThis.fetch = async () =>
      Response.json({ ...failure, promoTerms: "private" }, { status: 409 });
    const refused = await post(order);
    assert.equal(refused.status, 409);
    assert.deepEqual(await refused.json(), failure);
  }
  for (const patch of [
    { expectedTotal: 143.451 },
    { promoQuoteId: "invalid" }
  ]) {
    assert.equal((await post({ ...order, ...patch })).status, 400);
  }
});

test("personal consent is exclusive and a replacement shows only confirmed public price fields", async () => {
  const quoted = {
    ...checkout,
    expectedTotal: undefined,
    pricingVersion: 1,
    quoteId: "Q".repeat(43),
    packingState: "none",
    expectedGoodsKop: 10000,
    expectedTotalKop: 10000
  };
  for (const conflict of [
    { expectedTotal: 100 },
    { promoQuoteId: "a".repeat(64) },
    { expectedTotalKop: null },
    { pricingVersion: undefined },
    { packingState: "unknown" },
    { packingKop: 9 }
  ])
    assert.equal((await post({ ...quoted, ...conflict })).status, 400);
  assert.equal(calls.length, 0);
  assert.equal((await post(quoted)).status, 200);
  assert.equal(calls[0].body.checkout.quoteId, quoted.quoteId);
  const quote = {
    pricingVersion: 1,
    quoteId: "N".repeat(43),
    termsVersion: "c".repeat(64),
    issuedAt: Date.now(),
    expiresAt: Date.now() + 60000,
    choice: "personal",
    lines: [
      {
        ...checkout.items[0],
        lineId: 1,
        unitKop: 9000,
        lineKop: 9000,
        benefitLabel: "personal",
        notice: null
      }
    ],
    goodsKop: 9000,
    savingsKop: 1000,
    personalSavingsKop: 1000,
    regularKop: 10000,
    packingKop: 0,
    totalKop: 9000,
    packingState: "none",
    canSubmit: true,
    alternatives: []
  };
  globalThis.fetch = async () =>
    Response.json(
      { error: "TOTAL_CHANGED", quote: { ...quote, rule: "secret" } },
      { status: 409 }
    );
  const result = await post(quoted);
  assert.equal(result.status, 409);
  assert.deepEqual(await result.json(), { error: "TOTAL_CHANGED", quote });
});
