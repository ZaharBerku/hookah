import { print } from "graphql";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, mocks, src } from "./helpers/load-ts.mjs";

const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server");

let graphqlCalls = 0;
const markCalls = [];
const claimCalls = [];
const telegramBatches = [];
mocks.set("@/lib/strapi", {
  strapiGraphql: async () => {
    graphqlCalls += 1;
    return { errors: [{ message: "offline" }] };
  },
  markOrderNotified: async (orderId, posts, timeoutMs) => {
    markCalls.push({ orderId, posts, timeoutMs });
  },
  claimOrderNotification: async (orderId, timeoutMs) => {
    claimCalls.push({ orderId, timeoutMs });
    return { claimed: true, notified: false };
  }
});
mocks.set("@/lib/telegram", {
  sendTelegramMessages: async (messages) => {
    telegramBatches.push(messages);
    return messages.map((text, index) => ({ messageId: 800 + index, text }));
  }
});
const catalogPublications = [];
const acceptedOrders = [];
mocks.set("@/lib/catalogPublish", {
  publishAfterOrder: (products, orderId) => {
    catalogPublications.push(products);
    acceptedOrders.push(orderId);
  }
});
let clientIp = "1.2.3.4";
mocks.set("@/utils/helpers/getClientIp", { getClientIp: () => clientIp });

const route = load(resolve(src, "app/api/sendOrder/route.ts"));
const { POST } = route;

const post = (body, headers = {}) =>
  POST(
    new NextRequest("http://localhost/api/sendOrder", {
      method: "POST",
      body,
      headers
    })
  );

test("oversized bodies are rejected before parsing", async () => {
  const response = await post(JSON.stringify({ pad: "x".repeat(25_000) }));
  assert.equal(response.status, 413);
  assert.equal(graphqlCalls, 0);
});

test("an oversized body without a declared length is cut off while streaming", async () => {
  let pulled = 0;
  let cancelled = false;
  const body = new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new TextEncoder().encode("x".repeat(1000)));
    },
    cancel() {
      cancelled = true;
    }
  });
  const response = await POST(
    new NextRequest("http://localhost/api/sendOrder", {
      method: "POST",
      body,
      duplex: "half"
    })
  );
  assert.equal(response.status, 413);
  assert.equal(cancelled, true);
  assert.ok(pulled <= 25, `read ${pulled} chunks`);
  assert.equal(graphqlCalls, 0);
});

test("a body split inside multi-byte characters is decoded intact", async () => {
  const name = "Ї".repeat(60);
  const strapi = mocks.get("@/lib/strapi");
  const original = strapi.strapiGraphql;
  const created = [];
  strapi.strapiGraphql = async (query, variables) => {
    const text = print(query);
    if (
      text.includes("GetOrderByKey") ||
      text.includes("GetUnnotifiedOrders")
    ) {
      return { data: { orders: { data: [] } } };
    }
    if (text.includes("GetOrderProducts")) {
      return {
        data: {
          products: {
            data: variables.compositeIds.map((compositeId) => ({
              id: "1",
              attributes: { compositeId, odId: 10, name: "Bamboo" }
            }))
          }
        }
      };
    }
    created.push(variables.data);
    return {
      data: {
        createOrder: {
          data: {
            id: "8",
            attributes: {
              name: variables.data.name,
              lastName: "Petrenko",
              order: [{ name: "Bamboo", price: 300, discount: 0, quantity: 1 }]
            }
          }
        }
      }
    };
  };
  clientIp = "10.0.0.17";
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      name,
      lastName: "Petrenko",
      city: "Kyiv",
      phone: "+380 67 123 45 67",
      warehouses: "Branch 1",
      locale: "uk",
      idempotencyKey: "key-utf8-0000000001",
      items: [{ compositeId: "10-bamboo", quantity: 1 }]
    })
  );
  const body = new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
      controller.close();
    }
  });
  try {
    const response = await POST(
      new NextRequest("http://localhost/api/sendOrder", {
        method: "POST",
        body,
        duplex: "half"
      })
    );
    assert.equal(response.status, 200);
  } finally {
    strapi.strapiGraphql = original;
  }
  assert.equal(created.length, 1);
  assert.equal(created[0].name, name);
});

test("malformed JSON is a validation error", async () => {
  const response = await post("{not json");
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "INVALID_ORDER");
});

let lookupOrders = [];
const strapiResponse = (text, variables) => {
  if (text.includes("GetOrderByKey")) {
    return { data: { orders: { data: lookupOrders } } };
  }
  if (text.includes("GetUnnotifiedOrders")) {
    sweepLookups += 1;
    return { data: { orders: { data: [] } } };
  }
  if (text.includes("GetOrderProducts")) {
    return {
      data: {
        products: {
          data: variables.compositeIds.map((compositeId) => ({
            id: "1",
            attributes: { compositeId, odId: 10, name: "Bamboo" }
          }))
        }
      }
    };
  }
  return orderOutcome();
};
let orderOutcome;
let sweepLookups = 0;
const validOrder = (index) =>
  JSON.stringify({
    name: "Ivan",
    lastName: "Petrenko",
    city: "Kyiv",
    phone: "+380 67 123 45 67",
    warehouses: "Branch 1",
    locale: "uk",
    idempotencyKey: `key-${String(index).padStart(10, "0")}`,
    items: [{ compositeId: "10-bamboo", quantity: 1 }]
  });
