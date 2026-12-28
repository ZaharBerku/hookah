import { print } from "graphql";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { beforeEach, test } from "node:test";

import { load, mocks, src } from "./helpers/load-ts.mjs";

const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server");

const SECRET = "test-cron-secret-0123456789";
const OPEN = "В обробці";
let graphqlCalls;
let markCalls;
let telegramBatches;
let orders;
let telegramReady;
let sendFailures;
let markFailures;

mocks.set("@/lib/strapi", {
  strapiGraphql: async (query, variables, timeoutMs) => {
    graphqlCalls.push({ text: print(query), variables, timeoutMs });
    const found = orders.get(variables.documentId);
    return { data: { orders: { data: found ? [found] : [] } } };
  },
  markOrderNotified: async (orderId, posts, timeoutMs) => {
    markCalls.push({ orderId, posts, timeoutMs });
    if (markFailures.has(orderId)) throw new Error("mark failed");
  }
});
mocks.set("@/lib/telegram", {
  sendTelegramMessages: async (messages) => {
    telegramBatches.push(messages.map(({ text }) => text));
    if (sendFailures.has(telegramBatches.length)) {
      throw new Error("Telegram is down");
    }
    return messages.map((post, index) => ({
      ...post,
      messageId: 700 + telegramBatches.length * 10 + index
    }));
  },
  telegramConfigured: () => telegramReady
});

const route = load(resolve(src, "app/api/cron/repost-orders/route.ts"));
const { repostOrders } = load(resolve(src, "lib/repostOrders.ts"));

const docId = (id) => `doc${id}`;
const order = (id, overrides = {}) => ({
  id: String(id),
  attributes: {
    documentId: docId(id),
    name: "Ivan",
    lastName: "Petrenko",
    phoneNumber: "+380 67 123 45 67",
    address: "Kyiv",
    department: "Branch 1",
    deliveryType: "warehouse",
    street: null,
    house: null,
    apartment: null,
    promocode: null,
    promocodeDiscount: 0,
    postedAt: null,
    stockReserved: true,
    status: OPEN,
    createdAt: "2026-12-10T10:00:00.000Z",
    order: [{ name: "Bamboo", price: 300, discount: 0, quantity: 1 }],
    ...overrides
  }
});
const legacyOrder = (id) =>
  order(id, {
    lastName: null,
    deliveryType: null,
    stockReserved: null,
    idempotencyKey: null,
    createdAt: "2026-01-05T08:30:00.000Z",
    order: JSON.stringify([
      { name: "Old bowl", price: 150, quantity: 2, numberOf: 4, odId: 12 }
    ])
  });

const call = (authorization, body) =>
  route.POST(
    new NextRequest("http://localhost/api/cron/repost-orders", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(authorization === undefined ? {} : { authorization })
      },
      body: typeof body === "string" ? body : JSON.stringify(body)
    })
  );
const authorized = (body) => call(`Bearer ${SECRET}`, body);

const outsideCalls = () =>
  graphqlCalls.length + markCalls.length + telegramBatches.length;

beforeEach((t) => {
  graphqlCalls = [];
  markCalls = [];
  telegramBatches = [];
  orders = new Map();
  telegramReady = true;
  sendFailures = new Set();
  markFailures = new Set();
  process.env.CRON_SECRET = SECRET;
  process.env.REPOST_PAUSE_MS = "0";
  process.env.STRAPI_URL = "https://cms.example.com/";
  t.mock.method(console, "error", () => {});
});

test("the route is never cached and has room for a full batch", () => {
  assert.equal(route.dynamic, "force-dynamic");
  assert.equal(route.maxDuration, 60);
});

test("without CRON_SECRET every request is refused before any work", async () => {
  delete process.env.CRON_SECRET;
  for (const header of [undefined, "Bearer ", "Bearer undefined"]) {
    const response = await call(header, { ids: [docId(1)] });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { error: "NOT_CONFIGURED" });
  }
  assert.equal(outsideCalls(), 0);
});

test("a missing or wrong bearer token is unauthorized", async () => {
  for (const header of [undefined, "", SECRET, `Bearer ${SECRET}x`]) {
    const response = await call(header, { ids: [docId(1)] });
    assert.equal(response.status, 401, String(header));
    assert.deepEqual(await response.json(), { error: "UNAUTHORIZED" });
  }
  assert.equal(outsideCalls(), 0);
});

