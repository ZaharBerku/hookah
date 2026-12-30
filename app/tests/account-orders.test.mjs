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

test("order reads keep access failures and quotas distinct even when the upstream sends no body", async () => {
  for (const status of [401, 403, 404, 429]) {
    globalThis.fetch = async () => new Response(null, { status });
    assert.deepEqual(await call({ kind: "detail", ref, sessionVersion }), {
      status,
      body: { error: status === 429 ? "RATE_LIMITED" : "ORDER_ACCESS" }
    });
  }
});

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

test("guest detail exposes active transfer state but never the private code", async () => {
  globalThis.fetch = async () =>
    Response.json({
      ...detail,
      guest: true,
      archived: false,
      allowedActions: ["issueTransferCode", "cancelTransfer"],
      transferActive: true,
      transferDigest: "secret"
    });
  const { body } = await call({ kind: "detail", ref });
  assert.equal(body.transferActive, true);
  assert.equal(body.transferDigest, undefined);
});

test("guest transfer versions pass through issuance and detail without granting access or exposing secrets", async () => {
  const guest = "__Host-order=" + "G".repeat(43);
  const command = { kind: "issueTransferCode", ref };
  const transferVersion = crypto.randomUUID();
  const issued = { code: "B".repeat(43), expiresAt: Date.now() + 1000 };
  for (const version of [{ transferVersion }, {}]) {
    const response = { ...issued, ...version };
    globalThis.fetch = async () => Response.json(response);
    assert.deepEqual(await call({ command }, guest, "action"), {
      status: 200,
      body: response
    });
    const view = {
      ...detail,
      guest: true,
      archived: false,
      allowedActions: ["issueTransferCode", "cancelTransfer"],
      transferActive: true,
      ...version
    };
    globalThis.fetch = async () =>
      Response.json({
        ...view,
        ...issued,
        transferDigest: "private",
        sessionDigest: "private",
        orderDocumentId: "private"
      });
    assert.deepEqual(await call({ kind: "detail", ref }, guest), {
      status: 200,
      body: view
    });
  }
  assert.equal(
    (await call({ code: transferVersion }, guest, "restore")).status,
    400
  );
});

test("order lists show the goods, one packing charge and the accepted cost total in either locale", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createLoader } = await import("./support/load-tsx.mjs");
  const money = {
    ...record.money,
    goodsKop: 24690,
    packingKop: 2000,
    totalKop: 26690
  };
  const data = { ...list, items: [{ ...list.items[0], money }] };
  for (const locale of ["uk", "ru"]) {
    const { OrderHistory } = createLoader({
      "next-intl": {
        useLocale: () => locale,
        useTranslations: () => (key) => key
      },
      "@/hooks/useOrderView": { useOrderList: () => ({ data }) },
      "@/utils/navigation": { Link: ({ children }) => children },
      "@/componets/atoms/Button": { Button: "button" },
      "@/componets/atoms/Icon": { Icon: "i" },
      "../OrderDialog": { OrderDialog: "dialog" },
      "./RestoreAccess": { RestoreAccess: () => null }
    })(resolve(src, "componets/organisms/OrderHistory/index.tsx"));
    for (const props of [{}, { sessionVersion }]) {
      const html = renderToStaticMarkup(createElement(OrderHistory, props));
      const text = html.replace(/<[^>]*>/g, "");
      assert.match(text, /goods\s*246,90 ₴/);
      assert.match(text, /packing\s*20 ₴/);
      assert.match(text, /total\s*266,90 ₴/);
      assert.equal(text.match(/20 ₴/g).length, 1);
    }
    for (const packingState of ["estimated", "unknown"]) {
      const item = data.items[0];
      Object.assign(item, { active: false, statusCode: "cancelled" });
      item.money = { ...money, packingState, paidKop: 0, collectibleKop: 0 };
      const html = renderToStaticMarkup(
        createElement(OrderHistory, { sessionVersion })
      );
      assert.match(html, /status.cancelled/);
      assert.doesNotMatch(
        html,
        /pendingAmount|packingUnknown|packingEstimate|estimatedTotal/
      );
    }
    data.items[0] = { ...list.items[0], money };
  }
});

