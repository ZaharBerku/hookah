import { NextRequest } from "next/server.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const env = {
  CUSTOMER_ACCOUNT_ENABLED: "true",
  CUSTOMER_ACCOUNT_API_TOKEN: "customer",
  ORDER_PORTAL_ENABLED: "true",
  ORDER_PORTAL_API_TOKEN: "portal",
  STRAPI_URL: "http://127.0.0.1:1337"
};
const original = { ...process.env };
const savedFetch = globalThis.fetch;
const origin = "https://store.test";
const sessionVersion = "account-session";
const cookie = "__Host-customer=" + "A".repeat(43);
const ref = "R".repeat(43);
const record = {
  ref,
  status: "Виконано",
  revision: null,
  contentRevision: null,
  allowedActions: [],
  guest: false,
  archived: true,
  paymentMethod: null,
  number: 7,
  createdAt: null,
  updatedAt: null,
  statusCode: "done",
  active: false,
  collecting: false,
  items: [
    {
      name: "Sold",
      quantity: 2,
      price: 100,
      discount: 5,
      unitKop: 9500,
      lineKop: 19000
    }
  ],
  progress: null,
  money: {
    paid: null,
    refund: null,
    refundKop: null,
    goodsKop: 19000,
    totalKop: 19000,
    savingsKop: 1000,
    packingKop: null
  }
};
const detail = {
  ...record,
  deliveryType: "warehouse",
  canCopyDelivery: true,
  paymentMethod: null,
  cancelReason: null,
  originalItems: [],
  timeline: [],
  trackingCheckedAt: null,
  parcels: [],
  trackingVersion: 0
};
const list = {
  items: [{ ...record, itemCount: 1 }],
  nextCursor: null,
  sessionVersion,
  activeCount: 0
};

beforeEach(() => Object.assign(process.env, env));
afterEach(() => {
  globalThis.fetch = savedFetch;
  for (const name of Object.keys(env)) {
    if (original[name] === undefined) delete process.env[name];
    else process.env[name] = original[name];
  }
});

async function call(body, cookies = cookie, action = "query") {
  const { POST } = load(resolve(src, "app/api/orders/" + action + "/route.ts"));
  const response = await POST(
    new NextRequest(origin + "/api/orders/" + action, {
      method: "POST",
      headers: {
        origin,
        "x-customer-action": "1",
        "content-type": "application/json",
        cookie: cookies
      },
      body: JSON.stringify(body)
    })
  );
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  return { status: response.status, body: await response.json() };
}

test("a new device reads a list and detail with only an account cookie and version", async () => {
  const received = [];
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    received.push({ url, body, init });
    const data = body.kind === "detail" ? detail : list;
    return Response.json({
      ...data,
      items: data.items.map((row) => ({ ...row, supplier: "private" })),
      customerId: "private",
      conversation: "private",
      otherRecipient: { name: "private" }
    });
  };
  assert.deepEqual(
    await call({ kind: "list", filter: "done", sessionVersion }),
    { status: 200, body: list }
  );
  assert.deepEqual(await call({ kind: "detail", ref, sessionVersion }), {
    status: 200,
    body: detail
  });
  for (const { body, url, init } of received) {
    assert.equal(url, env.STRAPI_URL + "/api/orders/portal/query");
    assert.equal(init.cache, "no-store");
    assert.equal(body.sessionDigest, undefined);
    assert.equal(
      body.customerSessionDigest,
      createHash("sha256").update("A".repeat(43)).digest("hex")
    );
    assert.equal(body.sessionVersion, sessionVersion);
  }
});

test("empty and guest history need no account and strict requests cannot name someone else", async () => {
  const empty = {
    items: [],
    activeCount: 0,
    nextCursor: null,
    sessionVersion: null
  };
  const received = [];
  globalThis.fetch = async (_, init) => {
    received.push(JSON.parse(init.body));
    return Response.json(empty);
  };
  assert.deepEqual(await call({ kind: "list" }, ""), {
    status: 200,
    body: empty
  });
  assert.equal((await call({ kind: "detail", ref }, "")).status, 403);
  for (const extras of [
    { phone: "secret" },
    { cursor: "7" },
    { limit: 0 },
    { filter: "private" },
    { sessionDigest: "fake" }
  ]) {
    assert.equal((await call({ kind: "list", ...extras })).status, 400);
  }
  assert.deepEqual(
    await call({ kind: "list" }, "__Host-order=" + "G".repeat(43)),
    { status: 200, body: empty }
  );
  assert.equal(received.length, 1);
  assert.equal(received[0].customerSessionDigest, undefined);
  assert.equal(received[0].sessionDigest.length, 64);
});