test("without Telegram settings the route answers 503", async () => {
  telegramReady = false;
  orders.set(docId(1), order(1));
  const response = await authorized({ ids: [docId(1)] });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { error: "TELEGRAM_NOT_CONFIGURED" });
  assert.equal(outsideCalls(), 0);
});

test("a paused shop does not stop an operator repost", async () => {
  process.env.ORDERS_PAUSED = "true";
  orders.set(docId(1), order(1));
  const response = await authorized({ ids: [docId(1)] });
  delete process.env.ORDERS_PAUSED;
  assert.equal(response.status, 200);
  assert.equal(telegramBatches.length, 1);
});

test("a body that is not 1..10 distinct lowercase alphanumeric document ids is a bad request", async () => {
  const bodies = [
    "not json",
    null,
    {},
    { ids: [] },
    { ids: "doc1" },
    { ids: [7] },
    { ids: [""] },
    { ids: ["DocUpper1"] },
    { ids: ["doc-1"] },
    { ids: ["a".repeat(65)] },
    { ids: ["doc1", "doc1"] },
    { ids: Array.from({ length: 11 }, (_, index) => docId(index + 1)) }
  ];
  for (const body of bodies) {
    const response = await authorized(body);
    assert.equal(response.status, 400, JSON.stringify(body));
    assert.deepEqual(await response.json(), { error: "INVALID_BODY" });
  }
  assert.equal(outsideCalls(), 0);
});

test("an open order is sent with its date and admin link, then registered", async () => {
  orders.set(docId(5), order(5));
  const response = await authorized({ ids: [docId(5)] });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    results: [{ id: docId(5), orderId: "5", outcome: "sent" }]
  });
  assert.equal(graphqlCalls.length, 1);
  assert.match(graphqlCalls[0].text, /orders_connection/);
  assert.match(graphqlCalls[0].text, /postedAt/);
  assert.match(graphqlCalls[0].text, /documentId/);
  assert.deepEqual(graphqlCalls[0].variables, { documentId: docId(5) });
  assert.equal(telegramBatches.length, 1);
  const [text] = telegramBatches[0];
  assert.match(text, /№ 5/);
  assert.match(text, /📅 Замовлення від 10\.12\.2026/);
  assert.match(
    text,
    /href="https:\/\/cms\.example\.com\/admin\/content-manager\/collection-types\/api::order\.order\/doc5"/
  );
  assert.doesNotMatch(text, /cms\.example\.com\/\//);
  assert.equal(markCalls.length, 1);
  assert.equal(markCalls[0].orderId, "5");
  assert.deepEqual(markCalls[0].posts, [{ messageId: 710, text }]);
});