test("private views retain carrier dates and show a missing receipt without a zero count", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createLoader } = await import("./support/load-tsx.mjs");
  const { OrderStatus } = createLoader({
    "next-intl": {
      useLocale: () => "uk",
      useTranslations: () => (name) => name
    }
  })(resolve(src, "componets/organisms/OrderHistory/OrderFacts.tsx"));
  const trackingCheckedAt = "2026-12-23T17:29:00.000Z";
  const progress = { delivered: null, total: 1, problem: "missing" };
  const item = { ...list.items[0], progress, trackingCheckedAt };
  const parcel = { slot: 1, stage: "missing", checkedAt: trackingCheckedAt };
  globalThis.fetch = async (_, init) =>
    Response.json(
      JSON.parse(init.body).kind === "list"
        ? { ...list, items: [item] }
        : { ...detail, progress, trackingCheckedAt, parcels: [parcel] }
    );
  const orders = await call({ kind: "list" });
  assert.equal(orders.status, 200);
  assert.deepEqual(orders.body.items, [item]);
  const result = await call({ kind: "detail", ref });
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.parcels, [parcel]);
  const render = (order) =>
    renderToStaticMarkup(createElement(OrderStatus, { order }));
  const markup = render(item);
  assert.doesNotMatch(markup, /received|pending/);
  assert.match(markup, /parcel.missing/);
  assert.ok(markup.includes(trackingCheckedAt));
  assert.match(
    render({ ...item, progress: { ...progress, delivered: 1, problem: null } }),
    /received/
  );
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

