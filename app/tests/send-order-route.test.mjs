import { print } from "graphql";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { beforeEach, test } from "node:test";

import { createFakeCms } from "./helpers/fake-cms.mjs";
import { load, mocks, src } from "./helpers/load-ts.mjs";

const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server");

const strapiClient = load(resolve(src, "lib/strapi.ts"));
let graphqlCalls = 0;
let delivery;
let callTimeouts;
let sent;
let onSend;
beforeEach(() => {
  delivery = createFakeCms();
  callTimeouts = [];
  sent = [];
  onSend = () => {};
});
mocks.set("@/lib/strapi", {
  MIN_MUTATION_MS: strapiClient.MIN_MUTATION_MS,
  strapiGraphql: async () => {
    graphqlCalls += 1;
    return { errors: [{ message: "offline" }] };
  },
  claimOrderNotification: (orderId, claim, timeoutMs) => {
    callTimeouts.push(timeoutMs);
    return delivery.claim(orderId, claim);
  },
  recordOrderPart: (orderId, outcome, timeoutMs) => {
    callTimeouts.push(timeoutMs);
    return delivery.record(orderId, outcome);
  }
});
mocks.set("@/lib/telegram", {
  NOTIFY_TIMEOUT_MS: 8000,
  sendTelegramMessage: async (text, timeoutMs) => {
    onSend(timeoutMs);
    return 799 + sent.push(text);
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
      return { data: { orders: { data: [] }, claimed: { data: [] } } };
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
    return { data: { orders: { data: [] }, claimed: { data: [] } } };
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
  assert.deepEqual(delivery.claims, ["7"]);
  assert.deepEqual(callTimeouts, [2000, 2000]);
  assert.equal(sent.length, 1);
  assert.deepEqual(delivery.registered, [
    {
      orderId: "7",
      posts: [{ messageId: 800, text: sent[0], snapshot: undefined }]
    }
  ]);
  assert.equal(sweepLookups, 1);
});

test("a slow Telegram leaves the rest of a long order to a later sender and the order still answers in time", async (t) => {
  clientIp = "11.11.11.12";
  const startedAt = Date.now();
  let elapsed = 0;
  t.mock.method(Date, "now", () => startedAt + elapsed);
  t.mock.method(console, "error", () => {});
  mocks.get("@/lib/strapi").strapiGraphql = async (query, variables) => {
    elapsed += 1500;
    return strapiResponse(print(query), variables);
  };
  orderOutcome = () => {
    const order = accepted();
    order.data.createOrder.data.attributes.order = Array.from(
      { length: 14 },
      (_, index) => ({
        name: `Item ${index} ${"x".repeat(230)}`,
        price: 300,
        discount: 0,
        quantity: 1
      })
    );
    return order;
  };
  lookupOrders = [];
  sweepLookups = 0;
  const allowances = [];
  onSend = (timeoutMs) => {
    allowances.push(timeoutMs);
    elapsed += timeoutMs;
  };
  const response = await post(validOrder(401));
  assert.equal(response.status, 200);
  assert.deepEqual(
    (({ ok, notified }) => ({ ok, notified }))(await response.json()),
    { ok: true, notified: false }
  );
  assert.deepEqual(allowances, [8000]);
  assert.ok(elapsed < route.maxDuration * 1000, `${elapsed} ms`);
  assert.deepEqual(delivery.partsOf("7"), ["sent", "waiting"]);
  assert.deepEqual(delivery.registered, []);
  assert.equal(sweepLookups, 0);
});

test("a body that arrived slowly takes its time from the delivery, not from the order", async (t) => {
  clientIp = "11.11.11.13";
  const startedAt = Date.now();
  let elapsed = 0;
  t.mock.method(Date, "now", () => startedAt + elapsed);
  t.mock.method(console, "error", () => {});
  mocks.get("@/lib/strapi").strapiGraphql = async (query, variables) => {
    elapsed += 1500;
    return strapiResponse(print(query), variables);
  };
  orderOutcome = accepted;
  lookupOrders = [];
  sweepLookups = 0;
  onSend = (timeoutMs) => {
    elapsed += timeoutMs;
  };
  const slowly = (ms, body) =>
    new ReadableStream({
      pull(controller) {
        elapsed += ms;
        controller.enqueue(new TextEncoder().encode(body));
        controller.close();
      }
    });
  for (const [bodyMs, notified, attempt] of [
    [0, true, 402],
    [8000, false, 403]
  ]) {
    elapsed = 0;
    sent = [];
    delivery = createFakeCms();
    const response = await POST(
      new NextRequest("http://localhost/api/sendOrder", {
        method: "POST",
        body: slowly(bodyMs, validOrder(attempt)),
        duplex: "half"
      })
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).notified, notified);
    assert.equal(sent.length, notified ? 1 : 0);
    assert.ok(elapsed < route.maxDuration * 1000 - 1000, `${elapsed} ms`);
  }
});

