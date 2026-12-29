import { NextRequest } from "next/server.js";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { beforeEach, test } from "node:test";
import { inspect } from "node:util";

import { createFakeCms } from "./helpers/fake-cms.mjs";
import { load, mocks, src } from "./helpers/load-ts.mjs";

mocks.set("@/lib/catalogPublish", { publishAfterOrder() {} });
mocks.set("@/utils/helpers/getClientIp", { getClientIp: () => "127.0.0.1" });
const checkout = load(resolve(src, "app/api/sendOrder/route.ts")).POST;
const sweep = load(resolve(src, "app/api/cron/notify-orders/route.ts")).GET;
const repost = load(resolve(src, "app/api/cron/repost-orders/route.ts")).POST;
const buyer = "private-buyer";
const product = { name: "Coal", compositeId: "1-coal", odId: 1, numberOf: 3 };
const order = {
  id: "7",
  attributes: {
    name: buyer,
    lastName: "Customer",
    phoneNumber: "+380 67 123 45 67",
    address: "City",
    department: "Branch 1",
    status: "V_obrobczi",
    stockReserved: true,
    order: [{ ...product, id: 1, price: 100, quantity: 1 }]
  }
};
const request = (body) =>
  new NextRequest("http://localhost/api", {
    headers: { authorization: "Bearer test-secret" },
    ...(body && { method: "POST", body: JSON.stringify(body) })
  });
const purchase = () =>
  checkout(
    request({
      name: buyer,
      lastName: "Customer",
      phone: order.attributes.phoneNumber,
      city: "City",
      warehouses: "Branch 1",
      locale: "uk",
      idempotencyKey: "synthetic-key",
      items: [{ compositeId: product.compositeId, quantity: 1 }]
    })
  );

let cms, send, refuse, logs, sent;
const diagnostic = () => inspect(logs, { depth: null });
const privateError = () =>
  new TypeError(`fetch failed for ${buyer}`, {
    cause: { code: "ECONNRESET", data: new Error(buyer) }
  });
const rejected = (status) =>
  Response.json({ ok: false, description: buyer }, { status });

beforeEach((t) => {
  const env = {
    ORDERS_PAUSED: "false",
    STRAPI_URL: "http://strapi.test",
    CRON_SECRET: "test-secret",
    API_TOKEN: "private-cms-token",
    ORDER_TELEGRAM_BOT_TOKEN: "123:test-token",
    ORDER_TELEGRAM_CHANNEL_ID: "-1001"
  };
  for (const [key, value] of Object.entries(env)) {
    const previous = process.env[key];
    process.env[key] = value;
    t.after(() => {
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    });
  }
  logs = [];
  sent = [];
  cms = createFakeCms();
  refuse = () => {};
  send = () => Response.json({ ok: true, result: { message_id: 101 } });
  for (const method of ["error", "warn"]) {
    t.mock.method(console, method, (...args) => logs.push(args));
  }
  t.mock.method(globalThis, "fetch", async (url, init) => {
    const { query, delivery, text } = JSON.parse(init.body);
    if (url.endsWith("/graphql")) {
      if (query.includes("GetOrderByKey"))
        return Response.json({ data: { orders: { data: [] } } });
      if (query.includes("GetOrderProducts"))
        return Response.json({
          data: { products: { data: [{ id: "1", attributes: product }] } }
        });
      if (query.includes("CreateOrder"))
        return Response.json({ data: { createOrder: { data: order } } });
      return Response.json({
        data: { orders: { data: [order] }, claimed: { data: [] } }
      });
    }
    if (url.endsWith("/sendMessage")) {
      sent.push(text);
      return send();
    }
    assert.equal(url, "http://strapi.test/api/orders/7/claim-notification");
    const refusal = refuse(delivery);
    if (refusal) return refusal;
    const data = delivery.outcome
      ? { delivery: await cms.record("7", delivery) }
      : await cms.claim("7", delivery);
    return Response.json({ data });
  });
});

const read = async (response, status) => {
  assert.equal(response.status, status);
  const body = await response.json();
  assert.doesNotMatch(
    inspect([logs, body], { depth: null }),
    /private-buyer|private-cms-token|123:test-token/
  );
  return body;
};

test("checkout and a scheduled retry keep rejection details private", async () => {
  send = () => rejected(400);
  assert.equal((await read(await purchase(), 200)).notified, false);
  assert.deepEqual(cms.partsOf("7"), ["waiting"]);
  assert.match(diagnostic(), /Order 7: part 1 was not sent.*400/);
  logs.length = 0;
  send = () => rejected(500);
  assert.equal((await read(await sweep(request()), 502)).failed, 1);
  assert.match(diagnostic(), /Order 7: Telegram did not confirm part 1.*500/);
  assert.deepEqual(cms.partsOf("7"), ["sending"]);
  assert.equal(sent.length, 2);
  assert.ok(sent.every((text) => text.includes(buyer)));
  const { results } = await read(await repost(request({ ids: ["doc7"] })), 200);
  assert.equal(results[0].reason, "UNCERTAIN");
  assert.ok(diagnostic().includes(results[0].attempt));
  assert.equal(sent.length, 2);
});

for (const [phase, failure] of [
  [
    "transport",
    () => {
      throw privateError();
    }
  ],
  [
    "response body",
    () =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(
              Object.assign(privateError(), { cause: { code: "ENOTFOUND" } })
            );
          }
        })
      )
  ]
]) {
  test(`an unreadable Telegram ${phase} remains uncertain and private`, async () => {
    send = failure;
    assert.equal((await read(await sweep(request()), 502)).failed, 1);
    assert.deepEqual(cms.partsOf("7"), ["sending"]);
    assert.match(diagnostic(), /Order 7.*part 1.*resolve/s);
  });
}

test("an invalid upstream order id cannot be returned or used for delivery", async (t) => {
  const previous = order.id;
  t.after(() => {
    order.id = previous;
  });
  order.id = buyer;
  assert.deepEqual(await read(await purchase(), 200), {
    ok: true,
    notified: false
  });
  assert.equal((await read(await sweep(request()), 502)).failed, 1);
  const { results } = await read(await repost(request({ ids: ["doc7"] })), 200);
  assert.equal(results[0].reason, "DATA");
  assert.equal(sent.length, 0);
});

for (const phase of ["claim", "receipt", "network"]) {
  test(`a failed CMS ${phase} keeps recovery hints without exposing the cause`, async () => {
    refuse = ({ outcome }) => {
      if (phase === "network") throw privateError();
      if (Boolean(outcome) === (phase === "receipt"))
        return Response.json(
          { error: { details: { code: buyer } } },
          { status: 403 }
        );
    };
    assert.equal((await read(await purchase(), 200)).notified, false);
    assert.equal(sent.length, phase === "receipt" ? 1 : 0);
    assert.match(diagnostic(), /Order 7.*claim-notification/);
    if (phase === "network") assert.match(diagnostic(), /ECONNRESET/);
    else assert.match(diagnostic(), /403.*claimNotification/);
    if (phase === "receipt")
      assert.match(diagnostic(), /part 1.*message 101.*resolve/);
  });
}
