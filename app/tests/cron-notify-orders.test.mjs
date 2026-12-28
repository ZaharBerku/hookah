import { print } from "graphql";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { beforeEach, test } from "node:test";

import { load, mocks, src } from "./helpers/load-ts.mjs";

const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server");

const SECRET = "test-cron-secret-0123456789";
let graphqlCalls;
let claimCalls;
let markCalls;
let telegramBatches;
let unnotifiedResponse;
let telegramReady;

mocks.set("@/lib/strapi", {
  strapiGraphql: async (query, variables, timeoutMs) => {
    graphqlCalls.push({ text: print(query), variables, timeoutMs });
    return typeof unnotifiedResponse === "function"
      ? unnotifiedResponse()
      : unnotifiedResponse;
  },
  claimOrderNotification: async (orderId, timeoutMs) => {
    claimCalls.push({ orderId, timeoutMs });
    return { claimed: true, notified: false };
  },
  markOrderNotified: async (orderId, posts, timeoutMs) => {
    markCalls.push({ orderId, posts, timeoutMs });
  }
});
mocks.set("@/lib/telegram", {
  sendTelegramMessages: async (messages) => {
    telegramBatches.push(messages.map(({ text }) => text));
    return messages.map((post, index) => ({
      ...post,
      messageId: 700 + telegramBatches.length * 10 + index
    }));
  },
  telegramConfigured: () => telegramReady
});

const route = load(resolve(src, "app/api/cron/notify-orders/route.ts"));

const order = (id) => ({
  id,
  attributes: {
    name: "Ivan",
    lastName: "Petrenko",
    phoneNumber: "+380 67 123 45 67",
    address: "Kyiv",
    department: "Branch 1",
    promocode: null,
    promocodeDiscount: 0,
    notifiedAt: null,
    notifyClaimedAt: null,
    order: [{ name: "Bamboo", price: 300, discount: 0, quantity: 1 }]
  }
});
const unnotified = (...ids) => ({
  data: { orders: { data: ids.map(order) } }
});

const call = (authorization) =>
  route.GET(
    new NextRequest("http://localhost/api/cron/notify-orders", {
      headers: authorization === undefined ? {} : { authorization }
    })
  );

const outsideCalls = () =>
  graphqlCalls.length +
  claimCalls.length +
  markCalls.length +
  telegramBatches.length;

beforeEach(() => {
  graphqlCalls = [];
  claimCalls = [];
  markCalls = [];
  telegramBatches = [];
  unnotifiedResponse = unnotified();
  telegramReady = true;
  process.env.CRON_SECRET = SECRET;
  delete process.env.ORDERS_PAUSED;
});

test("the route is never cached and has room for a full sweep", () => {
  assert.equal(route.dynamic, "force-dynamic");
  assert.equal(route.maxDuration, 60);
});

test("without CRON_SECRET every request is refused before any work", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const value of [undefined, ""]) {
    if (value === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = value;
    for (const header of [undefined, "Bearer ", "Bearer undefined"]) {
      const response = await call(header);
      assert.equal(response.status, 503);
      assert.deepEqual(await response.json(), { error: "NOT_CONFIGURED" });
    }
  }
  assert.equal(outsideCalls(), 0);
});

test("a missing or wrong bearer token is unauthorized", async () => {
  for (const header of [
    undefined,
    "",
    SECRET,
    `bearer ${SECRET}`,
    `Bearer ${SECRET}x`,
    `Bearer ${SECRET.slice(0, -1)}`,
    "Bearer other"
  ]) {
    const response = await call(header);
    assert.equal(response.status, 401, String(header));
    assert.deepEqual(await response.json(), { error: "UNAUTHORIZED" });
  }
  assert.equal(outsideCalls(), 0);
});

test("paused orders make the sweep a no-op", async () => {
  process.env.ORDERS_PAUSED = "true";
  unnotifiedResponse = unnotified("3");
  const response = await call(`Bearer ${SECRET}`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    skipped: "ORDERS_PAUSED"
  });
  assert.equal(outsideCalls(), 0);
});

test("missing Telegram settings make the sweep a no-op", async (t) => {
  t.mock.method(console, "error", () => {});
  telegramReady = false;
  unnotifiedResponse = unnotified("3");
  const response = await call(`Bearer ${SECRET}`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    skipped: "TELEGRAM_NOT_CONFIGURED"
  });
  assert.equal(outsideCalls(), 0);
});