test("replays answer past the limit of new orders until the attempts run out", async () => {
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
  orderOutcome = accepted;
  lookupOrders = [];
  const created = [];
  for (let index = 0; index < 6; index += 1) {
    created.push((await post(validOrder(500 + index))).status);
  }
  assert.deepEqual(created, [200, 200, 200, 200, 200, 429]);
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
  sent.length = 0;
  catalogPublications.length = 0;
  const statuses = [];
  for (let index = 0; index < 24; index += 1) {
    statuses.push((await post(validOrder(500))).status);
  }
  assert.deepEqual(statuses, Array(24).fill(200));
  assert.deepEqual(catalogPublications, [], "a replay moved no stock");
  const lookupsBefore = requests.length;
  const blocked = await post(validOrder(500));
  assert.equal(blocked.status, 429);
  assert.equal(requests.length, lookupsBefore);
  assert.deepEqual(sent, []);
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
  const outsideCalls = () => strapiCalls + callTimeouts.length + sent.length;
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
  assert.deepEqual(callTimeouts, []);
  assert.deepEqual(sent, []);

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

const refuse = () =>
  new Response(JSON.stringify({ errors: [{ message: "busy" }] }), {
    status: 503,
    headers: { "Retry-After": "1" }
  });
const refuseUnstarted = () => {
  const response = refuse();
  response.headers.set("X-Request-Not-Started", "1");
  return response;
};

// Keeps orders the way the CMS does: one per idempotency key, a repeat is an error.
const stubCms = (t, { ip, intercept = () => undefined, callMs = 0 }) => {
  const cms = { elapsed: 0, calls: [], timeouts: [], orders: [] };
  const startedAt = Date.now();
  const strapi = mocks.get("@/lib/strapi");
  const original = { graphql: strapi.strapiGraphql, clientIp };
  t.after(() => {
    strapi.strapiGraphql = original.graphql;
    clientIp = original.clientIp;
  });
  clientIp = ip;
  strapi.strapiGraphql = strapiClient.strapiGraphql;
  t.mock.method(console, "error", () => {});
  t.mock.method(console, "warn", () => {});
  t.mock.method(Date, "now", () => startedAt + cms.elapsed);
  let timeoutMs;
  t.mock.method(AbortSignal, "timeout", (ms) => {
    timeoutMs = ms;
    return new AbortController().signal;
  });
  t.mock.method(globalThis, "setTimeout", (run, ms) => {
    cms.elapsed += ms;
    queueMicrotask(run);
  });
  const store = (data) => {
    if (cms.orders.some((o) => o.idempotencyKey === data.idempotencyKey)) {
      return { errors: [{ message: "This attribute must be unique" }] };
    }
    cms.orders.push(data);
    return accepted();
  };
  t.mock.method(globalThis, "fetch", async (_url, init) => {
    const { query, variables } = JSON.parse(init.body);
    const kind = query.match(/(?:query|mutation) (\w+)/)[1];
    cms.calls.push({ kind, variables });
    cms.timeouts.push({ kind, ms: timeoutMs });
    const attempt = cms.calls.filter((call) => call.kind === kind).length;
    const takes =
      typeof callMs === "function" ? callMs({ kind, attempt }) : callMs;
    cms.elapsed += Math.min(takes, timeoutMs);
    const intercepted = intercept({ kind, attempt, variables, store });
    if (takes > timeoutMs) {
      if (kind === "CreateOrder" && !intercepted) store(variables.data);
      throw new DOMException("timed out", "TimeoutError");
    }
    if (intercepted) return intercepted;
    if (kind === "CreateOrder") return Response.json(store(variables.data));
    if (kind === "GetOrderByKey") {
      const found = cms.orders.filter(
        (o) => o.idempotencyKey === variables.key
      );
      return Response.json({
        data: {
          orders: {
            data: found.map(({ requestHash }) => ({
              id: "7",
              attributes: {
                ...accepted().data.createOrder.data.attributes,
                requestHash,
                stockReserved: true,
                createdAt: new Date(startedAt).toISOString()
              }
            }))
          }
        }
      });
    }
    return Response.json(strapiResponse(query, variables));
  });
  cms.count = (kind) => cms.calls.filter((call) => call.kind === kind).length;
  cms.createTimeouts = () =>
    cms.timeouts
      .filter(({ kind }) => kind === "CreateOrder")
      .map(({ ms }) => ms);
  return cms;
};

for (const [index, kind] of ["GetOrderByKey", "GetOrderProducts"].entries()) {
  test(`an order goes through when the CMS turns ${kind} away once`, async (t) => {
    const cms = stubCms(t, {
      ip: `21.0.0.${index}`,
      intercept: (call) =>
        call.kind === kind && call.attempt === 1 ? refuse() : undefined
    });
    const response = await post(validOrder(800 + index));
    assert.equal(response.status, 200);
    assert.equal(cms.count(kind), 2);
    assert.equal(cms.count("CreateOrder"), 1);
    assert.equal(cms.orders.length, 1);
    assert.equal(sent.length, 1);
  });
}

test("a create turned away once is sent again with the same key and makes one order", async (t) => {
  const cms = stubCms(t, {
    ip: "21.0.0.10",
    intercept: ({ kind, attempt }) =>
      kind === "CreateOrder" && attempt === 1 ? refuseUnstarted() : undefined
  });
  const response = await post(validOrder(810));
  assert.equal(response.status, 200);
  const creates = cms.calls.filter(({ kind }) => kind === "CreateOrder");
  assert.equal(creates.length, 2);
  assert.deepEqual(creates[0], creates[1]);
  assert.equal(creates[0].variables.data.idempotencyKey, "key-0000000810");
  assert.equal(cms.orders.length, 1);
  assert.equal(sent.length, 1);
});

test("a create that ran behind a 503 is replayed, not repeated", async (t) => {
  const cms = stubCms(t, {
    ip: "21.0.0.11",
    intercept: ({ kind, attempt, variables, store }) => {
      if (kind !== "CreateOrder" || attempt !== 1) return undefined;
      store(variables.data);
      return refuse();
    }
  });
  const response = await post(validOrder(811));
  assert.equal(response.status, 200);
  assert.equal((await response.json()).ok, true);
  assert.equal(cms.count("CreateOrder"), 1);
  assert.equal(cms.count("GetOrderByKey"), 2);
  assert.equal(cms.orders.length, 1);
  assert.deepEqual(delivery.claims, ["7"]);
  assert.equal(sent.length, 1);
});

test("the lookup after a lost create answer is sent again when turned away", async (t) => {
  const cms = stubCms(t, {
    ip: "21.0.0.16",
    intercept: ({ kind, attempt, variables, store }) => {
      if (kind === "CreateOrder") {
        store(variables.data);
        throw new TypeError("fetch failed");
      }
      return kind === "GetOrderByKey" && attempt === 2 ? refuse() : undefined;
    }
  });
  const response = await post(validOrder(816));
  assert.equal(response.status, 200);
  assert.equal(cms.count("CreateOrder"), 1);
  assert.equal(cms.count("GetOrderByKey"), 3);
  assert.equal(cms.orders.length, 1);
  assert.equal(sent.length, 1);
});

test("a product lookup turned away three times answers as an upstream error", async (t) => {
  const cms = stubCms(t, {
    ip: "21.0.0.12",
    intercept: ({ kind }) =>
      kind === "GetOrderProducts" ? refuse() : undefined
  });
  const response = await post(validOrder(812));
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "UPSTREAM_ERROR" });
  assert.equal(cms.count("GetOrderProducts"), 3);
  assert.equal(cms.count("CreateOrder"), 0);
});

