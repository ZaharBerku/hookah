import { observable, runInAction } from "mobx";
import { NextRequest } from "next/server.js";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { load, mocks, src } from "./helpers/load-ts.mjs";

const origin = "https://shop.test";
const lines = [{ compositeId: "sku", quantity: 2 }];
const input = { sessionVersion: "A", lines, promocode: null, delivery: null };
const value = {
  lines: [
    {
      ...lines[0],
      unitKop: 30025,
      lineKop: 60050,
      lineId: 1,
      benefitLabel: "personal",
      notice: "adjusted"
    }
  ],
  goodsKop: 60050,
  savingsKop: 5000,
  personalSavingsKop: 1500,
  packingKop: 0,
  packingState: "none",
  totalKop: 60050,
  choice: "personal",
  canSubmit: true
};
const quote = {
  ...value,
  alternatives: [],
  pricingVersion: 1,
  quoteId: "A".repeat(43),
  termsVersion: "c".repeat(64),
  regularKop: 65050,
  issuedAt: Date.now(),
  expiresAt: Date.now() + 60_000
};
const env = {
  STRAPI_URL: "http://localhost:1337",
  ORDER_PORTAL_ENABLED: "true",
  ORDER_PORTAL_API_TOKEN: "portal",
  CUSTOMER_ACCOUNT_ENABLED: "true",
  CUSTOMER_ACCOUNT_API_TOKEN: "account"
};
const original = { ...process.env };
const realFetch = globalThis.fetch;
const calls = [];
let accountChange;
let change;
mocks.set("@/lib/accountChanges", {
  applyAccountChange(event) {
    change = event;
    accountChange(event);
  },
  subscribeAccountChange(listener) {
    accountChange = listener;
    return () => {
      accountChange = undefined;
    };
  }
});
const post = (data = input, headers = {}) =>
  load(resolve(src, "app/api/account/quote/route.ts")).POST(
    new NextRequest(origin + "/api/account/quote", {
      method: "POST",
      body: JSON.stringify(data),
      headers: {
        origin,
        "x-customer-action": "1",
        "content-type": "application/json",
        cookie: "__Host-customer=" + "A".repeat(43),
        ...headers
      }
    })
  );

beforeEach(() => {
  Object.assign(process.env, env);
  calls.length = 0;
  globalThis.fetch = async (url, init) => {
    calls.push({ url, init, data: JSON.parse(init.body) });
    return Response.json({
      ...quote,
      privateTerms: {},
      lines: [{ ...value.lines[0], purchasePrice: "secret" }]
    });
  };
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of Object.keys(env)) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

test("private quote accepts only cart input, checks the session and projects exact public amounts", async () => {
  assert.equal((await post(input, { cookie: "" })).status, 401);
  assert.equal(
    (await post(input, { origin: "https://elsewhere.test" })).status,
    403
  );
  assert.equal((await post({ ...input, packingKop: 0 })).status, 400);
  assert.equal(
    (await post({ ...input, lines: [{ ...lines[0], price: 1 }] })).status,
    400
  );
  assert.equal(calls.length, 0);
  const response = await post();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await response.json(), quote);
  assert.deepEqual(calls[0].data.input, input);
  assert.equal(calls[0].init.cache, "no-store");
  assert.equal(calls[0].init.headers.Authorization, "Bearer account");
  assert.match(calls[0].url, /\/api\/customer\/quote$/);
  for (const invalid of [
    { expiresAt: quote.issuedAt },
    { expiresAt: quote.issuedAt + 600_001 },
    { termsVersion: "" },
    { goodsKop: 60000 },
    { packingState: "unknown" },
    { lines: [] },
    { lines: [{ ...value.lines[0], quantity: 3 }] },
    { alternatives: [{ ...value, choice: "code", totalKop: 1 }] }
  ]) {
    globalThis.fetch = async () => Response.json({ ...quote, ...invalid });
    assert.equal((await post()).status, 503);
  }
  process.env.ORDER_PORTAL_ENABLED = "false";
  assert.equal((await post()).status, 404);
});

for (const skew of [-900_000, 900_000]) {
  for (const choice of ["personal", "ordinary"]) {
    test(`${choice} prices use elapsed lifetime with a device clock offset of ${skew} ms`, async (t) => {
      const { CartPricing } = load(resolve(src, "stores/cartPricing.ts"));
      const store = new CartPricing({
        promo: { confirmation: "1", name: "" },
        pricingContext: "cart",
        orderItems: lines
      });
      const issuedAt = Date.now();
      let elapsed = 0;
      t.mock.method(Date, "now", () => issuedAt + skew + elapsed);
      t.mock.method(performance, "now", () => elapsed);
      globalThis.fetch = async (_url, init) => {
        elapsed += 500;
        return Response.json({
          ...quote,
          choice: JSON.parse(init.body).choice ?? "personal",
          issuedAt,
          expiresAt: issuedAt + 600_000
        });
      };
      const release = store.connect("A", "warehouse");
      try {
        await delay(0);
        if (choice === "ordinary") {
          elapsed = 0;
          store.choose(choice);
          await delay(0);
        }
        assert.equal(store.current("A", "warehouse")?.choice, choice);
        elapsed = 599_999;
        assert.equal(store.current("A", "warehouse")?.choice, choice);
        elapsed = 600_000;
        assert.equal(store.current("A", "warehouse"), null);
      } finally {
        release();
      }
    });
  }
}

