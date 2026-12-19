import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { z } = require("@strapi/utils");
const { SUPPLIER_UID, SUPPLIER_WATCH_UID } = require("../src/supplier-watch/content-types.js");
const { PRODUCT_UID } = require("../src/supplier-watch/permissions.js");
const { registerSupplierWatchMcpTools } = require("../src/supplier-watch/mcp-tools.js");

const READ = "plugin::content-manager.explorer.read";
const TOOL = "supplier_watch_dealer_sample";
const SITE = "https://opt.kalyanchik.ua";
const LISTING = SITE + "/component/shlangi-dlja-kaljana/?page=1&session_id=listed-secret&sid=opaque-id";
const ENV = { KALYANCHIK_DEALER_LOGIN: "dealer@example.com", KALYANCHIK_DEALER_PASSWORD: "pass&word" };
const fixture = (name) => readFileSync(new URL("./fixtures/supplier-watch/" + name, import.meta.url), "utf8");

const setup = ({
  adapter = "kalyanchik-opt",
  allowed = true,
  listing = fixture("kalyanchik-dealer-sample.html"),
  listingStatus = 200,
  supplierRead = allowed,
  loginRedirect = null,
  postRedirect = null,
  accountRedirect = null,
  listingRedirect = null,
  cookies = [],
  extraLoginFields = "",
} = {}) => {
  const requests = [];
  const queries = [];
  const permissions = [];
  const sleeps = [];
  let time = 0;
  const tools = new Map();
  const strapi = {
    ai: { mcp: { registerTool: (tool) => tools.set(tool.name, tool) } },
    documents(uid) {
      assert.ok(allowed && supplierRead, "The permission check runs before any database read");
      if (uid === SUPPLIER_UID) {
        return { findOne: async (query) => {
          queries.push(query);
          return { adapter, requestDelayMs: 750 };
        } };
      }
      assert.equal(uid, SUPPLIER_WATCH_UID);
      return { findMany: async (query) => {
        queries.push(query);
        return !query.filters.listingUrl || query.filters.listingUrl === LISTING ? [{ listingUrl: LISTING }] : [];
      } };
    },
  };
  const request = async (url, { headers, method, body }) => {
    requests.push({ url: url.href, cookie: headers.Cookie, method, body });
    switch (url.pathname) {
      case "/login/":
      case "/simplelogin/":
        if (url.pathname === "/login/" && loginRedirect) return { status: 302, headers: { location: loginRedirect } };
        return {
          status: 200,
          headers: { "set-cookie": ["session=first-cookie-value; HttpOnly", ...cookies] },
          body: Buffer.from(fixture("kalyanchik-dealer-login.html")
            .replace("test-token", "dealer-form-token-value")
            .replace('<input name="token"', extraLoginFields + '<input name="token"')),
        };
      case "/index.php":
        return {
          status: postRedirect ? 302 : 200,
          headers: { location: postRedirect, "set-cookie": ["session=sample-cookie-value; HttpOnly"] },
        };
      case "/account/":
        if (accountRedirect) return { status: 302, headers: { location: accountRedirect } };
      case "/account/welcome/":
        return { status: 200, body: Buffer.from(listing) };
      case "/component/shlangi-dlja-kaljana/":
        if (listingRedirect && url.href === LISTING) return { status: 302, headers: { location: listingRedirect } };
      case "/component/shlangi-dlja-kaljana":
        return { status: listingStatus, headers: {}, body: Buffer.from(listing) };
      default:
        assert.fail("Unexpected request " + url.pathname);
    }
  };
  registerSupplierWatchMcpTools(strapi, {
    zod: z,
    deps: { dealerSample: { request, env: ENV, now: () => time, sleep: async (ms) => {
      sleeps.push(ms);
      time += ms;
    } } },
  });
  const tool = tools.get(TOOL);
  const inputSchema = tool.resolveInputSchema();
  const run = tool.createHandler(strapi, { userAbility: { can: (...permission) => {
    permissions.push(permission);
    return permission[1] === SUPPLIER_UID ? supplierRead : allowed;
  } } });
  return {
    requests, queries, permissions, sleeps, inputSchema,
    call: async (args = {}) => {
      const result = await run({ args: inputSchema.parse({ supplier: "supplier-doc", ...args }) });
      tool.resolveOutputSchema().parse(result.structuredContent);
      return result;
    },
  };
};