test("a create turned away three times ends in the lookup of the created order", async (t) => {
  const cms = stubCms(t, {
    ip: "21.0.0.13",
    intercept: ({ kind }) =>
      kind === "CreateOrder" ? refuseUnstarted() : undefined
  });
  const response = await post(validOrder(813));
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "UPSTREAM_ERROR" });
  assert.deepEqual(
    cms.calls.map(({ kind }) => kind),
    [
      "GetOrderByKey",
      "GetOrderProducts",
      "CreateOrder",
      "CreateOrder",
      "CreateOrder",
      "GetOrderByKey"
    ]
  );
  assert.equal(cms.orders.length, 0);
});

test("retries of every call together stay inside the Strapi budget", async (t) => {
  const cms = stubCms(t, {
    ip: "21.0.0.14",
    callMs: 200,
    intercept: ({ kind, attempt }) =>
      kind === "CreateOrder" || attempt < 2 ? refuseUnstarted() : undefined
  });
  const response = await post(validOrder(814));
  assert.equal(response.status, 502);
  assert.equal(cms.count("GetOrderByKey"), 3);
  assert.equal(cms.count("GetOrderProducts"), 2);
  assert.equal(cms.count("CreateOrder"), 2);
  assert.ok(cms.elapsed <= 5500 + 1500, `answered after ${cms.elapsed} ms`);
});