test("a late response cannot restart the issued lifetime", async (t) => {
  const { CartPricing } = load(resolve(src, "stores/cartPricing.ts"));
  const store = new CartPricing({
    promo: { confirmation: "1", name: "" },
    pricingContext: "cart",
    orderItems: lines
  });
  let elapsed = 0;
  t.mock.method(performance, "now", () => elapsed);
  globalThis.fetch = async () => {
    elapsed = 500;
    return Response.json({ ...quote, expiresAt: quote.issuedAt + 500 });
  };
  const release = store.connect("A", "warehouse");
  try {
    await delay(0);
    assert.equal(store.quote, null);
    assert.equal(store.error, "UNAVAILABLE");
  } finally {
    release();
  }
});

test("late quote after logout or a cart change cannot publish another price", async () => {
  const { CartPricing } = load(resolve(src, "stores/cartPricing.ts"));
  const cart = observable({
    promo: { confirmation: "1", blocked: false, name: "" },
    pricingContext: "A",
    orderItems: lines,
    hasUnavailableItems: false
  });
  const store = new CartPricing(cart);
  const answers = [];
  globalThis.fetch = async (url, init) =>
    new Promise((done) => {
      answers.push({
        body: JSON.parse(init.body),
        answer: (data) => done(Response.json(data))
      });
    });
  const release = store.connect("A", null);
  try {
    assert.equal(store.blocked, true);
    runInAction(() => {
      cart.pricingContext = "B";
      cart.promo.name = "SAVE";
      cart.promo.confirmation = "2";
    });
    await delay(350);
    assert.equal(answers.length, 2);
    assert.equal(answers[1].body.promocode, "SAVE");
    answers[1].answer(quote);
    await delay(0);
    answers[0].answer({ ...quote, goodsKop: 1 });
    await delay(0);
    assert.equal(store.quote.goodsKop, 60050);
    store.choose("ordinary");
    assert.equal(store.quote, null);
    assert.equal(answers[2].body.choice, "ordinary");
    accountChange("logout");
    answers[2].answer({ ...quote, choice: "ordinary" });
    await delay(0);
    assert.equal(store.quote, null);
    assert.equal(store.active, false);
  } finally {
    release();
  }
});

test("checkout rechecks delivery and changes choice only on request after a failed quote", async () => {
  const { CartPricing } = load(resolve(src, "stores/cartPricing.ts"));
  const cart = {
    promo: { confirmation: "1", name: "" },
    pricingContext: "A",
    orderItems: lines
  };
  const store = new CartPricing(cart);
  let release = store.connect("A", "warehouse");
  try {
    await delay(0);
    assert.equal(calls[0].data.delivery.deliveryType, "warehouse");
    assert.equal(store.blocked, false);
    release();
    globalThis.fetch = async () => {
      throw Error("offline");
    };
    release = store.connect("A", "courier");
    await delay(0);
    assert.equal(store.error, "UNAVAILABLE");
    assert.equal(store.blocked, true);
    globalThis.fetch = async (url, init) => {
      assert.equal(JSON.parse(init.body).choice, "ordinary");
      return Response.json({ ...quote, choice: "ordinary" });
    };
    store.choose("ordinary");
    await delay(0);
    assert.equal(store.quote.choice, "ordinary");
    assert.equal(store.blocked, false);
  } finally {
    release();
  }
});

test("a rejected checkout waits for a fresh price before requesting attention once", async () => {
  const { CartPricing } = load(resolve(src, "stores/cartPricing.ts"));
  const cart = observable({
    promo: { confirmation: "1", name: "" },
    pricingContext: "A",
    orderItems: lines
  });
  const store = new CartPricing(cart);
  const release = store.connect("A", "warehouse");
  try {
    await delay(0);
    store.review();
    runInAction(() => {
      cart.pricingContext = null;
    });
    assert.equal(store.takeReviewFocus(), false);
    runInAction(() => {
      cart.pricingContext = "B";
    });
    await delay(0);
    assert.equal(store.changed, true);
    assert.equal(store.takeReviewFocus(), true);
    assert.equal(store.takeReviewFocus(), false);
    assert.equal(calls.length, 2);
  } finally {
    release();
  }
});

test("a price refusal for an expired or replaced account starts a new session check", async () => {
  const { CartPricing } = load(resolve(src, "stores/cartPricing.ts"));
  const cart = {
    promo: { confirmation: "1", name: "" },
    pricingContext: "A",
    orderItems: lines
  };
  const store = new CartPricing(cart);
  for (const error of ["SESSION_CHANGED", "SIGNED_OUT"]) {
    change = undefined;
    globalThis.fetch = async () => Response.json({ error }, { status: 401 });
    const release = store.connect("A", "warehouse");
    try {
      await delay(0);
      assert.equal(change, "refresh");
      assert.equal(store.active, false);
      assert.equal(store.quote, null);
    } finally {
      release();
    }
  }
});
