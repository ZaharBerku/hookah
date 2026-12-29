import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { test } from "node:test";

const require = createRequire(import.meta.url);
const { z } = require("@strapi/utils");
const { Ability } = require("@casl/ability");
const { STALE_RUN_MS, acquireDealerSampleLock, waitForSupplierRuns, withSupplierLock } = require("../src/supplier-watch/crawl.js");

const { readDealerListing } = require("../src/supplier-watch/adapters/kalyanchik-opt.js");
const { stopSupplierWatchScheduler } = require("../src/supplier-watch/scheduler.js");

const PRICE_LABEL = "Ваша ціна";
const NORMALIZED_PRICE_LABEL = "ваша ціна";
const CURRENCY = "грн";
const DEBT_LABEL = "Борг";
const WHOLESALE_PRICE = "Оптова ціна: 1 150 грн";
const NORMALIZED_WHOLESALE_PRICE = "оптова ціна: 1 150 грн";
const PRIVATE_DEBT = "Ваш борг 12 500 грн";
const PRIVATE_ORDER = "Ваше замовлення № 12";
const STOCK_AND_CART_LABELS = [
  "В наявності", "Немає в наявності", "Під замовлення", "Под заказ", "В кошик", "Додати в кошик", "В корзину", "Купити",
];
const { SUPPLIER_UID, SUPPLIER_WATCH_UID } = require("../src/supplier-watch/content-types.js");
const { PRODUCT_UID } = require("../src/supplier-watch/permissions.js");
const { registerSupplierWatchMcpTools } = require("../src/supplier-watch/mcp-tools.js");