test("an order that needed retries counts once towards the limits", async (t) => {
  stubCms(t, {
    ip: "21.0.0.15",
    intercept: ({ kind, attempt }) =>
      kind === "CreateOrder" && attempt % 2 === 1
        ? refuseUnstarted()
        : undefined
  });
  const statuses = [];
  for (let index = 820; index < 826; index += 1) {
    statuses.push((await post(validOrder(index))).status);
  }
  assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
});

test("a create refused without the not-started marker is sent once and looked up", async (t) => {
  const cms = stubCms(t, {
    ip: "21.0.0.17",
    intercept: ({ kind }) => (kind === "CreateOrder" ? refuse() : undefined)
  });
  const response = await post(validOrder(830));
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "UPSTREAM_ERROR" });
  assert.deepEqual(
    cms.calls.map(({ kind }) => kind),
    ["GetOrderByKey", "GetOrderProducts", "CreateOrder", "GetOrderByKey"]
  );
  assert.equal(cms.orders.length, 0);
  assert.equal(sent.length, 0);
});

// Three calls come before the wait, so 1000 ms each leaves exactly 1000 + 1500 ms of the budget.
for (const [callMs, creates, status] of [
  [1000, 2, 200],
  [1001, 1, 502]
]) {
  test(`a refused create with calls of ${callMs} ms is sent ${creates} time(s)`, async (t) => {
    const cms = stubCms(t, {
      ip: `21.0.1.${creates}`,
      callMs,
      intercept: ({ kind, attempt }) =>
        kind === "CreateOrder" && attempt === 1 ? refuseUnstarted() : undefined
    });
    const response = await post(validOrder(840 + creates));
    assert.equal(response.status, status);
    assert.equal(cms.count("CreateOrder"), creates);
    assert.equal(cms.orders.length, creates - 1);
  });
}