const accepted = () => ({
  data: {
    createOrder: {
      data: {
        id: "7",
        attributes: {
          name: "Ivan",
          lastName: "Petrenko",
          phoneNumber: "+380 67 123 45 67",
          address: "Kyiv",
          department: "Branch 1",
          promocode: null,
          promocodeDiscount: 0,
          notifiedAt: null,
          order: [{ name: "Bamboo", price: 300, discount: 0, quantity: 1 }]
        }
      }
    }
  }
});
const outOfStock = () => ({
  errors: [
    {
      message: "Not enough stock",
      extensions: {
        error: { details: { code: "OUT_OF_STOCK", items: [] } }
      }
    }
  ]
});

test("invalid requests never use up the rate limit", async () => {
  clientIp = "5.6.7.8";
  for (let index = 0; index < 12; index += 1) {
    assert.equal((await post("{}")).status, 400);
  }
});

test("only accepted orders count towards the limit of five per window", async () => {
  clientIp = "7.7.7.7";
  mocks.get("@/lib/strapi").strapiGraphql = async (query, variables) =>
    strapiResponse(print(query), variables);
  orderOutcome = outOfStock;
  for (let index = 0; index < 8; index += 1) {
    assert.equal((await post(validOrder(index))).status, 409);
  }
  orderOutcome = accepted;
  const statuses = [];
  for (let index = 100; index < 105; index += 1) {
    statuses.push((await post(validOrder(index))).status);
  }
  assert.deepEqual(statuses, [200, 200, 200, 200, 200]);
  const blocked = await post(validOrder(200));
  assert.equal(blocked.status, 429);
  assert.deepEqual(await blocked.json(), { error: "RATE_LIMITED" });
  assert.ok(Number(blocked.headers.get("retry-after")) > 0);
  clientIp = "9.9.9.9";
  assert.equal((await post(validOrder(300))).status, 200);
});

test("the route declares an explicit duration limit", () => {
  assert.equal(route.maxDuration, 20);
});

test("accepted orders are claimed and marked notified with a short Strapi allowance", async () => {
  clientIp = "11.11.11.11";
  mocks.get("@/lib/strapi").strapiGraphql = async (query, variables) =>
    strapiResponse(print(query), variables);
  orderOutcome = accepted;
  lookupOrders = [];
  markCalls.length = 0;
  claimCalls.length = 0;
  sweepLookups = 0;
  catalogPublications.length = 0;
  acceptedOrders.length = 0;
  assert.equal((await post(validOrder(400))).status, 200);
  assert.equal(catalogPublications.length, 1);
  assert.deepEqual(acceptedOrders, ["7"]);
  assert.ok(catalogPublications[0].length > 0);
  for (const product of catalogPublications[0]) {
    assert.equal(typeof product.compositeId, "string");
  }
  assert.deepEqual(claimCalls, [{ orderId: "7", timeoutMs: 2000 }]);
  assert.equal(markCalls.length, 1);
  assert.equal(markCalls[0].orderId, "7");
  assert.equal(markCalls[0].timeoutMs, 2000);
  assert.deepEqual(
    markCalls[0].posts,
    telegramBatches
      .at(-1)
      .map((text, index) => ({ messageId: 800 + index, text }))
  );
  assert.equal(sweepLookups, 1);
});

test("replays count towards the limit exactly like new orders", async () => {
  clientIp = "12.12.12.12";
  const requests = [];
  mocks.get("@/lib/strapi").strapiGraphql = async (
    query,
    variables,
    timeout
  ) => {
    requests.push({ text: print(query), timeout });
    return strapiResponse(print(query), variables);
  };
  lookupOrders = [
    {
      ...accepted().data.createOrder.data,
      attributes: {
        ...accepted().data.createOrder.data.attributes,
        stockReserved: true,
        notifiedAt: "2026-01-02T03:04:05.000Z",
        requestHash: createHash("sha256")
          .update(
            JSON.stringify({
              items: [["10-bamboo", 1]],
              name: "Ivan",
              lastName: "Petrenko",
              city: "Kyiv",
              phone: "+380 67 123 45 67",
              warehouses: "Branch 1",
              promocode: null
            })
          )
          .digest("hex")
      }
    }
  ];
  telegramBatches.length = 0;
  catalogPublications.length = 0;
  const statuses = [];
  for (let index = 0; index < 5; index += 1) {
    statuses.push((await post(validOrder(500))).status);
  }
  assert.deepEqual(statuses, [200, 200, 200, 200, 200]);
  assert.deepEqual(catalogPublications, [], "a replay moved no stock");
  const lookupsBefore = requests.length;
  const blocked = await post(validOrder(500));
  assert.equal(blocked.status, 429);
  assert.equal(requests.length, lookupsBefore);
  assert.deepEqual(telegramBatches, []);
  lookupOrders = [];
});