const READ = "plugin::content-manager.explorer.read";
const TOOL = "supplier_watch_dealer_sample";
const SITE = "https://opt.kalyanchik.ua";
const LISTING = SITE + "/component/shlangi-dlja-kaljana/?route=product/category&page=1&session_id=listed-secret&sid=opaque-id";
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
  conditionalSubject,
  lastRunAt,
} = {}) => {
  const requests = [];
  const queries = [];
  const permissions = [];
  const sleeps = [];
  let time = 0;
  const tools = new Map();
  // The supplier lock confirms dealer checks with one statement of the query builder; here it matches no row.
  const statement = {
    where: () => statement,
    select: () => statement,
    whereIn: () => statement,
    whereRaw: () => statement,
    update: async () => 0,
  };
  const strapi = {
    db: {
      dialect: { client: "sqlite" },
      metadata: {
        get: () => ({
          tableName: "items",
          attributes: {
            dealerEvidence: { columnName: "dealer_evidence" },
            supplier: { joinTable: { name: "items_supplier_lnk", joinColumn: { name: "item_id" }, inverseJoinColumn: { name: "supplier_id" } } },
          },
        }),
      },
      transaction: (work) => work({ trx: Object.assign(() => statement, { raw: () => null }) }),
      query: () => ({ updateMany: async () => ({ count: 1 }), findOne: async () => null }),
    },
    ai: { mcp: { registerTool: (tool) => tools.set(tool.name, tool) } },
    documents(uid) {
      assert.ok(allowed && supplierRead && !conditionalSubject, "The permission check runs before any database read");
      if (uid === SUPPLIER_UID) {
        return { findOne: async (query) => {
          queries.push(query);
          return { adapter, requestDelayMs: 750, ...(lastRunAt && { lastRunAt, lastRunStatus: "running" }) };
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
      case "/account/order/4312/":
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
  const ability = new Ability([
    ...(allowed ? [{ action: READ, subject: PRODUCT_UID, fields: ["purchasePrice"] }] : []),
    ...(supplierRead ? [{ action: READ, subject: SUPPLIER_UID }] : []),
  ].map((rule) => ({
    ...rule,
    ...(conditionalSubject === rule.subject && { conditions: { createdBy: { id: 7 } } }),
  })));
  const can = ability.can.bind(ability);
  ability.can = (...permission) => {
    permissions.push(permission);
    return can(...permission);
  };
  const run = tool.createHandler(strapi, { userAbility: ability });
  return {
    strapi, requests, queries, permissions, sleeps, inputSchema,
    advance: (ms) => { time += ms; },
    call: async (args = {}) => {
      const result = await run({ args: inputSchema.parse({ supplier: "supplier-doc", ...args }) });
      tool.resolveOutputSchema().parse(result.structuredContent);
      return result;
    },
  };
};

test("samples one listing using a new cookie session and strips secrets from both outputs", async () => {
  const { call, requests, queries, sleeps, advance } = setup();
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
  assert.equal(sample.finalUrl, SITE + "/component/shlangi-dlja-kaljana/?page=1&route=product%2Fcategory");
  assert.equal(sample.status, 200);
  assert.equal(sample.parseError, null);
  assert.equal(sample.redirectError, null);
  assert.equal(sample.costsCount, 2);
  assert.equal(sample.pricedCount, 0);
  assert.equal(sample.incomplete, true);
  assert.equal(sample.catalogHtml, null);
  assert.equal(sample.cards.length, 1);
  assert.match(sample.cards[0].html, /^<div class="productions-slider__card">[\s\S]*<\/div>$/);
  assert.deepEqual(sample.cards[0].priceBlocks, [
    '<span class="prod-price__opt">1500 UAH</span>',
  ]);
  assert.doesNotMatch(JSON.stringify(result), /dealer@example|dealer&#64;|pass(?:&|%26)word|cookie-value|csrf-secret|dealer-form-token-value|listed-secret|opaque-id|other-secret|\bonclick\b|<script|<style|<form|<input|<noscript|\wSecret/);

  advance(60_000);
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
  assert.equal(sample.catalogHtml, "<main>\n  [omitted .account]\n  [omitted .phone]\n  [omitted .address]\n  [omitted .balance]");
  assert.deepEqual(sample.priceBlocks, []);
  assert.equal(sample.parseError, "not a listing page");
  assert.equal(sample.costsCount, 0);
  assert.equal(sample.incomplete, true);
  assert.doesNotMatch(JSON.stringify(result), /Sample Owner|380501234567|Example Avenue|7200 UAH/);
});

test("skips product cards that are outside the catalog container", async () => {
  const listing = '<a href="/logout/">Sign out</a><main><div class="productions-slider__card">Unrelated carousel</div></main>';
  const { call } = setup({ listing });
  const { structuredContent: sample } = await call();
  assert.deepEqual(sample.cards, []);
  assert.match(sample.catalogHtml, /productions-slider__card/);
  assert.doesNotMatch(sample.catalogHtml, /Unrelated carousel/);
});

const PRIVATE_MARKUP = '<header class="dealer-masthead"><p>Sample Owner +380501234567</p>' +
  '<p class="price">7200 UAH</p></header>' +
  '<div class="dealer-account"><a href="/789_account/">Account owner</a><span class="cost">8100 UAH</span></div>' +
  '<aside><span class="opt">8200 UAH</span></aside>' +
  '<div id="dealer-sidebar"><span class="cost">8300 UAH</span></div>' +
  '<footer><span class="cost">8400 UAH</span></footer>';

test("samples other card classes, article cards and other catalog containers", async (t) => {
  const variants = [
    { catalog: "catalog-block__right", list: "catalog-list", tag: "div", card: "dealer-tile", reason: "listing page has no product cards" },
    { catalog: "catalog-block__right", list: "catalog-list", tag: "article", card: "productions-slider__card", reason: "listing page has no product cards" },
    { catalog: "new-catalog", list: "dealer-grid", tag: "div", card: "productions-slider__card", reason: "not a listing page" },
  ];
  for (const { catalog, list, tag, card, reason } of variants) {
    await t.test(`${catalog} / ${tag}.${card}`, async () => {
      const tile = (href, price, currency = " " + CURRENCY) => `<${tag} class="${card}" title="Sample Owner"><a href="${href}">Product title</a>
        <span class="wholesale-opt" data-price="77777" title="Private title">Price: ${price}${currency}</span>
      </${tag}>`;
      const listing = `<a href="/logout/">Sign out</a><main class="${catalog}" title="Private main title">
        ${PRIVATE_MARKUP}<div class="phone"><span class="price">8500 UAH</span></div>
        <div class="address">Example Avenue</div><div id="${list}" class="listing-grid">
          ${tile("/123_product/", "1 499,50")}
          ${tile("https://opt.kalyanchik.ua/456_product/", "2222", " UAH")}
          ${tile("https://other.example/555_other/", "3333")}
        </div><span class="unit-cost">412</span>
        <p class="wholesale-price">Price unavailable.</p>
        <p>Unrelated main text</p></main>`;
      const { call } = setup({ listing });
      const result = await call({ maxCards: 2 });
      const sample = result.structuredContent;
      assert.equal(sample.parseError, reason);
      assert.equal(sample.costsCount, 0);
      assert.equal(sample.pricedCount, 0);
      assert.equal(sample.cards.length, 2);
      assert.match(sample.cards[0].html, new RegExp(`^<${tag} class="${card}">`));
      assert.ok(sample.cards[0].html.includes(`1 499,50 ${CURRENCY}`));
      assert.match(sample.cards[1].html, />price: 2222 UAH<\/span>/);
      assert.deepEqual(sample.cards[0].priceBlocks, [`<span class="wholesale-opt">price: 1 499,50 ${CURRENCY}</span>`]);
      assert.deepEqual(sample.priceBlocks, sample.cards.flatMap(({ priceBlocks }) => priceBlocks));
      assert.ok(sample.catalogHtml.startsWith(`<main class="${catalog}">`));
      assert.ok(sample.catalogHtml.includes('<div class="listing-grid">'));
      assert.ok(!sample.catalogHtml.includes(CURRENCY));
      assert.doesNotMatch(sample.catalogHtml, /\d{3}|Product title|\bhref=|\btitle=|\bdata-price=/);
      assert.match(sample.catalogHtml, /\[omitted \.account\]/);
      assert.doesNotMatch(JSON.stringify(result), /Sample Owner|380501234567|[78][1-5]00 UAH|7200 UAH|Example Avenue|Private title|Private main title|Price unavailable|Unrelated main text/);
      assert.doesNotMatch(sample.cards.map(({ html }) => html).join(""), /3333|dealer-grid|catalog-list/);
    });
  }
});

test("bounds the outline and the price fragments", async () => {
  const nested = "<div>".repeat(7) + '<span class="visible-at-nine"><i class="too-deep"></i></span>' + "</div>".repeat(7);
  const filler = '<div class="layout-section"><span class="layout-slot"></span></div>'.repeat(500);
  const listing = `<a href="/logout/">Sign out</a><main><article><a href="/123_product/">Product</a>
    <span class="opt">1500 ${CURRENCY}</span>${nested}${filler}</article></main>`;
  const { call } = setup({ listing });
  const { structuredContent: sample } = await call({ maxCards: 1 });
  assert.equal(sample.cards.length, 1);
  assert.ok(sample.cards[0].html.includes(`1500 ${CURRENCY}`));
  assert.ok(Buffer.byteLength(sample.cards[0].html) <= 3 * 1024);
  assert.ok(Buffer.byteLength(sample.catalogHtml) <= 8 * 1024);
  assert.match(sample.catalogHtml, /layout-slot/);
  assert.match(sample.catalogHtml, /visible-at-nine/);
  assert.doesNotMatch(sample.catalogHtml, /too-deep|1500/);
});

test("preserves price tags and classes while dropping styles and deduplicating nested price blocks", async () => {
  const listing = `<a href="/logout/">Sign out</a><main><article><a href="/123_product/">Product</a>
    <div class="opt"><s>2000 UAH</s><del>1900 UAH</del><strike>1800 UAH</strike>
    <span class="old-price">1750 UAH</span>
    <span style="text-decoration: line-through">1700</span>
    <span style="color: red">1500 UAH</span></div></article></main>`;
  const { call } = setup({ listing });
  const { structuredContent: sample } = await call();
  assert.match(sample.cards[0].html, /<s>2000 UAH<\/s><del>1900 UAH<\/del><strike>1800 UAH<\/strike>/);
  assert.match(sample.cards[0].html, /<span class="old-price">1750 UAH<\/span>/);
  assert.equal(sample.cards[0].priceBlocks.length, 1);
  assert.match(sample.cards[0].priceBlocks[0], /^<div class="opt">/);
  assert.doesNotMatch(sample.cards[0].priceBlocks[0], /1700/);
  assert.doesNotMatch(sample.cards[0].priceBlocks[0], /style=/);
});

test("keeps only permitted card text and attributes through private-looking wrappers", async () => {
  const listing = `<a href="/logout/">Sign out</a><div class="page customer-logged">
    <main class="catalog-block__right"><div id="catalog-list">
      <div class="productions-slider__card item unavailable" id="product-9867">
        <div class="card-header"><a href="/123_product/?sid=hidden-query" title='{"csrf":"x"}'>Product title</a></div>
        <div class="price-customer ref-4312">${PRICE_LABEL}: 1 250 ${CURRENCY}</div>
        <div class="navbar canvas">Internal Notes</div>
        <div class="unrelated" aria-label="Hidden Label" content="424242" alt="Hidden Alt" value="Hidden Value">Internal Notes 8321</div>
        <address>Private Owner +380501234567</address>
      </div></div></main></div>`;
  const { call } = setup({ listing });
  const { structuredContent: sample } = await call();
  assert.equal(sample.cards.length, 1);
  const { html, priceBlocks } = sample.cards[0];
  assert.match(html, /item unavailable/);
  assert.match(html, /card-header.*href="\/123_product\/">Product title/);
  assert.match(html, /navbar canvas/);
  assert.match(html, /price-customer ref-#/);
  assert.ok(priceBlocks[0].includes(`${NORMALIZED_PRICE_LABEL}: 1 250 ${CURRENCY}`));
  assert.doesNotMatch(html, /9867|4312|hidden-query|csrf|aria-label|content=|title=|alt=|value=|Hidden|Internal Notes|8321|<address|Private Owner|380501234567/);
});

test("uses OpenCart content and finds a plain cell price for a product with an adapter ID", async () => {
  const productHref = "/123_kalyan-hornet-flash/";
  const listing = `<a href="/logout/">Sign out</a><div class="page customer-logged"><div id="content">
    <div class="mini-cart"><a href="/123_cart-item/">Cart product</a><span class="price">7866 UAH</span></div>
    <div id="order-4312" class="order-price">7211 UAH</div>
    <div id="dealer-account-5566"><span class="cost">8655 UAH</span></div>
    <div class="product-layout"><div class="product-thumb" data-product='{"price":1250}' data-cost="10">
      <h3><a href="${productHref}">Product by ID</a></h3><table><tr><td>1250 UAH</td></tr></table>
      <script>window.item = {"cost": 99899};</script><script>window.other = {"secret": "private value"};</script>
      <div data-name='{"display_price":1}'>Other text</div>
    </div></div></div></div>`;
  const { call } = setup({ listing });
  const { structuredContent: sample } = await call();
  assert.equal(sample.cards.length, 1);
  assert.match(sample.catalogHtml, /^<div id="content">/);
  assert.match(sample.catalogHtml, /\[omitted \.account\]/);
  assert.match(sample.cards[0].html, /Product by ID/);
  assert.deepEqual(sample.cards[0].priceBlocks, ["<td>1250 UAH</td>"]);
  assert.deepEqual(sample.priceBlocks, ["<td>1250 UAH</td>"]);
  assert.deepEqual(sample.priceHints, { scripts: 1, dataAttributes: 2 });
  assert.doesNotMatch(JSON.stringify(sample), /4312|order-price|7866|7211|8655|Cart product|99899|private value|data-product|Other text/);
});

test("chooses a populated container, then falls back to the body", async () => {
  const card = '<article><a href="/123_product/">Product</a><div class="opt">1500 UAH</div></article>';
  for (const [bodyClass, markup, root, cards] of [
    ["", '<div class="container"></div><div class="products container">' + card + card + "</div>", '<div class="products container">', 2],
    ["", '<div class="container"><div class="dealer-account"></div></div>', "<body>", 0],
    ["customer-logged", '<a href="/123_product/"><h3>Product</h3><span class="opt">1500 UAH</span></a>' +
      '<span class="customer">7200 UAH</span>', '<body class="customer-logged">', 1],
  ]) {
    const { call } = setup({ listing: `<body class="${bodyClass}"><a href="/logout/">Sign out</a>${markup}</body>` });
    const { structuredContent: sample } = await call();
    assert.equal(sample.catalogHtml.split("\n")[0], root);
    assert.equal(sample.cards.length, cards);
    assert.doesNotMatch(JSON.stringify(sample), /7200 UAH/);
  }
});

test("keeps only a product title and masks phones, emails and non-product IDs", async () => {
  const listing = `<a href="/logout/">Sign out</a><div class="layout has-sidebar"><main><article>
    <a href="/12345_product-67890/?sid=hidden-query"><span class="prod-name">Product +380 (50) 123-45-67 067 123 45 67 123.456.789 sample@other.example</span><span>Private owner name</span></a>
    <a href="/delivery-details-1234567/">Alex, Example Street 12</a>
    <span class="prod-price__opt">1 500</span>
    <a href="/manager-contacts">Widget owner 067 123 45 67 ${DEBT_LABEL}: 12 500 ${CURRENCY}</a>
    </article><div class="manager-widget cost" data-price="12500"><a href="/manager-contacts">Widget owner +380501234567</a>
      <span>${DEBT_LABEL}: 12 500 ${CURRENCY}</span><script>const price = 12500</script></div>
    <div class="mini-cart" data-price="12500"><script>const price = 12500</script></div>
    <div id="account-jane-doe"><span class="price">6200 UAH</span></div>
    <dealer@example.com></dealer@example.com>
    <div class="row"><a href="/22222_recommended/">Recommended product</a><span class="balance-price">7200 UAH</span></div>
    </main></div>`;
  const { call } = setup({ listing });
  const { structuredContent: sample } = await call();
  assert.equal(sample.cards.length, 1);
  assert.match(sample.cards[0].html, /href="\/12345_product-#\/">/);
  assert.match(sample.cards[0].html, /<a>\[text\]<\/a>/);
  assert.match(sample.cards[0].html, /Product \[redacted\]/);
  assert.deepEqual(sample.priceBlocks, ['<span class="prod-price__opt">1 500</span>']);
  assert.match(sample.catalogHtml, /^<main>/);
  assert.match(sample.catalogHtml, /\[omitted \.account\]/);
  assert.match(sample.catalogHtml, /\[tag\]/);
  assert.deepEqual(sample.priceHints, { scripts: 0, dataAttributes: 0 });
  assert.doesNotMatch(JSON.stringify(sample), /Private owner|Widget owner|Street|manager-contacts|jane|dealer@example|hidden-query|1234567|380|067|123\.456\.789|other\.example|12 500|6200|7200/);
});

test("finds a price and title inside a link-wrapped card", async () => {
  const listing = '<a href="/logout/">Sign out</a><main><a href="/123_product/" class="tile">' +
    '<h3>Wrapped product</h3><span class="cost">1 500</span><span>Internal name</span></a></main>';
  const { call } = setup({ listing });
  const { structuredContent: sample } = await call();
  assert.equal(sample.cards.length, 1);
  assert.match(sample.cards[0].html, /^<a class="tile" href="\/123_product\/">/);
  assert.match(sample.cards[0].html, /<h3>Wrapped product<\/h3>/);
  assert.doesNotMatch(sample.cards[0].html, /Internal name/);
  assert.deepEqual(sample.priceBlocks, ['<span class="cost">1 500</span>']);
});

test("ignores product evidence below a strong private ancestor even when it has price tokens", async () => {
  const listing = '<a href="/logout/">Sign out</a><div class="account-price"><main>' +
    '<article><a href="/123_product/">Private product</a><span class="opt">1 500</span></article>' +
    '</main></div><body><main class="catalog"><p>Visible catalog</p></main></body>';
  const { call } = setup({ listing });
  const { structuredContent: sample } = await call();
  assert.equal(sample.catalogHtml.split("\n")[0], '<main class="catalog">');
  assert.deepEqual(sample.cards, []);
  assert.deepEqual(sample.priceBlocks, []);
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

test("serializes allowed labels as UTF-8 and replaces other text", async () => {
  const { call } = setup({
    listing: fixture("kalyanchik-dealer-sample.html").replace("Dealer price markup", `${PRICE_LABEL}: 1250 ${CURRENCY} Private words &lt;img&gt;`),
  });
  const { structuredContent: sample } = await call();
  const price = `${NORMALIZED_PRICE_LABEL}: 1250 ${CURRENCY} [text]`;
  assert.ok(sample.cards[0].html.includes(price));
  assert.ok(sample.cards[0].priceBlocks.includes(`<div class="wholesale-price">${price}</div>`));
  assert.doesNotMatch(sample.cards[0].html, /Private words|img/);
});

test("follows dealer redirects within one session and reports the final catalog path", async () => {
  const { call, requests, sleeps } = setup({
    loginRedirect: "/simplelogin/",
    postRedirect: "/account/",
    listingRedirect: "/component/shlangi-dlja-kaljana?route=product/category&page=2&sid=redirect-id",
  });
  const { structuredContent: sample } = await call();
  assert.equal(sample.loginVerified, true);
  assert.equal(sample.status, 200);
  assert.equal(sample.finalUrl, SITE + "/component/shlangi-dlja-kaljana?page=2&route=product%2Fcategory");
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
  assert.equal(sample.finalUrl, SITE + "?route=account%2Flogin");
  assert.equal(sample.pathMismatch, true);
  assert.match(sample.redirectError, /redirect was refused/);
  assert.deepEqual(requests.map(({ url }) => url), [SITE + "/login/", SITE + "/index.php?route=account/login"]);
});

test("withholds catalog markup after a redirect to a different path or route", async () => {
  for (const [listingRedirect, finalUrl] of [
    ["/account/order/4312/?sid=redirect-id", SITE],
    ["/component/shlangi-dlja-kaljana?route=account/account", SITE + "?route=account%2Faccount"],
  ]) {
    const { call } = setup({ listingRedirect });
    const { structuredContent: sample } = await call();
    assert.equal(sample.status, 200);
    assert.equal(sample.finalUrl, finalUrl);
    assert.equal(sample.loginVerified, true);
    assert.equal(sample.pathMismatch, true);
    assert.deepEqual(sample.cards, []);
    assert.equal(sample.catalogHtml, null);
    assert.deepEqual(sample.priceBlocks, []);
    assert.match(sample.parseError, /requested listing path or route/);
    assert.equal(sample.costsCount, 0);
  }
});

test("counts redirects per request across the dealer session", async () => {
  const { call, requests } = setup({
    loginRedirect: "/simplelogin/",
    postRedirect: "/account/",
    accountRedirect: "/account/welcome/",
    listingRedirect: "/component/shlangi-dlja-kaljana?route=product/category&page=2",
  });
  const { structuredContent: sample } = await call();
  assert.equal(sample.status, 200);
  assert.equal(sample.loginVerified, true);
  assert.equal(sample.cards.length, 2);
  assert.equal(sample.redirectError, null);
  assert.equal(requests.length, 7);
});

test("reports a redirect limit on a single request", async () => {
  const { call, requests } = setup({ loginRedirect: "/login/" });
  const { structuredContent: sample } = await call();
  assert.equal(sample.loginVerified, false);
  assert.match(sample.redirectError, /exceeded the redirect limit/);
  assert.equal(sample.status, 302);
  assert.equal(requests.length, 4);
  assert.deepEqual(sample.cards, []);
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

test("rejects creator-conditional supplier and product read permissions", async () => {
  for (const conditionalSubject of [SUPPLIER_UID, PRODUCT_UID]) {
    const { call, queries, requests } = setup({ conditionalSubject });
    const result = await call();
    assert.equal(result.isError, true);
    assert.match(result.structuredContent.message, /unconditional read access/);
    assert.deepEqual(queries, []);
    assert.deepEqual(requests, []);
  }
});

test("refuses samples during a supplier watch run and for 60 seconds after a sample", async () => {
  const { call, requests, strapi, advance } = setup();
  await withSupplierLock({ strapi, supplier: { id: 1, documentId: "supplier-doc", adapter: "kalyanchik-opt" } }, async () => {
    const result = await call();
    assert.equal(result.isError, true);
    assert.match(result.structuredContent.message, /supplier watch run/);
    assert.deepEqual(requests, []);
    return { status: "ok" };
  });

  assert.equal((await call()).structuredContent.ok, true);
  advance(59_999);
  const limited = await call();
  assert.equal(limited.isError, true);
  assert.match(limited.structuredContent.message, /60 seconds/);
  assert.equal(requests.length, 3);
  advance(1);
  assert.equal((await call()).structuredContent.ok, true);
  assert.equal(requests.length, 6);
});

test("a persisted running status blocks samples only for six hours", async () => {
  for (const [age, allowed] of [[STALE_RUN_MS, false], [STALE_RUN_MS + 1, true]]) {
    const { call, advance, requests } = setup({ lastRunAt: new Date(0).toISOString() });
    advance(age);
    const result = await call();
    assert.equal(result.structuredContent.ok, allowed);
    assert.equal(requests.length, allowed ? 3 : 0);
  }
});

test("retains neighboring currency units and takes fallback cards in listing order", async () => {
  const listing = `<a href="/logout/">Sign out</a><main>
    <article class="item unavailable"><a href="/100_first/">First product</a>
      <div class="price"><b>1 250</b> <span>UAH</span></div></article>
    <article><a href="/200_second/">Second product</a><div class="price">2200 UAH</div></article>
  </main>`;
  const { call } = setup({ listing });
  const { structuredContent: sample } = await call({ maxCards: 1 });
  assert.equal(sample.cards.length, 1);
  assert.match(sample.cards[0].html, /item unavailable.*First product/);
  assert.deepEqual(sample.cards[0].priceBlocks, ['<div class="price"><b>1 250</b> <span>UAH</span></div>']);
});


test("uses the adapter's identified links for every card in the dealer fixture", async () => {
  const listing = fixture("kalyanchik-dealer-listing.html");
  const { costs } = readDealerListing(listing, LISTING, LISTING);
  const { structuredContent: sample } = await setup({ listing }).call();
  assert.equal(sample.cards.length, 3);
  assert.equal(sample.cards.length, costs.length);
  assert.equal(sample.costsCount, costs.length);
  assert.equal(sample.pricedCount, 2);
  assert.deepEqual(sample.cards.map(({ html }) => /href="([^"]+)"/.exec(html)?.[1]), [
    "/10238_kalyan_hornet_eco_#/", "/kalyan-hornet-flash/", "/10277_kalyan_hornet_wing/",
  ]);
});

const realisticListing = ({
  heading = "", stock = "", dealerStock = "", price = WHOLESALE_PRICE, extra = "", beforeDealerPrice = "",
} = {}) => '<a href="/logout/">Sign out</a>' + fixture("listing-first-page.html")
  .replace(/https?:\/\/(?:www\.)?kalyanchik\.ua\//g, SITE + "/")
  .replace('<div class="catalog-block__right production-opt">', '<div class="catalog-block__right production-opt">' + heading)
  .replace('<div class="prod-opt--padding" >', '<div class="prod-opt--padding">' + stock + extra)
  .replace('<div class="prod-opt__link">', beforeDealerPrice + '<div class="prod-opt__link">' +
    dealerStock + '<span class="prod-price__opt">' + price + '</span>');

test("returns the entire adapter card including the sibling dealer price block", async () => {
  const { structuredContent: sample } = await setup({ listing: realisticListing() }).call();
  assert.equal(sample.cards.length, 3);
  assert.equal(sample.catalogHtml, null);
  const { html, priceBlocks } = sample.cards[0];
  assert.match(html, /^<div class="productions-slider__card">/);
  assert.match(html, /class="prod-opt--padding"/);
  assert.match(html, /class="prod-opt__link"/);
  assert.ok(html.includes(NORMALIZED_WHOLESALE_PRICE));
  assert.ok(priceBlocks.some((block) => block.includes(NORMALIZED_WHOLESALE_PRICE)));
});

test("keeps known cards with stock and cart labels", async () => {
  const stock = STOCK_AND_CART_LABELS.map((label) => '<span class="stock">' + label + '</span>').join("") +
    '<button class="btn add-to-cart">Add to cart</button>';
  const { structuredContent: sample } = await setup({ listing: realisticListing({ stock }) }).call();
  assert.equal(sample.cards.length, 3);
  assert.ok(sample.cards[0].html.includes(NORMALIZED_WHOLESALE_PRICE));
  assert.equal(sample.cards[0].html.match(/class="stock"/g)?.length, STOCK_AND_CART_LABELS.length);
  assert.match(sample.cards[0].html, /class="btn add-to-cart"/);
});

test("keeps the dealer price immediately after a stock status in the listing fixture", async () => {
  const price = "1150 грн";
  const listing = realisticListing({ dealerStock: "<span>Під замовлення</span>", price });
  const { structuredContent: sample } = await setup({ listing }).call({ maxCards: 1 });
  const priceBlock = '<span class="prod-price__opt">' + price + '</span>';
  assert.ok(sample.cards[0].html.includes(priceBlock));
  assert.ok(sample.cards[0].priceBlocks.some((block) => block.includes(priceBlock)));
});

test("masks cart totals and paired cart values while retaining add-to-cart controls", async () => {
  const extra = `<p>Ваш кошик: 1250 грн</p>
    <table><tr><th><span>У кошику: 3</span></th><td>2460 грн</td></tr></table>
    <dl><dt>В корзине</dt><dd>3570 грн</dd><dt>Basket:</dt><dd>4680 грн</dd></dl>
    <button class="btn add-to-cart"><span class="button-label">Додати в кошик</span></button>`;
  const { structuredContent: sample } = await setup({ listing: realisticListing({ extra }) }).call({ maxCards: 1 });
  assert.match(sample.cards[0].html, /<button class="btn add-to-cart"><span class="button-label">\[text\]<\/span><\/button>/);
  assert.ok(sample.cards[0].html.includes(NORMALIZED_WHOLESALE_PRICE));
  assert.doesNotMatch(JSON.stringify(sample), /1250|2460|3570|4680/);
});

test("masks inline siblings of private card labels up to the next block or price", async () => {
  for (const privateValue of [
    "Борг: <b>12 500 грн</b>",
    "Ваш кошик: <strong>1250 грн</strong>",
    "<span>Борг:</span> <b>12 500 грн</b>",
  ]) {
    const listing = realisticListing({ price: "1 150 грн" }).replace(
      /<div class="productions-slider__card\s*"[^>]*>/,
      '<div class="productions-slider__card">' + privateValue +
        '<span class="prod-price__rrp">1 500 грн</span>' +
        "Борг: <b>1250 грн</b><div><span>1600 грн</span></div>",
    );
    const { structuredContent: sample } = await setup({ listing }).call({ maxCards: 1 });
    const { html, priceBlocks } = sample.cards[0];
    const price = '<span class="prod-price__opt">1 150 грн</span>';
    assert.ok(html.includes(price));
    assert.ok(priceBlocks.includes(price));
    assert.ok(html.includes('<span class="prod-price__rrp">1 500 грн</span>'));
    assert.ok(html.includes("<div><span>1600 грн</span></div>"));
    assert.doesNotMatch(JSON.stringify(sample), /12 500|1250/);
  }
});

test("keeps all cards with a cart-related category heading and private text beside the catalog", async () => {
  const { structuredContent: baseline } = await setup({ listing: realisticListing() }).call();
  assert.equal(baseline.cards.length, 3);
  for (const listing of [
    realisticListing().replace("Кальяны оптом</h1>", "Кошики для вугілля</h1>"),
    realisticListing({ heading: "<p>Оформляйте замовлення через менеджера</p>" }),
  ]) {
    const { structuredContent: sample } = await setup({ listing }).call();
    assert.deepEqual(sample.cards, baseline.cards);
    assert.doesNotMatch(JSON.stringify(sample), /Оформляйте|менеджера/);
  }
});

test("keeps fallback cards when their container has private text", async () => {
  const cards = [
    '<article><a href="/123_product/">First</a><span class="price">1500 UAH</span></article>',
    '<article><a href="/456_product/">Second</a><span class="price">1600 UAH</span></article>',
  ];
  for (const count of [1, 2]) {
    const listing = '<a href="/logout/">Sign out</a><main><div>Ваш кошик: 1250 грн' +
      cards.slice(0, count).join("") + "</div></main>";
    const { structuredContent: sample } = await setup({ listing }).call();
    assert.equal(sample.cards.length, count);
    assert.doesNotMatch(JSON.stringify(sample), /1250/);
  }
});

test("masks every value paired with private table and definition labels", async () => {
  const extra = `<table>
    <thead><tr><th colspan="2">Public</th><th>Ваш кошик:</th></tr></thead>
    <tbody><tr><td>7010 грн</td><td>7020 грн</td><td>7030 грн</td></tr>
    <tr><td>7040 грн</td><th class="cart-total" scope="row">Subtotal</th><td>7050 грн</td></tr>
    <tr><th>Борг</th><td>7060 грн</td><td>7070 грн</td></tr>
    <tr><td>7080 грн</td><td>7090 грн</td><td>7100 грн</td></tr></tbody>
    </table>
    <dl><dt>В корзине</dt><dd>7110 грн</dd><dd>7120 грн</dd>
    <dt>Retail</dt><dd>7130 грн</dd></dl>`;
  const { structuredContent: sample } = await setup({ listing: realisticListing({ extra }) }).call({ maxCards: 1 });
  const { html } = sample.cards[0];
  for (const amount of [7010, 7020, 7080, 7090, 7130]) assert.ok(html.includes(`${amount} грн`));
  assert.doesNotMatch(JSON.stringify(sample), /7030|7040|7050|7060|7070|7100|7110|7120/);
});

test("masks row spans and shared definition values for private labels", async () => {
  const extra = `<table><tbody>
    <tr><th rowspan="2" scope="row">Борг</th><td>7140 грн</td></tr>
    <tr><td>7150 грн</td></tr>
    <tr><th>Retail</th><td>7160 грн</td></tr>
    <tr><th rowspan="0" scope="rowgroup">Ваш кошик:</th><td>7170 грн</td></tr>
    <tr><td>7180 грн</td></tr>
    </tbody><tbody><tr><th>Retail</th><td>7190 грн</td></tr></tbody></table>
    <dl><dt>Борг:</dt><dt>Subtotal</dt><dd>7200 грн</dd><dd>7210 грн</dd>
    <dt>Subtotal</dt><dt>Ваш кошик:</dt><dd>7220 грн</dd>
    <dt>Retail</dt><dd>7230 грн</dd></dl>`;
  const { structuredContent: sample } = await setup({ listing: realisticListing({ extra }) }).call({ maxCards: 1 });
  const { html } = sample.cards[0];
  for (const amount of [7160, 7190, 7230]) assert.ok(html.includes(`${amount} грн`));
  assert.doesNotMatch(JSON.stringify(sample), /7140|7150|7170|7180|7200|7210|7220/);
});

test("keeps a discount and its explicit currency while omitting private card text", async () => {
  const extra = '<ul><li>' + PRIVATE_DEBT + '</li></ul><p>' + PRIVATE_ORDER + '</p>' +
    '<span class="price">' + PRIVATE_DEBT + '</span>' +
    '<table><tr><td>' + PRIVATE_DEBT + '</td></tr></table><dl><dd>' + PRIVATE_DEBT + '</dd></dl>';
  const price = '<span>-10%</span> 900 ' + CURRENCY + ' <span>4312</span> Internal reference';
  const { structuredContent: sample } = await setup({ listing: realisticListing({ price, extra }) }).call();
  assert.equal(sample.cards.length, 3);
  const { html, priceBlocks } = sample.cards[0];
  assert.ok(html.includes('<span>-10%</span> 900 ' + CURRENCY));
  assert.ok(priceBlocks.some((block) => block.includes('900 ' + CURRENCY)));
  assert.equal(html.match(/\[omitted\]/g)?.length, 5);
  assert.doesNotMatch(JSON.stringify(sample), /12 500|4312|Internal reference/);
});

test("keeps the adapter card when its only price evidence is masked", async () => {
  const listing = realisticListing({ price: 'Internal reference <span>4321</span>' })
    .replace(/<span class="prod-price__opt">[^<]*<\/p>/, '<span class="prod-price__rrp">Unpriced</span>');
  const { structuredContent: sample } = await setup({ listing }).call({ maxCards: 1 });
  assert.equal(sample.cards.length, 1);
  assert.match(sample.cards[0].html, /^<div class="productions-slider__card">/);
  assert.match(sample.cards[0].html, /class="prod-opt__link"/);
  assert.deepEqual(sample.cards[0].priceBlocks, []);
  assert.doesNotMatch(sample.cards[0].html, /4321/);
});

test("preserves bare RRP in a price block and masks bare amounts in layout wrappers", async () => {
  const listing = realisticListing({ extra: "48211", beforeDealerPrice: '<span class="prod-price__rrp">1200</span>' });
  const { structuredContent: sample } = await setup({ listing }).call({ maxCards: 1 });
  assert.ok(sample.cards[0].priceBlocks.includes('<span class="prod-price__rrp">1200</span>'));
  assert.doesNotMatch(sample.cards[0].html, /48211/);
});

test("uses the known-card byte limit for the adapter's complete card", async () => {
  const beforeDealerPrice = '<div class="product-detail"></div>'.repeat(500);
  const { structuredContent: sample } = await setup({ listing: realisticListing({ beforeDealerPrice }) }).call({ maxCards: 1 });
  assert.equal(Buffer.byteLength(sample.cards[0].html), 15 * 1024);
  assert.match(sample.cards[0].html, /^<div class="productions-slider__card">/);
});

test("recognizes OpenCart product IDs in fallback and drops every other query parameter", async () => {
  const listing = '<a href="/logout/">Sign out</a><main><article>' +
    '<a href="/index.php?route=product/product&amp;product_id=123&amp;sid=hidden-query">Product title</a>' +
    '<span class="price--old">1500</span></article><article>' +
    '<a href="/index.php?route=account/order&amp;product_id=456">Account order</a>' +
    '<span class="price">9900 UAH</span></article></main>';
  const { structuredContent: sample } = await setup({ listing }).call();
  assert.equal(sample.cards.length, 1);
  assert.ok(sample.cards[0].html.includes('href="/index.php?route=product/product&amp;product_id=123">Product title'));
  assert.deepEqual(sample.priceBlocks, ['<span class="price--old">1500</span>']);
  assert.doesNotMatch(JSON.stringify(sample), /hidden-query|9900/);
});

test("drops non-product hrefs and titles, even below the listing path", async () => {
  const listing = `<a href="/logout/">Sign out</a><main><article>
    <a href="/123_product/">Product</a><span class="price">1500 UAH</span>
    <a href="delivery-details-1234567/">Private Street 12</a><a href="/call/380-50-123-45-67/">Call</a>
    </article><article><a href="delivery-details-1234567/">Private Street 12</a><span class="price">3200 UAH</span></article></main>`;
  const { structuredContent: sample } = await setup({ listing }).call();
  assert.equal(sample.cards.length, 1);
  assert.deepEqual([...sample.cards[0].html.matchAll(/href="([^"]+)"/g)].map((match) => match[1]), ["/123_product/"]);
  assert.doesNotMatch(JSON.stringify(sample), /Private Street|1234567|380-50|3200/);
});

test("keeps recommendations separate from summaries with private visible text", async () => {
  for (const wrapper of ["main", "div"]) {
    const listing = `<a href="/logout/">Sign out</a><${wrapper} class="page"><div class="layout">
      <section class="recommendations"><a href="/123_product/">Product</a></section>
      <section class="summary"><h2>${DEBT_LABEL}</h2><span class="price">12 500 ${CURRENCY}</span></section>
      </div></${wrapper}>`;
    const { structuredContent: sample } = await setup({ listing }).call();
    assert.deepEqual(sample.cards, []);
    assert.doesNotMatch(JSON.stringify(sample), /12 500/);
  }
});

test("does not emit a card that contains a private section alongside a valid price", async () => {
  const listing = `<a href="/logout/">Sign out</a><main><article>
    <a href="/123_product/">Product</a><span class="price">1500 UAH</span>
    <section><h2>${DEBT_LABEL}</h2><span class="price">12 500 ${CURRENCY}</span></section>
    </article></main>`;
  const { structuredContent: sample } = await setup({ listing }).call();
  assert.deepEqual(sample.cards, []);
});

test("requires an independent product card below the page wrapper", async () => {
  const listing = '<a href="/logout/">Sign out</a><div class="page">' +
    '<section><a href="/123_product/">Product</a></section><section><span class="price">1500 UAH</span></section></div>';
  const { structuredContent: sample } = await setup({ listing }).call();
  assert.deepEqual(sample.cards, []);
});

test("drops arbitrary IDs and keeps prices below weak wrappers while masking other numbers", async () => {
  const listing = `<a href="/logout/">Sign out</a><main id="customer-jane-doe"><article>
    <a href="/123_product/">Product</a><div class="customer"><span class="price">1 500</span></div>
    <div class="prod-opt--padding">Order number: <span>4312</span></div>
    <span class="price-customer-id">48211</span>
    <span class="price">73900 <span>Internal reference</span></span></article></main>`;
  const { structuredContent: sample } = await setup({ listing }).call();
  assert.equal(sample.cards.length, 1);
  assert.deepEqual(sample.priceBlocks, ['<span class="price">1 500</span>']);
  assert.doesNotMatch(JSON.stringify(sample), /4312|48211|73900|jane|doe/);
});

test("recognizes hyphenated price and cost classes in fallback cards", async () => {
  const blocks = ["price-new", "product-price", "wholesale-price", "product__cost--old"]
    .map((name, index) => `<span class="${name}">${1500 + index}</span>`);
  const listing = `<a href="/logout/">Sign out</a><main><article>
    <a href="/123_product/">Product</a>${blocks.join("")}
    <div class="prod-opt--padding">6120</div><div class="production-opt">7230</div></article></main>`;
  const { structuredContent: sample } = await setup({ listing }).call({ maxCards: 1 });
  assert.equal(sample.cards.length, 1);
  assert.deepEqual(sample.cards[0].priceBlocks, blocks);
  assert.doesNotMatch(sample.cards[0].html, /6120|7230/);
});

test("masks bare numbers in price blocks with weak private tokens", async () => {
  const extra = '<span class="price-customer-number">48211</span>' +
    '<span class="price-client"><b class="price">48212</b></span>' +
    '<span class="price-customer">1 250 грн</span>' +
    '<span class="price-user"><b>1 350</b><span>грн</span></span>';
  const { structuredContent: sample } = await setup({ listing: realisticListing({ extra }) }).call({ maxCards: 1 });
  const { html, priceBlocks } = sample.cards[0];
  assert.match(html, /<span class="price-customer-number">#<\/span>/);
  assert.match(html, /<b class="price">#<\/b>/);
  assert.ok(priceBlocks.includes('<span class="price-customer">1 250 грн</span>'));
  assert.ok(priceBlocks.includes('<span class="price-user"><b>1 350</b><span>грн</span></span>'));
  assert.doesNotMatch(JSON.stringify(sample), /48211|48212/);
});

test("stops a supplier crawl queued behind a dealer sample before it can start", async () => {
  const { strapi } = setup();
  const supplier = { id: 1, documentId: "supplier-doc", adapter: "kalyanchik-opt" };
  const release = acquireDealerSampleLock(supplier);
  assert.equal(typeof release, "function");
  let started = false;
  const crawl = withSupplierLock({ strapi, supplier }, async () => {
    started = true;
    return { status: "ok" };
  });
  try {
    const keepAlive = setTimeout(() => {}, 100);
    try {
      assert.equal(await waitForSupplierRuns(0), false);
    } finally {
      clearTimeout(keepAlive);
    }
    assert.equal(await stopSupplierWatchScheduler(strapi, { timeoutMs: 0 }), true);
    assert.equal(started, false);
  } finally {
    release();
    await crawl;
  }
  assert.equal(started, false);
  assert.equal((await crawl).locked, false);
});