test("samples one listing using a new cookie session and strips secrets from both outputs", async () => {
  const { call, requests, queries, sleeps } = setup();
  const result = await call({ maxCards: 1 });
  const sample = result.structuredContent;
  assert.deepEqual(queries, [
    { documentId: "supplier-doc" },
    { filters: { supplier: { documentId: "supplier-doc" }, enabled: true }, sort: "id:asc", limit: 1 },
  ]);
  assert.deepEqual(requests.map(({ url }) => url), [SITE + "/login/", SITE + "/index.php?route=account/login", LISTING]);
  assert.deepEqual(sleeps, [750, 750]);
  assert.deepEqual(requests.map(({ cookie }) => cookie), [undefined, "session=first-cookie-value", "session=sample-cookie-value"]);
  assert.equal(requests[1].method, "POST");
  assert.deepEqual(Object.fromEntries(new URLSearchParams(requests[1].body)), {
    token: "dealer-form-token-value", email: ENV.KALYANCHIK_DEALER_LOGIN, password: ENV.KALYANCHIK_DEALER_PASSWORD,
  });
  assert.equal(sample.loginVerified, true);
  assert.equal(sample.finalUrl, SITE + "/component/shlangi-dlja-kaljana/?page=1");
  assert.equal(sample.status, 200);
  assert.equal(sample.costsCount, 2);
  assert.equal(sample.pricedCount, 1);
  assert.equal(sample.incomplete, true);
  assert.equal(sample.catalogHtml, null);
  assert.equal(sample.cards.length, 1);
  assert.match(sample.cards[0].html, /^<div class="productions-slider__card">[\s\S]*<\/div>$/);
  assert.deepEqual(sample.cards[0].priceBlocks, [
    '<span class="prod-price__opt" itemprop="price" content="1500">1500 UAH</span>',
    '<div class="wholesale-price">Dealer price markup</div>',
  ]);
  assert.doesNotMatch(JSON.stringify(result), /dealer@example|dealer&#64;|pass(?:&|%26)word|cookie-value|csrf-secret|dealer-form-token-value|listed-secret|opaque-id|other-secret|\bonclick\b|<script|<style|<form|<input|<noscript|\wSecret/);

  await call({ listingUrl: LISTING });
  assert.equal(requests[3].cookie, undefined);
  assert.deepEqual(queries.at(-1), {
    filters: { supplier: { documentId: "supplier-doc" }, enabled: true, listingUrl: LISTING },
    sort: "id:asc", limit: 1,
  });
});

const ACCOUNT = '<a href="/logout/">Sign out</a><main><p>Account holder: Sample Owner</p>' +
  '<p>Phone: +380501234567</p><p>Address: Example Avenue</p><p>Balance: 7200 UAH</p></main>';

test("withholds account details when the page has no catalog container", async () => {
  const { call } = setup({ listing: ACCOUNT });
  const result = await call();
  const sample = result.structuredContent;
  assert.equal(sample.loginVerified, true);
  assert.deepEqual(sample.cards, []);
  assert.equal(sample.catalogHtml, null);
  assert.equal(sample.costsCount, 0);
  assert.equal(sample.incomplete, true);
  assert.doesNotMatch(JSON.stringify(result), /Sample Owner|380501234567|Example Avenue|7200 UAH/);
});

test("skips product cards that are outside the catalog container", async () => {
  const listing = '<a href="/logout/">Sign out</a><main><div class="productions-slider__card">Unrelated carousel</div></main>';
  const { call } = setup({ listing });
  const { structuredContent: sample } = await call();
  assert.deepEqual(sample.cards, []);
  assert.equal(sample.catalogHtml, null);
});

test("rejects account and unconfigured catalog URLs before opening a dealer session", async () => {
  const { call, requests } = setup({ listing: ACCOUNT });
  for (const listingUrl of [SITE + "/account/", SITE + "/component/unconfigured/"]) {
    const result = await call({ listingUrl });
    assert.equal(result.isError, true);
    assert.match(result.structuredContent.message, /enabled watch/);
  }
  assert.deepEqual(requests, []);
});

test("keeps prices and classes when the dealer sets short cookie and form values", async () => {
  const { call } = setup({
    listing: fixture("kalyanchik-dealer-sample.html").replace(">1500 UAH", ">1 150 UAH"),
    cookies: ["viewed=1", "currency=UAH", "language=ru-ru", "unrelated=price"],
    extraLoginFields: '<input name="session_id" type="hidden" value="card">',
  });
  const { structuredContent: sample } = await call();
  assert.equal(sample.cards.length, 2);
  assert.match(sample.cards[0].html, /class="productions-slider__card"/);
  assert.match(sample.cards[0].priceBlocks[0], /1 150 UAH/);
});

test("serializes Cyrillic labels as UTF-8 and escapes markup in text", async () => {
  const { call } = setup({
    listing: fixture("kalyanchik-dealer-sample.html").replace("Dealer price markup", "РРЦ Купить &lt;img&gt;"),
  });
  const { structuredContent: sample } = await call();
  assert.match(sample.cards[0].priceBlocks[1], /РРЦ Купить &lt;img&gt;/);
});

test("follows dealer redirects within one session and reports the final catalog path", async () => {
  const { call, requests, sleeps } = setup({
    loginRedirect: "/simplelogin/",
    postRedirect: "/account/",
    listingRedirect: "/component/shlangi-dlja-kaljana?page=2&sid=redirect-id",
  });
  const { structuredContent: sample } = await call();
  assert.equal(sample.loginVerified, true);
  assert.equal(sample.status, 200);
  assert.equal(sample.finalUrl, SITE + "/component/shlangi-dlja-kaljana?page=2");
  assert.deepEqual(requests.map(({ method }) => method), [undefined, undefined, "POST", undefined, undefined, undefined]);
  assert.equal(requests[3].cookie, "session=sample-cookie-value");
  assert.equal(requests[5].cookie, "session=sample-cookie-value");
  assert.deepEqual(sleeps, [750, 750]);
});

test("refuses a redirect outside the dealer origin before sending a request", async () => {
  const { call, requests } = setup({ postRedirect: "https://example.com/account/?sid=redirect-id" });
  const { structuredContent: sample } = await call();
  assert.equal(sample.loginVerified, false);
  assert.equal(sample.status, 302);
  assert.equal(sample.finalUrl, SITE + "/index.php");
  assert.deepEqual(requests.map(({ url }) => url), [SITE + "/login/", SITE + "/index.php?route=account/login"]);
});

test("withholds catalog markup if a configured watch redirects to the account", async () => {
  const { call } = setup({ listingRedirect: "/account/?sid=redirect-id" });
  const { structuredContent: sample } = await call();
  assert.equal(sample.status, 200);
  assert.equal(sample.finalUrl, SITE + "/account/");
  assert.deepEqual(sample.cards, []);
  assert.equal(sample.catalogHtml, null);
  assert.equal(sample.costsCount, 0);
});

test("limits the total number of redirects across dealer requests", async () => {
  const { call, requests } = setup({
    loginRedirect: "/simplelogin/",
    postRedirect: "/account/",
    accountRedirect: "/account/welcome/",
    listingRedirect: "/component/shlangi-dlja-kaljana?page=2",
  });
  const { structuredContent: sample } = await call();
  assert.equal(sample.status, 302);
  assert.equal(sample.loginVerified, false);
  assert.equal(requests.length, 6);
  assert.equal(requests.at(-1).url, LISTING);
});

test("requires read access to product purchase prices before any supplier lookup", async () => {
  const { call, permissions, requests } = setup({ allowed: false });
  const result = await call();
  assert.equal(result.isError, true);
  assert.match(result.structuredContent.message, /read access to product purchase prices/);
  assert.deepEqual(permissions, [[READ, PRODUCT_UID, "purchasePrice"]]);
  assert.deepEqual(requests, []);
});

test("requires supplier read permission before any supplier lookup", async () => {
  const { call, permissions, requests } = setup({ supplierRead: false });
  const result = await call();
  assert.equal(result.isError, true);
  assert.match(result.structuredContent.message, /read access to suppliers/);
  assert.deepEqual(permissions, [[READ, PRODUCT_UID, "purchasePrice"], [READ, SUPPLIER_UID]]);
  assert.deepEqual(requests, []);
});

test("rejects suppliers using another adapter", async () => {
  const { call, requests, queries } = setup({ adapter: "kalyanchik-retail" });
  const result = await call();
  assert.equal(result.isError, true);
  assert.match(result.structuredContent.message, /kalyanchik-opt supplier/);
  assert.equal(queries.length, 1);
  assert.deepEqual(requests, []);
});

test("rejects listing URLs outside the exact HTTPS dealer origin", async () => {
  const { call, requests } = setup();
  for (const listingUrl of [
    "http://opt.kalyanchik.ua/list",
    "https://opt.kalyanchik.ua.example.com/list",
    "https://opt.kalyanchik.ua:8443/list",
    "https://dealer:password@opt.kalyanchik.ua/list",
    "https://opt.kalyanchik.ua@elsewhere.example/list",
    "/relative/list",
  ]) {
    const result = await call({ listingUrl });
    assert.equal(result.isError, true);
    assert.match(result.structuredContent.message, /HTTPS listing URL on opt.kalyanchik.ua/);
    assert.doesNotMatch(JSON.stringify(result), /dealer:password/);
  }
  assert.deepEqual(requests, []);
});

test("enforces the card limit and returns the listing status on an HTTP error", async () => {
  const { call, inputSchema, requests } = setup({ listingStatus: 403 });
  assert.equal(inputSchema.parse({ supplier: "doc" }).maxCards, 3);
  assert.equal(inputSchema.safeParse({ supplier: "doc", maxCards: 6 }).success, false);
  const { structuredContent: sample } = await call();
  assert.equal(requests.length, 3);
  assert.equal(sample.status, 403);
  assert.equal(sample.loginVerified, false);
  assert.deepEqual(sample.cards, []);
});