test("an authorized call sends every unnotified order and answers without personal data", async () => {
  unnotifiedResponse = unnotified("3", "4");
  const response = await call(`Bearer ${SECRET}`);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.deepEqual(body, {
    ok: true,
    found: 2,
    sent: 2,
    skipped: 0,
    failed: 0
  });
  assert.doesNotMatch(JSON.stringify(body), /Ivan|Petrenko|\+380|Kyiv/);
  assert.equal(graphqlCalls.length, 1);
  assert.match(graphqlCalls[0].text, /GetUnnotifiedOrders/);
  assert.equal(graphqlCalls[0].variables.limit, 20);
  assert.equal(graphqlCalls[0].timeoutMs, 10_000);
  assert.deepEqual(claimCalls, [
    { orderId: "3", timeoutMs: 5000 },
    { orderId: "4", timeoutMs: 5000 }
  ]);
  assert.deepEqual(
    markCalls.map(({ orderId }) => orderId),
    ["3", "4"]
  );
  assert.equal(telegramBatches.length, 2);
  assert.match(telegramBatches[0][0], /№ 3/);
  assert.deepEqual(
    markCalls.map(({ posts }) => posts),
    [
      [{ messageId: 710, text: telegramBatches[0][0] }],
      [{ messageId: 720, text: telegramBatches[1][0] }]
    ]
  );
  assert.deepEqual(
    markCalls.map(({ timeoutMs }) => timeoutMs),
    [5000, 5000]
  );
});

test("a swept courier order is announced with its address and the query reads it", async () => {
  const courier = order("5");
  Object.assign(courier.attributes, {
    department: null,
    deliveryType: "courier",
    street: "Khreshchatyk",
    house: "22",
    apartment: "5"
  });
  unnotifiedResponse = { data: { orders: { data: [courier] } } };
  const response = await call(`Bearer ${SECRET}`);
  assert.equal(response.status, 200);
  for (const field of ["deliveryType", "street", "house", "apartment"]) {
    assert.match(graphqlCalls[0].text, new RegExp(`\\b${field}\\b`));
  }
  assert.match(
    telegramBatches[0][0],
    /<b>Адреса:<\/b> Khreshchatyk, буд\. 22, кв\. 5/
  );
});

test("nothing to send is a quiet success", async () => {
  const response = await call(`Bearer ${SECRET}`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    ok: true,
    found: 0,
    sent: 0,
    skipped: 0,
    failed: 0
  });
  assert.equal(telegramBatches.length, 0);
});

test("a failed lookup or delivery is reported as an upstream error", async (t) => {
  t.mock.method(console, "error", () => {});
  unnotifiedResponse = () => {
    throw new Error("strapi down");
  };
  let response = await call(`Bearer ${SECRET}`);
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "UPSTREAM_ERROR" });

  unnotifiedResponse = { errors: [{ message: "Forbidden" }] };
  response = await call(`Bearer ${SECRET}`);
  assert.equal(response.status, 502);

  unnotifiedResponse = unnotified("3");
  const telegram = mocks.get("@/lib/telegram");
  const original = telegram.sendTelegramMessages;
  telegram.sendTelegramMessages = async () => {
    throw new Error("telegram down");
  };
  try {
    response = await call(`Bearer ${SECRET}`);
  } finally {
    telegram.sendTelegramMessages = original;
  }
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), {
    ok: false,
    found: 1,
    sent: 0,
    skipped: 0,
    failed: 1
  });
  assert.deepEqual(markCalls, []);
});

test("vercel.json in the app root schedules the route once a day", () => {
  const config = JSON.parse(
    readFileSync(new URL("../vercel.json", import.meta.url), "utf8")
  );
  assert.deepEqual(
    config.crons.map(({ path }) => path),
    ["/api/cron/notify-orders"]
  );
  const [minute, hour, ...rest] = config.crons[0].schedule.split(" ");
  assert.match(minute, /^\d+$/);
  assert.match(hour, /^\d+$/);
  assert.deepEqual(rest, ["*", "*", "*"]);
  assert.ok(
    existsSync(resolve(src, "app/api/cron/notify-orders/route.ts")),
    "the scheduled path has a route handler"
  );
});

test("a sweep the CMS turns away as busy fails after one request", async (t) => {
  t.mock.method(console, "error", () => {});
  const strapi = mocks.get("@/lib/strapi");
  const original = strapi.strapiGraphql;
  strapi.strapiGraphql = load(resolve(src, "lib/strapi.ts")).strapiGraphql;
  t.after(() => {
    strapi.strapiGraphql = original;
  });
  const sent = t.mock.method(globalThis, "fetch", async () =>
    Response.json(
      { errors: [{ message: "busy" }] },
      { status: 503, headers: { "Retry-After": "1" } }
    )
  );
  const response = await call(`Bearer ${SECRET}`);
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "UPSTREAM_ERROR" });
  assert.equal(sent.mock.callCount(), 1);
});
