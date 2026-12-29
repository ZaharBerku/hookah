import { NextRequest } from "next/server.js";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const origin = "https://shop.test";
const cookie = "__Host-order";
const original = { ...process.env };
const realFetch = globalThis.fetch;
const hash = (value) => createHash("sha256").update(value).digest("hex");
const calls = [];
const request = (path, input = {}, headers = {}) =>
  new NextRequest(origin + "/api/" + path, {
    method: "POST",
    body: JSON.stringify(input),
    headers: {
      origin,
      "content-type": "application/json",
      "x-customer-action": "1",
      ...headers
    }
  });
const session = (...args) =>
  load(resolve(src, "app/api/orders/session/route.ts")).POST(
    request("orders/session", ...args)
  );
const expiresAt = Date.now() + 30 * 86400000;
beforeEach(() => {
  Object.assign(process.env, {
    STRAPI_URL: "http://127.0.0.1:1337",
    ORDER_PORTAL_ENABLED: "true",
    ORDER_PORTAL_API_TOKEN: "portal",
    CUSTOMER_ACCOUNT_ENABLED: "true",
    CUSTOMER_ACCOUNT_API_TOKEN: "account"
  });
  calls.length = 0;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body, init });
    return Response.json(
      url.endsWith("/session")
        ? { expiresAt, signedOut: true, sessionDigest: body.sessionDigest }
        : { authenticated: false }
    );
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const key of [
    "STRAPI_URL",
    "ORDER_PORTAL_ENABLED",
    "ORDER_PORTAL_API_TOKEN",
    "CUSTOMER_ACCOUNT_ENABLED",
    "CUSTOMER_ACCOUNT_API_TOKEN"
  ]) {
    if (original[key] === undefined) delete process.env[key];
    else process.env[key] = original[key];
  }
});

test("a private preflight establishes a reusable cookie before the order and never returns a credential", async () => {
  const result = await session();
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("cache-control"), "private, no-store");
  assert.deepEqual(await result.json(), { expiresAt });
  const value = result.cookies.get(cookie);
  assert.match(value.value, /^[A-Za-z0-9_-]{43}$/);
  assert.equal(value.secure, true);
  assert.equal(value.httpOnly, true);
  assert.equal(value.path, "/");
  assert.equal(value.sameSite, "lax");
  assert.equal(value.maxAge, 2592000);
  assert.equal(calls[0].body.sessionDigest, hash(value.value));
  const second = await session({}, { cookie: cookie + "=" + value.value });
  assert.equal(second.cookies.get(cookie).value, value.value);
  assert.equal(calls[1].body.create, false);
});

test("a foreign request or missing service token cannot establish a browser session", async () => {
  assert.equal(
    (await session({}, { origin: "https://invalid.test" })).status,
    403
  );
  assert.equal((await session({ sessionDigest: "a".repeat(64) })).status, 400);
  delete process.env.ORDER_PORTAL_API_TOKEN;
  assert.equal((await session()).status, 503);
  assert.equal(calls.length, 0);
});

test("only explicit logout revokes this device's guest access, even after disabling new orders", async () => {
  process.env.ORDER_PORTAL_ENABLED = "false";
  const { POST } = load(resolve(src, "app/api/account/auth/[action]/route.ts"));
  const secret = "X".repeat(43);
  for (const action of ["logout", "logoutAll", "close"]) {
    calls.length = 0;
    const input =
      action === "close"
        ? { consent: true, password: "long secret phrase" }
        : {};
    const result = await POST(
      request("account/auth/" + action, input, {
        cookie: cookie + "=" + secret
      }),
      { params: Promise.resolve({ action }) }
    );
    const guest = calls.find((call) => call.url.endsWith("/portal/session"));
    if (action === "close") {
      assert.equal(guest, undefined);
      assert.equal(result.cookies.has(cookie), false);
    } else {
      assert.equal(result.cookies.get(cookie).maxAge, 0);
      assert.equal(guest.body.sessionDigest, hash(secret));
      assert.equal(guest.body.logout, true);
      assert.equal(guest.init.headers.Authorization, "Bearer portal");
    }
  }
});

test("an expired guest cookie is cleared without starting another checkout or logging out the account", async () => {
  globalThis.fetch = async () =>
    Response.json({ error: "ORDER_ACCESS" }, { status: 403 });
  const response = await session({}, { cookie: cookie + "=" + "X".repeat(43) });
  assert.equal(response.status, 403);
  assert.equal(response.cookies.get(cookie)?.maxAge, 0);
  assert.equal(response.cookies.has("__Host-customer"), false);
});

test("an authorized archive view preserves missing revisions and never forwards private fields", async () => {
  const { POST } = load(resolve(src, "app/api/orders/query/route.ts"));
  const ref = "F".repeat(43);
  const view = {
    ref,
    status: "cancelled",
    revision: null,
    contentRevision: null,
    allowedActions: []
  };
  globalThis.fetch = async () =>
    Response.json({ ...view, customerId: "hidden" });
  const result = await POST(
    request(
      "orders/query",
      { ref },
      {
        cookie:
          cookie + "=" + "X".repeat(43) + "; __Host-customer=" + "Y".repeat(43)
      }
    )
  );
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), view);
});

test("account cookies on a disabled storefront require an explicit review without sending a digest", async () => {
  process.env.CUSTOMER_ACCOUNT_ENABLED = "false";
  const checkout = { version: 2, expectedTotal: 100, contactMode: "call" };
  const headers = { cookie: "__Host-customer=" + "A".repeat(43) };
  await session({ checkout }, headers);
  await session({ checkout, asGuest: true }, headers);
  assert.equal(calls.length, 2);
  for (const { body } of calls) {
    assert.equal(body.customerSessionDigest, undefined);
    assert.equal(body.accountCookiePresent, true);
  }
  assert.equal(calls[0].body.asGuest, undefined);
  assert.equal(calls[1].body.asGuest, true);
});