test("the numeric id reaches the mark call and the document id the admin link", async () => {
  orders.set("abc123def", {
    ...order(42),
    id: "42",
    attributes: { ...order(42).attributes, documentId: "abc123def" }
  });
  const response = await authorized({ ids: ["abc123def"] });
  assert.deepEqual(await response.json(), {
    results: [{ id: "abc123def", orderId: "42", outcome: "sent" }]
  });
  const [text] = telegramBatches[0];
  assert.match(text, /№ 42/);
  assert.match(text, /\/collection-types\/api::order\.order\/abc123def"/);
  assert.doesNotMatch(text, /order-telegram/);
  assert.equal(markCalls[0].orderId, "42");
});

test("without STRAPI_URL or a document id the post has no admin link", async () => {
  orders.set(docId(6), order(6));
  orders.set(docId(7), order(7, { documentId: undefined }));
  delete process.env.STRAPI_URL;
  await authorized({ ids: [docId(6)] });
  process.env.STRAPI_URL = "https://cms.example.com";
  await authorized({ ids: [docId(7)] });
  assert.equal(telegramBatches.length, 2);
  for (const [text] of telegramBatches) {
    assert.doesNotMatch(text, /Відкрити в адмінці|<a /);
    assert.match(text, /№ [67]/);
  }
  assert.equal(markCalls.length, 2);
});

test("a legacy order without a last name, discount or reservation is reposted", async () => {
  orders.set(docId(2), legacyOrder(2));
  const response = await authorized({ ids: [docId(2)] });
  assert.deepEqual(await response.json(), {
    results: [{ id: docId(2), orderId: "2", outcome: "sent" }]
  });
  const [text] = telegramBatches[0];
  assert.match(text, /Old bowl/);
  assert.match(text, /📅 Замовлення від 05\.01\.2026/);
  assert.doesNotMatch(text, /undefined|null|NaN/);
  assert.equal(markCalls.length, 1);
});

test("the generated enum name of the open status counts as open", async () => {
  orders.set(docId(3), order(3, { status: "V_obrobczi" }));
  const response = await authorized({ ids: [docId(3)] });
  assert.deepEqual(await response.json(), {
    results: [{ id: docId(3), orderId: "3", outcome: "sent" }]
  });
});

test("missing, posted and closed orders are skipped without a Telegram call", async () => {
  orders.set(docId(2), order(2, { postedAt: "2026-12-11T10:00:00.000Z" }));
  orders.set(docId(3), order(3, { status: "Виконано" }));
  orders.set(docId(4), order(4, { status: "Скасовано" }));
  orders.set(docId(5), order(5, { status: "Відправлено" }));
  const response = await authorized({ ids: [1, 2, 3, 4, 5].map(docId) });
  assert.deepEqual(await response.json(), {
    results: [
      { id: docId(1), outcome: "skipped", reason: "NOT_FOUND" },
      {
        id: docId(2),
        orderId: "2",
        outcome: "skipped",
        reason: "ALREADY_POSTED"
      },
      { id: docId(3), orderId: "3", outcome: "skipped", reason: "NOT_OPEN" },
      { id: docId(4), orderId: "4", outcome: "skipped", reason: "NOT_OPEN" },
      { id: docId(5), orderId: "5", outcome: "skipped", reason: "NOT_OPEN" }
    ]
  });
  assert.equal(telegramBatches.length, 0);
  assert.equal(markCalls.length, 0);
});

test("an order whose stock was never reserved is skipped without a Telegram call", async () => {
  orders.set(docId(6), order(6, { stockReserved: false }));
  orders.set(docId(7), order(7));
  const response = await authorized({ ids: [docId(6), docId(7)] });
  assert.deepEqual(await response.json(), {
    results: [
      {
        id: docId(6),
        orderId: "6",
        outcome: "skipped",
        reason: "NOT_RESERVED"
      },
      { id: docId(7), orderId: "7", outcome: "sent" }
    ]
  });
  assert.equal(telegramBatches.length, 1);
  assert.deepEqual(
    markCalls.map((mark) => mark.orderId),
    ["7"]
  );
  assert.match(graphqlCalls[0].text, /\bstockReserved\b/);
});

test("a failed send does not stop the next orders", async () => {
  for (const id of [1, 2, 3]) orders.set(docId(id), order(id));
  sendFailures.add(2);
  const response = await authorized({ ids: [1, 2, 3].map(docId) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    results: [
      { id: docId(1), orderId: "1", outcome: "sent" },
      { id: docId(2), orderId: "2", outcome: "failed", reason: "SEND" },
      { id: docId(3), orderId: "3", outcome: "sent" }
    ]
  });
  assert.deepEqual(
    markCalls.map(({ orderId }) => orderId),
    ["1", "3"]
  );
});

test("a failed lookup is reported and does not stop the next orders", async () => {
  orders.set(docId(2), order(2));
  const original = mocks.get("@/lib/strapi").strapiGraphql;
  mocks.get("@/lib/strapi").strapiGraphql = async (
    query,
    variables,
    timeout
  ) => {
    if (variables.documentId === docId(1)) throw new Error("Strapi is down");
    return original(query, variables, timeout);
  };
  try {
    const response = await authorized({ ids: [1, 2].map(docId) });
    assert.deepEqual(await response.json(), {
      results: [
        { id: docId(1), outcome: "failed", reason: "LOOKUP" },
        { id: docId(2), orderId: "2", outcome: "sent" }
      ]
    });
  } finally {
    mocks.get("@/lib/strapi").strapiGraphql = original;
  }
});

test("a mark failure after a send reports the message ids", async () => {
  orders.set(docId(1), order(1));
  orders.set(docId(2), order(2));
  markFailures.add("1");
  const response = await authorized({ ids: [1, 2].map(docId) });
  assert.deepEqual(await response.json(), {
    results: [
      {
        id: docId(1),
        orderId: "1",
        outcome: "failed",
        reason: "MARK",
        messageIds: [710]
      },
      { id: docId(2), orderId: "2", outcome: "sent" }
    ]
  });
  assert.equal(telegramBatches.length, 2);
});

test("the response carries no personal data", async () => {
  orders.set(docId(1), order(1));
  orders.set(docId(2), order(2, { postedAt: "2026-12-11T10:00:00.000Z" }));
  const response = await authorized({ ids: [1, 2].map(docId) });
  assert.doesNotMatch(
    JSON.stringify(await response.json()),
    /Ivan|Petrenko|\+380|Kyiv/
  );
});

const deps = (overrides = {}) => ({
  loadOrder: async (id) => order(Number(id.slice(3))),
  send: async (messages) =>
    messages.map((post, index) => ({ ...post, messageId: 100 + index })),
  markPosted: async () => {},
  pauseMs: 3200,
  sleep: async () => {},
  now: () => 0,
  ...overrides
});

test("orders are separated by a pause and the last one is not followed by one", async () => {
  const pauses = [];
  const results = await repostOrders(
    [1, 2, 3].map(docId),
    deps({ sleep: async (ms) => pauses.push(ms) })
  );
  assert.equal(results.length, 3);
  assert.deepEqual(pauses, [3200, 3200]);
});

test("no pause follows an order that was not sent", async () => {
  const pauses = [];
  await repostOrders(
    [1, 2].map(docId),
    deps({
      loadOrder: async () => null,
      sleep: async (ms) => pauses.push(ms)
    })
  );
  assert.deepEqual(pauses, []);
});

test("an order whose lookup used up the time is skipped without a send", async () => {
  let clock = 0;
  const sent = [];
  const results = await repostOrders(
    [1, 2].map(docId),
    deps({
      loadOrder: async (id) => {
        clock += 23_000;
        return order(Number(id.slice(3)));
      },
      send: async (messages) => {
        sent.push(messages);
        return [{ ...messages[0], messageId: 1 }];
      },
      now: () => clock
    })
  );
  assert.deepEqual(results, [
    { id: docId(1), orderId: "1", outcome: "sent" },
    { id: docId(2), orderId: "2", outcome: "skipped", reason: "TIME" }
  ]);
  assert.equal(sent.length, 1);
});

test("an order the normal flow is sending right now is left to it", async () => {
  const now = Date.parse("2026-12-14T10:00:00.000Z");
  const sent = [];
  const claimedAt = (secondsAgo) =>
    new Date(now - secondsAgo * 1000).toISOString();
  const stored = {
    1: order(1, { notifiedAt: null, notifyClaimedAt: claimedAt(30) }),
    2: order(2, { notifiedAt: null, notifyClaimedAt: claimedAt(300) }),
    3: order(3, {
      notifiedAt: claimedAt(20),
      notifyClaimedAt: claimedAt(30)
    })
  };
  const results = await repostOrders(
    [1, 2, 3].map(docId),
    deps({
      loadOrder: async (id) => stored[Number(id.slice(3))],
      send: async (messages) => {
        sent.push(messages);
        return [{ ...messages[0], messageId: 1 }];
      },
      now: () => now
    })
  );
  assert.deepEqual(results, [
    { id: docId(1), orderId: "1", outcome: "skipped", reason: "CLAIMED" },
    { id: docId(2), orderId: "2", outcome: "sent" },
    { id: docId(3), orderId: "3", outcome: "sent" }
  ]);
  assert.equal(sent.length, 2);
});

test("new sends stop when less than twenty seconds of the minute remain", async () => {
  let clock = 0;
  const sent = [];
  const results = await repostOrders(
    [1, 2, 3, 4].map(docId),
    deps({
      send: async (messages) => {
        sent.push(messages);
        return [{ ...messages[0], messageId: 1 }];
      },
      sleep: async (ms) => {
        clock += ms + 22_000;
      },
      now: () => clock
    })
  );
  assert.deepEqual(results, [
    { id: docId(1), orderId: "1", outcome: "sent" },
    { id: docId(2), orderId: "2", outcome: "sent" },
    { id: docId(3), outcome: "skipped", reason: "TIME" },
    { id: docId(4), outcome: "skipped", reason: "TIME" }
  ]);
  assert.equal(sent.length, 2);
});

test("reposting a legacy order carries its odId in the display snapshot", async () => {
  orders.set(docId(21), legacyOrder(21));
  const response = await authorized({ ids: [docId(21)] });
  assert.equal(response.status, 200);
  const [post] = markCalls[0].posts;
  assert.equal(post.snapshot?.version, 1);
  const [line] = post.snapshot.lines;
  assert.equal(line.odId, 12);
  assert.equal(line.compositeId, null);
  assert.equal(line.discount, 0);
  assert.match(post.text, /Old bowl/);
});