test("the lookup after a failed create gets its own allowance", async () => {
  clientIp = "13.13.13.13";
  const timeouts = [];
  mocks.get("@/lib/strapi").strapiGraphql = async (
    query,
    variables,
    timeout
  ) => {
    const text = print(query);
    timeouts.push({
      kind: text.match(/(GetOrderByKey|GetOrderProducts|CreateOrder)/)[1],
      timeout
    });
    if (text.includes("CreateOrder")) throw new Error("aborted");
    return strapiResponse(text, variables);
  };
  assert.equal((await post(validOrder(600))).status, 502);
  const kinds = timeouts.map(({ kind }) => kind);
  assert.deepEqual(kinds, [
    "GetOrderByKey",
    "GetOrderProducts",
    "CreateOrder",
    "GetOrderByKey"
  ]);
  assert.ok(timeouts[0].timeout <= 3000);
  assert.equal(timeouts[3].timeout, 1500);
});

test("an order this request created is refreshed even when its create answer was lost", async () => {
  clientIp = "16.16.16.16";
  let lookups = 0;
  const created = {
    id: "9",
    attributes: {
      ...accepted().data.createOrder.data.attributes,
      order: [
        {
          compositeId: "10-bamboo",
          odId: 10,
          name: "Bamboo",
          price: 300,
          quantity: 1
        }
      ],
      stockReserved: true,
      notifiedAt: "2026-01-02T03:04:05.000Z",
      createdAt: new Date().toISOString()
    }
  };
  mocks.get("@/lib/strapi").strapiGraphql = async (query, variables) => {
    const text = print(query);
    if (text.includes("CreateOrder")) throw new Error("aborted");
    if (text.includes("GetOrderByKey")) {
      lookups += 1;
      return { data: { orders: { data: lookups === 1 ? [] : [created] } } };
    }
    return strapiResponse(text, variables);
  };
  catalogPublications.length = 0;
  acceptedOrders.length = 0;
  assert.equal((await post(validOrder(650))).status, 200);
  assert.equal(lookups, 2);
  assert.deepEqual(catalogPublications, [
    [{ compositeId: "10-bamboo", odId: 10 }]
  ]);
  assert.deepEqual(acceptedOrders, ["9"]);
});

test("rejected attempts stop reaching Strapi after thirty per window", async () => {
  clientIp = "14.14.14.14";
  let strapiCalls = 0;
  mocks.get("@/lib/strapi").strapiGraphql = async (query, variables) => {
    strapiCalls += 1;
    return strapiResponse(print(query), variables);
  };
  orderOutcome = outOfStock;
  const outsideCalls = () =>
    strapiCalls + claimCalls.length + markCalls.length + telegramBatches.length;
  const statuses = [];
  let callsBeforeLimit;
  for (let index = 500; index < 532; index += 1) {
    if (index === 530) callsBeforeLimit = outsideCalls();
    statuses.push((await post(validOrder(index))).status);
  }
  assert.deepEqual(statuses, [...Array(30).fill(409), 429, 429]);
  assert.ok(callsBeforeLimit > 0);
  assert.equal(outsideCalls(), callsBeforeLimit);
});

test("paused orders get 503 before Strapi, Telegram or the rate limiter run", async (t) => {
  clientIp = "15.15.15.15";
  let strapiCalls = 0;
  let ipLookups = 0;
  const ipMock = mocks.get("@/utils/helpers/getClientIp");
  ipMock.getClientIp = () => {
    ipLookups += 1;
    return clientIp;
  };
  mocks.get("@/lib/strapi").strapiGraphql = async (query, variables) => {
    strapiCalls += 1;
    return strapiResponse(print(query), variables);
  };
  orderOutcome = accepted;
  lookupOrders = [];
  claimCalls.length = 0;
  markCalls.length = 0;
  telegramBatches.length = 0;
  t.after(() => {
    delete process.env.ORDERS_PAUSED;
    ipMock.getClientIp = () => clientIp;
  });

  for (const value of ["1", "true", " TRUE "]) {
    process.env.ORDERS_PAUSED = value;
    for (let index = 0; index < 6; index += 1) {
      const response = await post(validOrder(700));
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { error: "ORDERS_PAUSED" });
    }
  }
  assert.equal((await post("{not json")).status, 503);
  assert.equal(strapiCalls, 0);
  assert.equal(ipLookups, 0);
  assert.deepEqual(claimCalls, []);
  assert.deepEqual(markCalls, []);
  assert.deepEqual(telegramBatches, []);

  for (const value of ["0", "false", ""]) {
    process.env.ORDERS_PAUSED = value;
    assert.equal((await post("{not json")).status, 400);
  }
  delete process.env.ORDERS_PAUSED;
  const statuses = [];
  for (let index = 700; index < 705; index += 1) {
    statuses.push((await post(validOrder(index))).status);
  }
  assert.deepEqual(statuses, [200, 200, 200, 200, 200]);
  assert.ok(strapiCalls > 0);
  assert.ok(ipLookups > 0);
});
