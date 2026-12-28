import { print } from "graphql";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { beforeEach, test } from "node:test";

import { createFakeCms, refusedByTelegram } from "./helpers/fake-cms.mjs";
import { load, mocks, src } from "./helpers/load-ts.mjs";

const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server");

const SECRET = "test-cron-secret-0123456789";
const OPEN = "В обробці";
let graphqlCalls;
let cms;
let sent;
let orders;
let telegramReady;
let sendFailures;
let recordFailures;

mocks.set("@/lib/strapi", {
  strapiGraphql: async (query, variables, timeoutMs) => {
    graphqlCalls.push({ text: print(query), variables, timeoutMs });
    const found = orders.get(variables.documentId);
    return { data: { orders: { data: found ? [found] : [] } } };
  },
  claimOrderNotification: (orderId, claim) => cms.claim(orderId, claim),
  recordOrderPart: async (orderId, outcome) => {
    if (recordFailures.has(orderId)) throw new Error("record failed");
    return cms.record(orderId, outcome);
  }
});
mocks.set("@/lib/telegram", {
  NOTIFY_TIMEOUT_MS: 8000,
  sendTelegramMessage: async (text) => {
    const failure = sendFailures.get(sent.push(text));
    if (failure) throw failure;
    return 700 + sent.length;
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
  graphqlCalls.length + cms.claims.length + sent.length;
const registered = () => cms.registered.map(({ orderId }) => orderId);

beforeEach((t) => {
  graphqlCalls = [];
  cms = createFakeCms();
  sent = [];
  orders = new Map();
  telegramReady = true;
  sendFailures = new Map();
  recordFailures = new Set();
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
  assert.equal(sent.length, 1);
});

test("a body that is not 1..10 distinct lowercase alphanumeric document ids is a bad request", async () => {
  const attempt = "a".repeat(24);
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
    { ids: Array.from({ length: 11 }, (_, index) => docId(index + 1)) },
    { ids: ["doc1", "doc2"], resolve: { part: 1, attempt, messageId: 5 } },
    { ids: ["doc1"], resolve: { part: 0, attempt, messageId: 5 } },
    { ids: ["doc1"], resolve: { part: 1, attempt } },
    { ids: ["doc1"], resolve: { part: 1, attempt, messageId: "5" } },
    { ids: ["doc1"], resolve: { part: 1, messageId: 5 } },
    { ids: ["doc1"], resolve: { part: 1, attempt: "1", messageId: null } }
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
  assert.equal(sent.length, 1);
  const [text] = sent;
  assert.match(text, /№ 5/);
  assert.match(text, /📅 Замовлення від 10\.12\.2026/);
  assert.match(
    text,
    /href="https:\/\/cms\.example\.com\/admin\/content-manager\/collection-types\/api::order\.order\/doc5"/
  );
  assert.doesNotMatch(text, /cms\.example\.com\/\//);
  assert.deepEqual(cms.registered, [
    { orderId: "5", posts: [{ messageId: 701, text, snapshot: undefined }] }
  ]);
});

test("the numeric id reaches the CMS and the document id the admin link", async () => {
  orders.set("abc123def", {
    ...order(42),
    id: "42",
    attributes: { ...order(42).attributes, documentId: "abc123def" }
  });
  const response = await authorized({ ids: ["abc123def"] });
  assert.deepEqual(await response.json(), {
    results: [{ id: "abc123def", orderId: "42", outcome: "sent" }]
  });
  const [text] = sent;
  assert.match(text, /№ 42/);
  assert.match(text, /\/collection-types\/api::order\.order\/abc123def"/);
  assert.doesNotMatch(text, /order-telegram/);
  assert.deepEqual(registered(), ["42"]);
});

test("without STRAPI_URL or a document id the post has no admin link", async () => {
  orders.set(docId(6), order(6));
  orders.set(docId(7), order(7, { documentId: undefined }));
  delete process.env.STRAPI_URL;
  await authorized({ ids: [docId(6)] });
  process.env.STRAPI_URL = "https://cms.example.com";
  await authorized({ ids: [docId(7)] });
  assert.equal(sent.length, 2);
  for (const text of sent) {
    assert.doesNotMatch(text, /Відкрити в адмінці|<a /);
    assert.match(text, /№ [67]/);
  }
  assert.deepEqual(registered(), ["6", "7"]);
});

test("a legacy order without a last name, discount or reservation is reposted", async () => {
  orders.set(docId(2), legacyOrder(2));
  const response = await authorized({ ids: [docId(2)] });
  assert.deepEqual(await response.json(), {
    results: [{ id: docId(2), orderId: "2", outcome: "sent" }]
  });
  const [text] = sent;
  assert.match(text, /Old bowl/);
  assert.match(text, /📅 Замовлення від 05\.01\.2026/);
  assert.doesNotMatch(text, /undefined|null|NaN/);
  assert.deepEqual(registered(), ["2"]);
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
  assert.equal(sent.length, 0);
  assert.deepEqual(registered(), []);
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
  assert.equal(sent.length, 1);
  assert.deepEqual(registered(), ["7"]);
  assert.match(graphqlCalls[0].text, /\bstockReserved\b/);
});

test("a failed send does not stop the next orders", async () => {
  for (const id of [1, 2, 3]) orders.set(docId(id), order(id));
  sendFailures.set(2, refusedByTelegram());
  const response = await authorized({ ids: [1, 2, 3].map(docId) });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    results: [
      { id: docId(1), orderId: "1", outcome: "sent" },
      {
        id: docId(2),
        orderId: "2",
        outcome: "failed",
        reason: "SEND",
        part: 1
      },
      { id: docId(3), orderId: "3", outcome: "sent" }
    ]
  });
  assert.deepEqual(registered(), ["1", "3"]);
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

test("an outcome that could not be saved is reported with the message id", async () => {
  orders.set(docId(1), order(1));
  orders.set(docId(2), order(2));
  recordFailures.add("1");
  const response = await authorized({ ids: [1, 2].map(docId) });
  const { results } = await response.json();
  assert.match(results[0].attempt, /^[a-f0-9]{24}$/);
  assert.deepEqual(results, [
    {
      id: docId(1),
      orderId: "1",
      outcome: "failed",
      reason: "MARK",
      part: 1,
      attempt: results[0].attempt,
      messageIds: [701]
    },
    { id: docId(2), orderId: "2", outcome: "sent" }
  ]);
  assert.equal(sent.length, 2);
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

const longOrder = (id, overrides = {}) =>
  order(id, {
    order: Array.from({ length: 14 }, (_, index) => ({
      name: `Item ${index} ${"x".repeat(230)}`,
      price: 300,
      discount: 0,
      quantity: 1
    })),
    ...overrides
  });

test("a refused second part is sent alone by the next call, as it was first rendered", async () => {
  orders.set(docId(1), longOrder(1));
  sendFailures.set(2, refusedByTelegram());
  let response = await authorized({ ids: [docId(1)] });
  assert.deepEqual((await response.json()).results, [
    { id: docId(1), orderId: "1", outcome: "failed", reason: "SEND", part: 2 }
  ]);
  const [, refused] = sent;

  orders.set(docId(1), order(1, { status: "Vykonano" }));
  response = await authorized({ ids: [docId(1)] });
  assert.deepEqual((await response.json()).results, [
    { id: docId(1), orderId: "1", outcome: "sent" }
  ]);
  assert.equal(sent.length, 3);
  assert.equal(sent[2], refused);
  const [{ posts }] = cms.registered;
  assert.deepEqual(
    posts.map(({ messageId }) => messageId),
    [701, 703]
  );
});

test("a part with an unknown outcome waits for the operator's decision", async () => {
  orders.set(docId(1), longOrder(1));
  sendFailures.set(2, new Error("Telegram request timed out"));
  const uncertain = (attempt) => ({
    id: docId(1),
    orderId: "1",
    outcome: "failed",
    reason: "UNCERTAIN",
    part: 2,
    attempt
  });
  const repost = async (resolve) => {
    const response = await authorized({ ids: [docId(1)], resolve });
    return (await response.json()).results[0];
  };
  const first = await repost();
  const { attempt } = first;
  assert.match(attempt, /^[a-f0-9]{24}$/);
  assert.deepEqual(first, uncertain(attempt));
  assert.deepEqual(await repost(), uncertain(attempt));
  assert.equal(sent.length, 2);
  for (const wrong of [
    { part: 1, attempt, messageId: 702 },
    { part: 2, attempt: "f".repeat(24), messageId: 702 },
    { part: 2, attempt, messageId: 9 }
  ]) {
    assert.equal((await repost(wrong)).reason, "CONFLICT");
  }
  const right = { part: 2, attempt, messageId: 702 };
  assert.equal((await repost(right)).outcome, "sent");
  assert.equal(sent.length, 2);
  assert.deepEqual(
    cms.registered[0].posts.map(({ messageId }) => messageId),
    [701, 702]
  );

  orders.set(docId(2), order(2));
  sendFailures.set(3, new Error("Telegram request timed out"));
  const [lost] = (await (await authorized({ ids: [docId(2)] })).json()).results;
  const response = await authorized({
    ids: [docId(2)],
    resolve: { part: 1, attempt: lost.attempt, messageId: null }
  });
  assert.equal((await response.json()).results[0].outcome, "sent");
  assert.equal(sent.length, 4);
  assert.equal(sent[3], sent[2]);
});

test("an order that cannot be rendered is reported as bad data, not as a Telegram failure", async () => {
  const line = { price: 300, discount: 0, quantity: 1 };
  orders.set(
    docId(1),
    order(1, {
      order: [
        { ...line, name: "Known", id: 4, odId: 12, compositeId: "12-known" },
        { ...line, name: "Unknown" }
      ]
    })
  );
  orders.set(
    docId(2),
    order(2, { order: [{ ...line, name: "Many", id: 4, quantity: 21 }] })
  );
  orders.set(
    docId(3),
    order(3, { order: [{ ...line, name: "x".repeat(5000) }] })
  );
  const response = await authorized({ ids: [1, 2, 3].map(docId) });
  assert.deepEqual(
    (await response.json()).results.map(({ outcome, reason }) => [
      outcome,
      reason
    ]),
    Array(3).fill(["failed", "DATA"])
  );
  assert.deepEqual(sent, []);
  assert.deepEqual(registered(), []);
});

const deps = (overrides = {}, delivery = {}) => ({
  loadOrder: async (id) => order(Number(id.slice(3))),
  delivery: {
    claimNotification: cms.claim,
    sendPart: async (text) => 100 + sent.push(text),
    recordPart: cms.record,
    callMs: 5000,
    timeLeft: () => 58_000,
    ...delivery
  },
  pauseMs: 3200,
  sleep: async () => {},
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
  const results = await repostOrders(
    [1, 2].map(docId),
    deps(
      {
        loadOrder: async (id) => {
          clock += 18_000;
          return order(Number(id.slice(3)));
        }
      },
      { timeLeft: () => 58_000 - clock }
    )
  );
  assert.deepEqual(results, [
    { id: docId(1), orderId: "1", outcome: "sent" },
    { id: docId(2), orderId: "2", outcome: "skipped", reason: "TIME" }
  ]);
  assert.equal(sent.length, 1);
});

test("an order the normal flow is sending right now is left to it", async () => {
  const parts = [{ text: "from the checkout" }];
  await cms.claim("1", { owner: "checkout", parts });
  const [result] = await repostOrders([docId(1)], deps());
  assert.deepEqual(result, {
    id: docId(1),
    orderId: "1",
    outcome: "skipped",
    reason: "CLAIMED"
  });
  assert.deepEqual(sent, []);
});

test("no order is started without the time to look it up, send it and record it", async () => {
  let clock = 0;
  const results = await repostOrders(
    [1, 2, 3, 4].map(docId),
    deps(
      {
        sleep: async (ms) => {
          clock += ms + 12_000;
        }
      },
      { timeLeft: () => 58_000 - clock }
    )
  );
  assert.deepEqual(results, [
    { id: docId(1), orderId: "1", outcome: "sent" },
    { id: docId(2), orderId: "2", outcome: "sent" },
    { id: docId(3), outcome: "skipped", reason: "TIME" },
    { id: docId(4), outcome: "skipped", reason: "TIME" }
  ]);
  assert.equal(sent.length, 2);
});

test("no pause is started when the next order would not fit after it", async () => {
  const pauses = [];
  let clock = 0;
  const results = await repostOrders(
    [1, 2, 3].map(docId),
    deps(
      { sleep: async (ms) => pauses.push(ms) },
      {
        sendPart: async (text) => {
          clock = 58_000 - (3200 + 5000 + 4 * 5000 + 4000) + 1;
          return 100 + sent.push(text);
        },
        timeLeft: () => 58_000 - clock
      }
    )
  );
  assert.deepEqual(
    results.map(({ outcome, reason }) => reason ?? outcome),
    ["sent", "TIME", "TIME"]
  );
  assert.deepEqual(pauses, []);
});

test("an old order whose lines are damaged is bad data, even without product ids", async () => {
  const line = { name: "Old bowl", price: 150, quantity: 2 };
  const damaged = [
    {},
    "not json",
    null,
    [],
    [null],
    [{ ...line, name: " " }],
    [{ ...line, name: null }],
    [{ ...line, price: null }],
    [{ ...line, price: "" }],
    [{ ...line, price: -1 }],
    [{ ...line, price: "abc" }],
    [{ ...line, quantity: 0 }],
    [{ ...line, quantity: 1.5 }],
    [{ ...line, quantity: undefined }],
    [{ ...line, discount: "half" }],
    [{ ...line, discount: 101 }],
    [line, { ...line, quantity: -1 }]
  ];
  for (const [index, items] of damaged.entries()) {
    const id = index + 1;
    orders.set(docId(id), order(id, { order: items }));
    const response = await authorized({ ids: [docId(id)] });
    const [{ outcome, reason }] = (await response.json()).results;
    assert.deepEqual(
      [outcome, reason],
      ["failed", "DATA"],
      JSON.stringify(items)
    );
  }
  assert.deepEqual(sent, []);
  const valid = [
    { ...line, price: "150", quantity: "2", discount: null },
    { ...line, price: 0, quantity: 3, discount: "10" }
  ];
  orders.set(docId(50), order(50, { order: valid }));
  await authorized({ ids: [docId(50)] });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /<b>Загальна сума:<\/b> 300 грн/);
});

test("an old order without product ids keeps the limits of a new one", async () => {
  const line = { name: "Old bowl", price: "150", quantity: "1" };
  const repostWith = async (id, items) => {
    orders.set(docId(id), order(id, { order: items }));
    const response = await authorized({ ids: [docId(id)] });
    const [{ outcome, reason }] = (await response.json()).results;
    return reason ?? outcome;
  };
  for (const [index, items] of [
    [{ ...line, quantity: 21 }],
    [{ ...line, quantity: "21" }],
    [line, { ...line, price: 0, quantity: 30 }],
    Array(21).fill(line)
  ].entries()) {
    assert.equal(await repostWith(index + 1, items), "DATA");
  }
  assert.deepEqual(sent, []);
  assert.deepEqual(cms.registered, []);

  for (const [index, items] of [
    [{ ...line, quantity: 20 }],
    [{ ...line, price: 0, quantity: "20" }],
    Array(20).fill({ ...line, quantity: 20 })
  ].entries()) {
    assert.equal(await repostWith(index + 11, items), "sent");
  }
  const lines = [...sent.join("").matchAll(/<b>Кількість:<\/b> (\d+)/g)];
  assert.deepEqual(
    lines.map(([, quantity]) => quantity),
    Array(22).fill("20")
  );
});

test("reposting a legacy order carries its odId in the display snapshot", async () => {
  orders.set(docId(21), legacyOrder(21));
  const response = await authorized({ ids: [docId(21)] });
  assert.equal(response.status, 200);
  const [post] = cms.registered[0].posts;
  assert.equal(post.snapshot?.version, 1);
  const [line] = post.snapshot.lines;
  assert.equal(line.odId, 12);
  assert.equal(line.compositeId, null);
  assert.equal(line.discount, 0);
  assert.match(post.text, /Old bowl/);
});