async function deliveryRoute() {
  const { createLoader } = await import("./support/load-tsx.mjs");
  const loadRoute = createLoader({
    "@/utils/helpers/getClientIp": { getClientIp: async () => "127.0.0.1" },
    "@/utils/config": {
      env: { NOVA_API: "http://127.0.0.1:5000", NOVA_API_KEY: "test" }
    }
  });
  const { POST } = loadRoute(resolve(src, "app/api/orders/delivery/route.ts"));
  return async (input) => {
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
}

test("legacy delivery is resolved by full address, previewed and checked again before saving", async () => {
  const send = await deliveryRoute();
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

async function warehouseDirectory() {
  const send = await deliveryRoute();
  const city = {
    Ref: "S",
    DeliveryCity: "C",
    Present: "м. Київ, Київська обл."
  };
  const branch = {
    Ref: "W",
    SettlementRef: "S",
    CityRef: "C",
    WarehouseStatus: "Working",
    Number: "7",
    Description: "Відділення №7 — Київ",
    DescriptionRu: "Отделение №7 — Киев"
  };
  const delivery = {
    deliveryType: "warehouse",
    cityLabel: city.Present,
    warehouseLabel: branch.Description
  };
  const state = { calls: [], writes: 0, rows: [branch], numberOnly: false };
  globalThis.fetch = async (url, init) => {
    assert.equal(init.method, "POST");
    assert.equal(init.cache, "no-store");
    assert.equal(new URL(url).search, "");
    if (url.endsWith("/portal/query"))
      return Response.json({
        delivery,
        profileRevision: 3,
        version: "a".repeat(64)
      });
    if (url.endsWith("/profile/update")) {
      state.writes++;
      return Response.json({ sessionVersion });
    }
    const { calledMethod, methodProperties: query } = JSON.parse(init.body);
    if (calledMethod === "searchSettlements")
      return Response.json({
        success: true,
        data: [{ Addresses: [city], TotalCount: 1 }]
      });
    const { FindByString, Language, SettlementRef, Limit, Page } = query;
    assert.equal(SettlementRef, "S");
    state.calls.push([FindByString, Language]);
    if (state.truncate && Page === "2")
      return Response.json({ success: true, data: [] });
    const rows = state.rows.filter((row) => {
      const text = Language === "ru" ? row.DescriptionRu : row.Description;
      return state.numberOnly
        ? row.Number.includes(FindByString)
        : text.includes(FindByString);
    });
    return Response.json({
      success: true,
      data: rows.slice((Page - 1) * Limit, Page * Limit),
      info: { totalCount: rows.length }
    });
  };
  return { send, state, delivery, branch };
}

test("both warehouse labels recover a unique branch among over 750 number matches", async () => {
  const { send, state, delivery, branch } = await warehouseDirectory();
  state.rows.unshift(
    ...Array.from({ length: 801 }, (_, index) => ({
      ...branch,
      Ref: "other-" + index,
      Number: String(7000 + index),
      Description: "Відділення №" + (7000 + index),
      DescriptionRu: "Отделение №" + (7000 + index)
    }))
  );
  for (const label of [branch.Description, branch.DescriptionRu]) {
    delivery.warehouseLabel = label;
    state.calls.length = 0;
    const preview = await send({ kind: "preview" });
    assert.equal(preview.status, 200);
    assert.equal(preview.body.delivery.warehouseRef, "W");
    assert.equal(preview.body.delivery.warehouseLabel, branch.Description);
    assert.deepEqual(state.calls, [
      [label, "uk"],
      [label, "ru"]
    ]);
  }
  assert.equal(state.writes, 0);
});

test("an ambiguous exact warehouse label cannot fall back to a number or survive the save recheck", async () => {
  const { send, state, branch } = await warehouseDirectory();
  const preview = await send({ kind: "preview" });
  assert.equal(preview.status, 200);
  const save = () => send({ kind: "save", preview: preview.body });
  const duplicate = { ...branch, Ref: "another" };
  for (const extra of [
    duplicate,
    { ...duplicate, Description: "Other", DescriptionRu: branch.Description },
    { ...branch, WarehouseStatus: "Closed" }
  ]) {
    state.rows = [extra, branch];
    assert.equal((await save()).status, 409);
  }
  state.rows = [
    branch,
    ...Array.from({ length: 14 }, (_, i) => ({
      ...branch,
      Ref: "other-" + i,
      Description: branch.Description + " extra"
    })),
    duplicate
  ];
  assert.equal((await save()).status, 409);
  state.truncate = true;
  assert.equal((await save()).status, 409, "missing last page");
  assert.equal(
    state.calls.some(([text]) => text === "7"),
    false
  );
  assert.equal(state.writes, 0);
});

test("legacy number fallback still requires the full address, matching branch and complete directory results", async () => {
  const { send, state, branch } = await warehouseDirectory();
  state.numberOnly = true;
  const preview = () => send({ kind: "preview" });
  const result = await preview();
  assert.equal(result.status, 200);
  assert.deepEqual(state.calls, [
    [branch.Description, "uk"],
    [branch.Description, "ru"],
    ["7", "uk"]
  ]);
  for (const conflict of [
    { SettlementRef: "elsewhere" },
    { CityRef: "elsewhere" },
    { Number: "17" },
    { WarehouseStatus: "Closed" },
    { Description: "Other" },
    { DenyToSelect: 1 }
  ]) {
    state.rows = [{ ...branch, ...conflict }];
    assert.equal((await preview()).status, 409);
  }
  state.rows = [
    branch,
    ...Array.from({ length: 800 }, (_, i) => ({
      ...branch,
      Ref: "other-" + i,
      Description: "Other"
    }))
  ];
  state.calls.length = 0;
  assert.equal((await preview()).status, 409);
  assert.equal(state.calls.length, 3);
  assert.equal(state.writes, 0);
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

test("an authenticated decision needs no guest cookie and rejects injected terms", async () => {
  const command = {
    kind: "decideProposal",
    ref,
    sessionVersion,
    expectedRevision: 2,
    proposalId: "P".repeat(43),
    decision: "accept"
  };
  globalThis.fetch = async (url, init) => {
    assert.deepEqual(JSON.parse(init.body).command, command);
    return Response.json({
      outcome: { accepted: true },
      view: {
        ...record,
        revision: 3,
        contentRevision: 2
      }
    });
  };
  assert.equal((await call({ command }, cookie, "action")).status, 200);
  assert.equal(
    (await call({ command: { ...command, goodsKop: 1 } }, cookie, "action"))
      .status,
    400
  );
  assert.equal((await call({ command }, "", "action")).status, 403);
});

test("customer settlement shows exact money without requesting a returned amount again", async () => {
  const { createElement } = await import("react");
  const { renderToStaticMarkup } = await import("react-dom/server");
  const { createLoader } = await import("./support/load-tsx.mjs");
  const { orderDetail } = load(resolve(src, "lib/orderView.ts"));
  const followUp = { proposalId: "P".repeat(43), sessionVersion };
  const packing = {
    checked: false,
    pending: true,
    decision: "decline",
    previousTotalKop: null,
    followUp
  };
  assert.deepEqual(
    orderDetail.parse({ ...detail, packing }).packing.followUp,
    followUp
  );
  for (const locale of ["uk", "ru"]) {
    const { Settlement } = createLoader({
      "next-intl": {
        useLocale: () => locale,
        useTranslations: () => (key) => key
      },
      "@/utils/navigation": { Link: ({ children }) => children }
    })(resolve(src, "componets/organisms/OrderHistory/OrderFacts.tsx"));
    const info = {
      ...detail.money,
      totalKop: 19405,
      goodsKop: 19405,
      packingKop: 0,
      packingState: "none",
      paidKop: 19405,
      refundedKop: 5100,
      dueKop: 5100,
      collectibleKop: 0,
      refundDueKop: 0,
      packingCostKop: 1450
    };
    const render = (data) => {
      const { money } = orderDetail.parse({
        ...detail,
        money: { ...info, ...data }
      });
      assert.equal(money.packingCostKop, undefined);
      return renderToStaticMarkup(createElement(Settlement, { money })).replace(
        /<[^>]*>/g,
        ""
      );
    };
    assert.match(
      render({}),
      /paymentReceived\s*194,05 ₴.*paymentReturned\s*51 ₴/
    );
    assert.doesNotMatch(render({}), /balanceDue|overpayment|14,50/);
    assert.match(render({ collectibleKop: 4505 }), /balanceDue\s*45,05 ₴/);
    const unverified = {
      awaitingPaymentVerification: true,
      paidKop: 0,
      refundedKop: 0,
      collectibleKop: 19405
    };
    assert.match(render(unverified), /verifyingPayment/);
    assert.doesNotMatch(render(unverified), /balanceDue|paymentReceived/);
    const partial = render({
      ...unverified,
      paidKop: 5100,
      collectibleKop: 14305
    });
    assert.match(partial, /paymentReceived\s*51 ₴/);
    assert.match(partial, /verifyingPayment/);
    assert.doesNotMatch(partial, /balanceDue/);
    assert.match(render({ refundDueKop: 120 }), /overpayment\s*1,20 ₴/);
    assert.match(
      render({ packingState: "estimated", collectibleKop: null }),
      /pendingAmount/
    );
  }
});

test("only private detail and the winning purchase allow the settled receipt fields", async () => {
  const purchaseId = "p".repeat(43);
  const settledPurchase = { purchaseId, sessionVersion, claimed: false };
  const receipt = {
    transaction_id: purchaseId,
    currency: "UAH",
    value: 200,
    items: [{ item_id: "item", item_name: "Name", price: 200, quantity: 1 }]
  };
  globalThis.fetch = async (_, { body }) => {
    const { command, kind } = JSON.parse(body);
    if (command) {
      return Response.json({
        purchase: true,
        receipt: {
          ...receipt,
          items: [{ ...receipt.items[0], purchasePrice: 100 }],
          contact: "private"
        }
      });
    }
    return Response.json(
      kind === "detail"
        ? {
            ...detail,
            archived: false,
            settledPurchase: { ...settledPurchase, ownerKey: "private" }
          }
        : { ...list, items: [{ ...list.items[0], settledPurchase }] }
    );
  };
  assert.deepEqual((await call({ kind: "list", sessionVersion })).body, list);
  assert.deepEqual(
    (await call({ kind: "detail", ref, sessionVersion })).body.settledPurchase,
    settledPurchase
  );
  const command = {
    kind: "claimPurchase",
    sessionVersion,
    ref,
    purchaseId,
    actionId: "fresh-claim"
  };
  assert.deepEqual((await call({ command }, cookie, "action")).body, {
    purchase: true,
    receipt
  });
});