test("legacy delivery is resolved by full address, previewed and checked again before saving", async () => {
  const { createLoader } = await import("./support/load-tsx.mjs");
  const loadRoute = createLoader({
    "@/utils/helpers/getClientIp": { getClientIp: async () => "127.0.0.1" },
    "@/utils/config": {
      env: { NOVA_API: "http://127.0.0.1:5000", NOVA_API_KEY: "test" }
    }
  });
  const { POST } = loadRoute(resolve(src, "app/api/orders/delivery/route.ts"));
  const send = async (input) => {
    const response = await POST(
      new NextRequest(origin + "/api/orders/delivery", {
        method: "POST",
        headers: {
          cookie,
          origin,
          "content-type": "application/json",
          "x-customer-action": "1"
        },
        body: JSON.stringify({ sessionVersion, ref, ...input })
      })
    );
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    return { status: response.status, body: await response.json() };
  };
  const cityLabel = "м. Київ, Київська обл.";
  const warehouseLabel = "Відділення №7 — Київ";
  const delivery = { deliveryType: "warehouse", cityLabel, warehouseLabel };
  const version = "a".repeat(64);
  const writes = [];
  const branch = {
    Ref: "W",
    Description: warehouseLabel,
    SettlementRef: "S",
    CityRef: "C",
    WarehouseStatus: "Working"
  };
  const city = {
    Ref: "S",
    DeliveryCity: "C",
    Present: cityLabel,
    MainDescription: "Київ"
  };
  const matches = [city];
  let allowed = true;
  let revokeInLookup = false;
  globalThis.fetch = async (url, init) => {
    assert.equal(init.cache, "no-store");
    assert.equal(new URL(url).hostname, "127.0.0.1");
    const body = JSON.parse(init.body);
    if (url.endsWith("/portal/query")) {
      assert.equal(body.kind, "delivery");
      return allowed
        ? Response.json({ delivery, profileRevision: 3, version })
        : Response.json({ error: "ORDER_ACCESS" }, { status: 403 });
    }
    if (url.endsWith("/profile/update")) {
      writes.push(body.input);
      return Response.json({
        sessionVersion,
        profile: { profileRevision: 4, email: "private" }
      });
    }
    if (revokeInLookup) allowed = false;
    return Response.json({
      success: true,
      data:
        body.calledMethod === "searchSettlements"
          ? [{ Addresses: matches, TotalCount: matches.length }]
          : [branch]
    });
  };
  revokeInLookup = true;
  const revoked = await send({ kind: "preview" });
  assert.equal(revoked.status, 403);
  assert.equal(revoked.body.delivery, undefined);
  allowed = true;
  revokeInLookup = false;
  const preview = await send({ kind: "preview" });
  assert.equal(preview.status, 200);
  assert.equal(preview.body.delivery.warehouseRef, "W");
  assert.equal(preview.body.delivery.settlementRef, "S");
  assert.equal(writes.length, 0);
  const save = () => send({ kind: "save", preview: preview.body });
  branch.DenyToSelect = 1;
  assert.equal((await save()).status, 409);
  delete branch.DenyToSelect;
  branch.Description = "Відділення №7 — інша адреса";
  assert.equal((await save()).status, 409);
  branch.Description = warehouseLabel;
  matches.push({ ...city, Ref: "other" });
  assert.equal((await save()).status, 409);
  matches.pop();
  allowed = false;
  assert.equal((await save()).status, 403);
  assert.equal(writes.length, 0);
  allowed = true;
  assert.deepEqual(await save(), { status: 200, body: { saved: true } });
  assert.deepEqual(writes, [
    {
      sessionVersion,
      expectedRevision: 3,
      patch: { defaultDelivery: preview.body.delivery },
      fromOrder: { ref, version }
    }
  ]);
});

test("a lost grant never degrades into a temporary error for private views", async () => {
  for (const status of [401, 403]) {
    globalThis.fetch = async () => new Response("", { status });
    assert.equal(
      (await call({ kind: "detail", ref, sessionVersion })).status,
      status
    );
  }
});

test("a paused checkout still reads history while a disabled portal hides the new surface", async () => {
  let received = 0;
  globalThis.fetch = async () => {
    received++;
    return Response.json(list);
  };
  const previous = process.env.ORDERS_PAUSED;
  try {
    process.env.ORDERS_PAUSED = "true";
    assert.equal((await call({ kind: "list" })).status, 200);
    process.env.ORDER_PORTAL_ENABLED = "false";
    assert.equal((await call({ kind: "list" })).status, 404);
    assert.equal((await call({ kind: "detail", ref })).status, 404);
    assert.equal(received, 1);
  } finally {
    if (previous === undefined) delete process.env.ORDERS_PAUSED;
    else process.env.ORDERS_PAUSED = previous;
  }
});
