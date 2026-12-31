import { NextRequest } from "next/server.js";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";
import { createLoader } from "./support/load-tsx.mjs";

const environment = process.env;
const original = globalThis.fetch;
const origin = "https://shop.test";
const session = "S".repeat(43);
const account = "__Host-customer=" + session;
const guest = "__Host-order=" + "G".repeat(43);
const card = { number: 12, ref: "R".repeat(43), createdAt: null };
const credentials = { sessionVersion: "current" };

beforeEach(() => {
  process.env = {
    ...environment,
    CUSTOMER_ACCOUNT_ENABLED: "true",
    CUSTOMER_ACCOUNT_API_TOKEN: "account",
    ORDER_PORTAL_ENABLED: "true",
    ORDER_PORTAL_API_TOKEN: "portal",
    STRAPI_URL: "http://127.0.0.1:1337"
  };
});
afterEach(() => {
  process.env = environment;
  globalThis.fetch = original;
});

const request = (path, data, cookie = account + "; " + guest) =>
  new NextRequest(origin + "/api/" + path, {
    method: data ? "POST" : "GET",
    headers: {
      origin,
      cookie,
      "content-type": "application/json",
      "x-customer-action": "1"
    },
    body: JSON.stringify(data)
  });
const profile = () =>
  load(resolve(src, "app/api/account/profile/route.ts")).GET(
    request("account/profile")
  );

async function history(action, extra) {
  const { POST } = load(
    resolve(src, "app/api/account/history/[action]/route.ts")
  );
  const result = await POST(
    request("account/history/" + action, { ...credentials, ...extra }),
    { params: Promise.resolve({ action }) }
  );
  assert.equal(result.headers.get("cache-control"), "private, no-store");
  return { status: result.status, body: await result.json() };
}

test("guest works during account outage and partial configuration closes new account operations", async () => {
  const { POST } = load(resolve(src, "app/api/orders/session/route.ts"));
  const checkout = { version: 2, expectedTotal: 100, contactMode: "call" };
  const idempotencyKey = "v2." + "K".repeat(43);
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body) });
    if (url.endsWith("/portal/session"))
      return Response.json({ expiresAt: Date.now() + 60000, idempotencyKey });
    return Response.json({ error: "UNAVAILABLE" }, { status: 404 });
  };
  assert.equal((await profile()).status, 503);
  const sale = await POST(request("orders/session", { checkout }, guest));
  assert.equal(sale.status, 200);
  assert.equal((await sale.json()).idempotencyKey, idempotencyKey);
  assert.equal(calls.at(-1).body.customerSessionDigest, undefined);
  const { accountEnabled } = load(resolve(src, "lib/strapi.ts"));
  for (const key of [
    "CUSTOMER_ACCOUNT_ENABLED",
    "CUSTOMER_ACCOUNT_API_TOKEN",
    "ORDER_PORTAL_ENABLED",
    "ORDER_PORTAL_API_TOKEN"
  ]) {
    const previous = process.env[key];
    delete process.env[key];
    assert.equal(accountEnabled(), false, key);
    assert.equal((await profile()).status, 404);
    assert.equal((await history("request")).status, 404);
    process.env[key] = previous;
  }
  assert.equal(calls.length, 2);
});

test("a missing or paused claims capability exposes only granted history and never a pilot or guest hint", async () => {
  const retained = {
    orders: [card],
    eligible: [],
    phoneRevision: 1,
    claimsEnabled: false
  };
  for (const claimsEnabled of [undefined, false, true]) {
    globalThis.fetch = async () =>
      Response.json({
        ...retained,
        claimsEnabled,
        eligible: [card],
        candidates: [card],
        pilotIds: ["private"],
        customerId: "private"
      });
    const expected = claimsEnabled
      ? { ...retained, claimsEnabled, eligible: [card] }
      : retained;
    assert.deepEqual(await history("read"), { status: 200, body: expected });
    assert.deepEqual((await history("read", { eligibleOnly: true })).body, {
      ...expected,
      orders: []
    });
  }
});

test("stale archive controls receive a retryable pause and cannot ask an earlier CMS to grant access", async () => {
  for (const action of ["request", "attach"]) {
    const input =
      action === "attach" ? { phoneRevision: 1, refs: [card.ref] } : {};
    globalThis.fetch = async (_url, init) => {
      const sent = JSON.parse(init.body);
      if (sent.input.claimsVersion !== 1)
        return Response.json({ accepted: true });
      return Response.json(
        { error: "CLAIMS_PAUSED", customerId: "private" },
        { status: 409 }
      );
    };
    assert.deepEqual(await history(action, input), {
      status: 409,
      body: { error: "CLAIMS_PAUSED" }
    });
    assert.equal(
      (await history(action, { ...input, claimsVersion: 1 })).status,
      400
    );
    globalThis.fetch = async () =>
      Response.json({ error: "Unknown path" }, { status: 404 });
    assert.deepEqual(await history(action, input), {
      status: 503,
      body: { error: "UNAVAILABLE" }
    });
  }
});

test("a missing portal or account token prompts only previous buyers to review guest prices", async () => {
  let signed = false;
  const loadPage = createLoader({
    "@/componets/molecules/Breadcrumb": { Breadcrumb: "nav" },
    "@/componets/pages/CheckoutPage": { CheckoutPage: "checkout" },
    "@/utils/seo/breadcrumbs": { getBreadcrumbProps: async () => ({}) },
    "next-intl/server": {
      getTranslations: async () => (key) => key,
      getMessages: async () => ({})
    },
    "next/headers": {
      cookies: async () => ({
        get: () => (signed ? { value: session } : undefined)
      })
    }
  });
  const { default: page } = loadPage(
    resolve(src, "app/[locale]/cart/checkout/page.tsx")
  );
  const render = async () =>
    (await page({ params: Promise.resolve({ locale: "uk" }) })).props
      .children[1].props;
  for (const [key, portal] of [
    ["ORDER_PORTAL_API_TOKEN", false],
    ["CUSTOMER_ACCOUNT_API_TOKEN", true]
  ]) {
    const token = process.env[key];
    delete process.env[key];
    for (signed of [false, true]) {
      const checkout = await render();
      assert.equal(checkout.portal, portal);
      assert.equal(checkout.account, undefined);
      assert.equal(checkout.reviewGuest, signed);
      assert.equal(JSON.stringify(checkout).includes(session), false);
    }
    process.env[key] = token;
  }
});