test("a create refused with an HTML page is looked up, not reported as a crash", async (t) => {
  const cms = stubCms(t, {
    ip: "21.0.0.18",
    intercept: ({ kind }) =>
      kind === "CreateOrder"
        ? new Response("<html></html>", {
            status: 503,
            headers: { "Content-Type": "text/html", "Retry-After": "1" }
          })
        : undefined
  });
  const response = await post(validOrder(831));
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "UPSTREAM_ERROR" });
  assert.equal(cms.count("CreateOrder"), 1);
  assert.equal(cms.count("GetOrderByKey"), 2);
});

const LOOKUPS = ["GetOrderByKey", "GetOrderProducts"];

test("lookups that were both turned away twice never leave a create short of time", async (t) => {
  const cms = stubCms(t, {
    ip: "21.0.2.1",
    callMs: ({ kind }) => (kind === "CreateOrder" ? 2000 : 60),
    intercept: ({ kind, attempt }) =>
      LOOKUPS.includes(kind) && attempt < 3 ? refuse() : undefined
  });
  const response = await post(validOrder(850));
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { error: "UPSTREAM_ERROR" });
  assert.deepEqual(
    cms.calls.map(({ kind }) => kind),
    [
      "GetOrderByKey",
      "GetOrderByKey",
      "GetOrderByKey",
      "GetOrderProducts",
      "GetOrderProducts"
    ]
  );
  assert.equal(cms.orders.length, 0);
});

test("a slow lookup after a retried one never leaves a create short of time", async (t) => {
  const cms = stubCms(t, {
    ip: "21.0.2.2",
    callMs: ({ kind }) => (kind === "GetOrderByKey" ? 60 : 2000),
    intercept: ({ kind, attempt }) =>
      kind === "GetOrderByKey" && attempt < 3 ? refuse() : undefined
  });
  const response = await post(validOrder(851));
  assert.equal(response.status, 502);
  assert.equal(cms.count("GetOrderProducts"), 1);
  assert.equal(cms.count("CreateOrder"), 0);
  assert.equal(cms.orders.length, 0);
});

test("lookups turned away once each early on still end in an order", async (t) => {
  const cms = stubCms(t, {
    ip: "21.0.2.3",
    callMs: ({ kind }) => (kind === "CreateOrder" ? 2000 : 60),
    intercept: ({ kind, attempt }) =>
      LOOKUPS.includes(kind) && attempt === 1 ? refuse() : undefined
  });
  const response = await post(validOrder(852));
  assert.equal(response.status, 200);
  assert.deepEqual(cms.createTimeouts(), [3000]);
  assert.equal(cms.orders.length, 1);
  assert.equal(sent.length, 1);
});

// 1350 + 1350 + 1000 ms of waiting + 300 ms for the retry leaves 1500 of the 5500 ms.
for (const [keyMs, status, createTimeouts] of [
  [1350, 200, [1500]],
  [1351, 502, []]
]) {
  test(`a product lookup refused after ${keyMs + 1350} ms gives ${status}`, async (t) => {
    const cms = stubCms(t, {
      ip: `21.0.2.${keyMs - 1300}`,
      callMs: ({ kind, attempt }) => {
        if (kind === "GetOrderByKey") return keyMs;
        if (kind === "CreateOrder") return 1500;
        return attempt === 1 ? 1350 : 300;
      },
      intercept: ({ kind, attempt }) =>
        kind === "GetOrderProducts" && attempt === 1 ? refuse() : undefined
    });
    const response = await post(validOrder(keyMs));
    assert.equal(response.status, status);
    assert.deepEqual(cms.createTimeouts(), createTimeouts);
    assert.equal(cms.orders.length, createTimeouts.length);
  });
}

test("slow lookups that were never turned away still lead to a create", async (t) => {
  const cms = stubCms(t, {
    ip: "21.0.2.4",
    callMs: ({ kind }) => (kind === "CreateOrder" ? 100 : 2400)
  });
  const response = await post(validOrder(853));
  assert.equal(response.status, 200);
  assert.deepEqual(cms.createTimeouts(), [700]);
  assert.equal(cms.orders.length, 1);
});

test("the lookup after a create may be sent again until the end of the budget", async (t) => {
  const cms = stubCms(t, {
    ip: "21.0.2.5",
    callMs: ({ kind }) => (kind === "CreateOrder" ? 3500 : 60),
    intercept: ({ kind, attempt }) =>
      kind === "GetOrderByKey" && attempt === 2 ? refuse() : undefined
  });
  const response = await post(validOrder(854));
  assert.equal(response.status, 200);
  assert.equal(cms.count("CreateOrder"), 1);
  assert.equal(cms.count("GetOrderByKey"), 3);
  assert.equal(cms.orders.length, 1);
  assert.equal(sent.length, 1);
});

test("a lookup-only retry distinguishes a missing order from a failed order while a timed-out create commits", async (t) => {
  let commit;
  const cms = stubCms(t, {
    ip: "21.1.0.43",
    callMs: ({ kind }) => (kind === "CreateOrder" ? 20_000 : 0),
    intercept: ({ kind, variables, store }) => {
      if (kind !== "CreateOrder") return;
      commit = () => store(variables.data);
      return refuse();
    }
  });
  const order = {
    ...JSON.parse(validOrder(903)),
    promocode: "WINTER",
    promoQuoteId: "a".repeat(64)
  };
  const lookup = () => post(JSON.stringify({ ...order, replayOnly: true }));
  const timedOut = await post(JSON.stringify(order));
  assert.equal(timedOut.status, 502);
  assert.deepEqual(cms.createTimeouts(), [3000]);
  const missing = await lookup();
  assert.equal(missing.status, 409);
  assert.deepEqual(await missing.json(), { error: "ORDER_NOT_FOUND" });
  assert.equal(cms.orders.length, 0);
  assert.equal(sent.length, 0);
  commit();
  const replay = await lookup();
  assert.equal(replay.status, 200);
  assert.equal((await replay.json()).ok, true);
  assert.equal(cms.count("CreateOrder"), 1);
  assert.equal(cms.orders.length, 1);
  assert.equal(sent.length, 1);
});

test("quoted orders cannot be cached, and a changed price creates nothing until a new confirmation", async (t) => {
  const cms = stubCms(t, {
    ip: "21.1.0.42",
    intercept: ({ kind, attempt }) =>
      kind === "CreateOrder" && attempt === 1
        ? Response.json({
            errors: [
              {
                extensions: {
                  error: {
                    details: { code: "PROMOCODE_CHANGED", purchasePrice: 25 }
                  }
                }
              }
            ]
          })
        : undefined
  });
  const checkout = (index, extra = {}) =>
    JSON.stringify({
      ...JSON.parse(validOrder(index)),
      promocode: "WINTER",
      promoQuoteId: "a".repeat(64),
      ...extra
    });
  const changed = await post(checkout(901));
  assert.equal(changed.status, 409);
  assert.deepEqual(await changed.json(), { error: "PROMOCODE_CHANGED" });
  assert.equal(cms.orders.length, 0);
  assert.equal(sent.length, 0);
  const next = { promoQuoteId: "b".repeat(64) };
  const response = await post(checkout(902, next));
  assert.equal(response.status, 200);
  assert.equal(cms.orders[0].order[0].promoQuoteId, next.promoQuoteId);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const replay = await post(checkout(902, { ...next, replayOnly: true }));
  assert.equal(replay.status, 200);
  assert.equal(cms.count("CreateOrder"), 2);
  assert.equal(cms.orders.length, 1);
});
