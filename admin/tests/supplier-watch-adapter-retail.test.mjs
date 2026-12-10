import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { adapterHasOptions, getAdapter } = require("../src/supplier-watch/adapters/index.js");
const adapter = require("../src/supplier-watch/adapters/kalyanchik-retail.js");
const { HttpError } = require("../src/supplier-watch/http.js");
const { crawlSupplier } = require("../src/supplier-watch/crawl.js");
const { SUPPLIER_ITEM_UID, SUPPLIER_UID, SUPPLIER_WATCH_UID } = require("../src/supplier-watch/content-types.js");

const fixture = (name) => readFileSync(new URL(`./fixtures/supplier-watch/kalyanchik-retail/${name}`, import.meta.url), "utf8");
const SITE = "https://kalyanchik.ua";
const COLOURS_URL = `${SITE}/uk/kalyan-yahya-tube/`;
const NO_OPTIONS_URL = `${SITE}/uk/kaljan-hornet-ember/`;
const OUT_OF_STOCK_URL = `${SITE}/uk/reguljator-zhara-yahya-ignis-black/`;
const VISIBLE_PRICE = '<span class="one-card__price">Ціна: 1999 грн   </span>';
const isParseError = (pattern) => (error) => {
  assert.equal(error.code, "SUPPLIER_PARSE_ERROR");
  assert.match(error.message, pattern);
  return true;
};
const replaceOnce = (text, from, to) => {
  assert.ok(text.includes(from), `fixture contains ${from}`);
  return text.replace(from, to);
};

describe("kalyanchik-retail registration", () => {
  test("the registry returns the adapter, which watches single product pages with colour options", () => {
    assert.equal(getAdapter("kalyanchik-retail"), adapter);
    assert.equal(adapter.baseUrl, `${SITE}/`);
    assert.equal(adapter.productPageWatches, true);
    assert.equal(adapter.parseListing, undefined);
    assert.equal(adapterHasOptions("kalyanchik-retail"), true);
    assert.ok(adapter.requestTimeoutMs >= 60_000);
  });
});

describe("kalyanchik-retail URLs", () => {
  test("reads every URL in Ukrainian on the bare host", () => {
    assert.equal(adapter.normalizeUrl("https://kalyanchik.ua/setka-s-ramkoj-14-5mm/"), `${SITE}/uk/setka-s-ramkoj-14-5mm/`);
    assert.equal(adapter.normalizeUrl("http://www.kalyanchik.ua/uk/setka-s-ramkoj-14-5mm/?utm_source=x#top"), `${SITE}/uk/setka-s-ramkoj-14-5mm/`);
    assert.equal(adapter.normalizeUrl(" https://kalyanchik.ua//uk//kaljan-hornet-ember/ "), NO_OPTIONS_URL);
  });

  test("refuses other hosts, the wholesale site and credentials", () => {
    assert.throws(() => adapter.normalizeUrl("https://opt.kalyanchik.ua/123_x/"), isParseError(/not a kalyanchik\.ua URL/));
    assert.throws(() => adapter.normalizeUrl("https://evil.test/uk/x/"), isParseError(/not a kalyanchik\.ua URL/));
    assert.throws(() => adapter.normalizeUrl("https://user:secret@kalyanchik.ua/uk/x/"), isParseError(/credentials/));
    assert.throws(() => adapter.normalizeUrl("ftp://kalyanchik.ua/uk/x/"), isParseError(/not a kalyanchik\.ua URL/));
  });
});

describe("kalyanchik-retail product pages", () => {
  test("an in-stock page with colours", () => {
    const product = adapter.parseProduct(fixture("product-colours.html"), COLOURS_URL);
    assert.deepEqual(
      { ...product, images: product.images.length },
      {
        externalId: "4861",
        url: COLOURS_URL,
        name: "Кальян Hornet Tube",
        brand: "Hornet",
        model: "21715",
        price: 599,
        inStock: true,
        options: [
          { name: "Black", id: "4974" },
          { name: "Red", id: "4988" },
          { name: "Blue", id: "4989" },
          { name: "White", id: "4990" },
        ],
        images: 11,
      }
    );
    assert.ok(product.images.every((image) => image.startsWith(`${SITE}/image/`)));
  });

  test("an in-stock page without options", () => {
    const product = adapter.parseProduct(fixture("product-no-options.html"), NO_OPTIONS_URL);
    assert.equal(product.externalId, "5121");
    assert.equal(product.name, "Кальян Hornet Ember");
    assert.equal(product.price, 1999);
    assert.equal(product.inStock, true);
    assert.deepEqual(product.options, []);
  });

  test("an out-of-stock page keeps its price", () => {
    const product = adapter.parseProduct(fixture("product-out-of-stock.html"), OUT_OF_STOCK_URL);
    assert.deepEqual(
      [product.externalId, product.name, product.brand, product.model, product.price, product.inStock],
      ["3738", "Регулятор жару Yahya Ignis Black", "YAHYA", "27259", 189, false]
    );
  });

  test("a discounted page gives the old, regular price", () => {
    const product = adapter.parseProduct(fixture("product-discount.html"), NO_OPTIONS_URL);
    assert.equal(product.price, 1999);
  });

  test("a struck-out old price without a currency is not glued to the new one", () => {
    const page = replaceOnce(fixture("product-no-options.html"), VISIBLE_PRICE, `<s>2 299</s> ${VISIBLE_PRICE}`);
    assert.equal(adapter.parseProduct(page, NO_OPTIONS_URL).price, 2299);
  });

  test("a higher price in the page's own microdata wins over a lower visible price", () => {
    const page = replaceOnce(fixture("product-no-options.html"), VISIBLE_PRICE, '<span class="one-card__price">Ціна: 1499 грн</span>');
    assert.equal(adapter.parseProduct(page, NO_OPTIONS_URL).price, 1999);
  });

  test("a price block whose prices differ more than twice is refused", () => {
    const page = replaceOnce(fixture("product-no-options.html"), VISIBLE_PRICE, `${VISIBLE_PRICE} <span>Безкоштовна доставка від 5000 грн</span>`);
    assert.throws(() => adapter.parseProduct(page, NO_OPTIONS_URL), /prices on the page differ more than 2 times/);
  });

  test("prices of related products are ignored", () => {
    const page = replaceOnce(fixture("product-no-options.html"), '<meta itemprop="price" content="450">', '<meta itemprop="price" content="9999">');
    assert.equal(adapter.parseProduct(page, NO_OPTIONS_URL).price, 1999);
  });
});

describe("kalyanchik-retail broken pages", () => {
  test("a Cloudflare challenge is a parse error that names it", () => {
    assert.ok(adapter.isChallengePage(fixture("cloudflare-challenge.html")));
    assert.ok(!adapter.isChallengePage(fixture("product-colours.html")), "Cloudflare scripts on a real page are not a challenge");
    assert.throws(() => adapter.parseProduct(fixture("cloudflare-challenge.html"), OUT_OF_STOCK_URL), isParseError(/Cloudflare challenge/));
  });

  test("the not-found page, a category and an empty page are not product pages", () => {
    assert.throws(() => adapter.parseProduct(fixture("not-found.html"), `${SITE}/uk/gone/`), isParseError(/not a product page/));
    assert.throws(() => adapter.parseProduct("<html><body><div class=\"catalog-block__right\"></div></body></html>", SITE), isParseError(/not a product page/));
    assert.throws(() => adapter.parseProduct("  ", SITE), isParseError(/empty product page/));
  });

  test("the Russian version is refused", () => {
    assert.throws(() => adapter.parseProduct(fixture("product-russian.html"), `${SITE}/uk/setka-s-ramkoj-14-5mm/`), isParseError(/Russian version/));
  });

  test("a page without a price, a stock status or an id is refused", () => {
    const page = fixture("product-no-options.html");
    assert.throws(() => adapter.parseProduct(replaceOnce(page, VISIBLE_PRICE, ""), NO_OPTIONS_URL), isParseError(/without a price/));
    assert.throws(
      () => adapter.parseProduct(replaceOnce(page, '<span class="one-card__available">', "<span>"), NO_OPTIONS_URL),
      isParseError(/without a stock status/)
    );
    assert.throws(
      () => adapter.parseProduct(page.replaceAll('name="product_id" value="5121"', 'name="product_id" value=""'), NO_OPTIONS_URL),
      isParseError(/without a product id/)
    );
  });

  test("a price in another currency is refused", () => {
    const page = replaceOnce(fixture("product-no-options.html"), '<meta itemprop="priceCurrency" content="UAH">', '<meta itemprop="priceCurrency" content="USD">');
    assert.throws(() => adapter.parseProduct(page, NO_OPTIONS_URL), isParseError(/unexpected currency "USD"/));
  });
});

describe("kalyanchik-retail crawl on Strapi", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let clock = Date.parse("2026-12-01T03:00:00.000Z");
  const now = () => new Date(clock);
  const nextDay = () => {
    clock += 24 * 60 * 60 * 1000;
  };

  before(async () => {
    app = await startStrapi({ name: "supplier_watch_retail" });
    strapi = app.strapi;
  });

  after(() => app?.stop());

  const createSite = (pages) => {
    const requests = [];
    const failures = new Map();
    return {
      requests,
      pages,
      failures,
      fetchText: async (url) => {
        requests.push(url);
        if (failures.has(url)) throw failures.get(url);
        if (!pages.has(url)) throw new HttpError("HTTP 404", { url, status: 404 });
        return { url, status: 200, text: pages.get(url) };
      },
    };
  };

  const setup = async (name, watchUrls) => {
    const supplier = await strapi.documents(SUPPLIER_UID).create({
      data: { name, baseUrl: `${SITE}/`, adapter: "kalyanchik-retail", enabled: true, requestDelayMs: 5000 },
    });
    const watches = [];
    for (const [index, listingUrl] of watchUrls.entries()) {
      watches.push(await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: supplier.documentId, title: `Page ${index}`, listingUrl } }));
    }
    return { supplier, watches };
  };

  const crawl = (supplier, site) => {
    nextDay();
    return crawlSupplier({ strapi, supplier: supplier.documentId, fetchText: site.fetchText, now });
  };

  const rows = (supplier) =>
    strapi.db.query(SUPPLIER_ITEM_UID).findMany({
      where: { supplier: { documentId: supplier.documentId } },
      populate: { watch: { select: ["documentId"] } },
      orderBy: { externalId: "asc" },
    });

  const snapshot = async (supplier) => (await rows(supplier)).map(({ updatedAt, ...row }) => row);

  test("a product-page watch records its item, reads the page once and marks it read", async () => {
    const { supplier, watches } = await setup("Kalyanchik retail 1", [
      "https://kalyanchik.ua/kaljan-hornet-ember/",
      OUT_OF_STOCK_URL,
    ]);
    const site = createSite(
      new Map([
        [NO_OPTIONS_URL, fixture("product-discount.html")],
        [OUT_OF_STOCK_URL, fixture("product-out-of-stock.html")],
      ])
    );

    const result = await crawl(supplier, site);

    assert.equal(result.status, "ok");
    assert.equal(result.missesCounted, true);
    assert.deepEqual(site.requests, [NO_OPTIONS_URL, OUT_OF_STOCK_URL]);
    for (const run of result.watches) {
      assert.equal(run.status, "ok");
      assert.deepEqual(
        [run.counts.listed, run.counts.listingPages, run.counts.productPages, run.counts.created, run.errors.length],
        [1, 0, 1, 1, 0]
      );
    }
    const items = await rows(supplier);
    assert.deepEqual(
      items.map((row) => [row.externalId, row.url, row.name, Number(row.price), row.inStock, row.state, row.watch.documentId]),
      [
        ["3738", OUT_OF_STOCK_URL, "Регулятор жару Yahya Ignis Black", 189, false, "new", watches[1].documentId],
        ["5121", NO_OPTIONS_URL, "Кальян Hornet Ember", 1999, true, "new", watches[0].documentId],
      ]
    );
    for (const row of items) {
      assert.equal(new Date(row.lastSeenAt).getTime(), clock);
      assert.equal(new Date(row.lastPageAt).getTime(), clock);
      assert.equal(row.lastPageError, null);
    }

    site.requests.length = 0;
    const again = await crawl(supplier, site);
    assert.equal(again.status, "ok");
    assert.deepEqual(site.requests, [NO_OPTIONS_URL, OUT_OF_STOCK_URL]);
    assert.ok(again.watches.every((run) => run.counts.unchanged === 1 && run.counts.productPages === 1));
    for (const row of await rows(supplier)) assert.equal(new Date(row.lastPageAt).getTime(), clock);
  });

  test("a page that is gone makes its item missed, then gone, and back when the page returns", async () => {
    const { supplier } = await setup("Kalyanchik retail 2", [NO_OPTIONS_URL, OUT_OF_STOCK_URL]);
    const site = createSite(
      new Map([
        [NO_OPTIONS_URL, fixture("product-no-options.html")],
        [OUT_OF_STOCK_URL, fixture("product-out-of-stock.html")],
      ])
    );
    await crawl(supplier, site);
    const page = site.pages.get(NO_OPTIONS_URL);
    site.pages.delete(NO_OPTIONS_URL);

    const first = await crawl(supplier, site);
    assert.equal(first.status, "ok");
    assert.equal(first.missesCounted, true);
    assert.deepEqual([first.watches[0].status, first.watches[0].counts.listed, first.watches[0].counts.missed], ["ok", 0, 1]);
    let ember = (await rows(supplier)).find((row) => row.externalId === "5121");
    assert.deepEqual([ember.state, ember.missedRuns], ["new", 1]);

    const second = await crawl(supplier, site);
    assert.equal(second.watches[0].counts.gone, 1);
    ember = (await rows(supplier)).find((row) => row.externalId === "5121");
    assert.equal(ember.state, "gone");
    assert.equal((await rows(supplier)).find((row) => row.externalId === "3738").state, "new");

    site.pages.set(NO_OPTIONS_URL, page);
    const back = await crawl(supplier, site);
    assert.equal(back.watches[0].returnedItems.length, 1);
    assert.equal((await rows(supplier)).find((row) => row.externalId === "5121").state, "new");
  });

  test("a challenge, a timeout or a server error fails the watch and changes no item", async () => {
    const { supplier } = await setup("Kalyanchik retail 3", [NO_OPTIONS_URL, OUT_OF_STOCK_URL]);
    const site = createSite(
      new Map([
        [NO_OPTIONS_URL, fixture("product-no-options.html")],
        [OUT_OF_STOCK_URL, fixture("product-out-of-stock.html")],
      ])
    );
    await crawl(supplier, site);
    const before = await snapshot(supplier);

    const failures = [
      { text: fixture("cloudflare-challenge.html"), code: "product-page-error", message: /Cloudflare challenge/ },
      { error: new HttpError("HTTP 403", { url: NO_OPTIONS_URL, status: 403 }), code: "product-page-error", message: /HTTP 403/ },
      { error: new HttpError("request timed out after 60000 ms", { url: NO_OPTIONS_URL, retryable: true }), code: "product-page-error", message: /timed out/ },
      { error: new HttpError("HTTP 503", { url: NO_OPTIONS_URL, status: 503, retryable: true }), code: "product-page-error", message: /HTTP 503/ },
    ];
    for (const failure of failures) {
      if (failure.text) site.pages.set(NO_OPTIONS_URL, failure.text);
      else site.failures.set(NO_OPTIONS_URL, failure.error);
      const result = await crawl(supplier, site);
      assert.equal(result.status, "partial");
      assert.equal(result.missesCounted, true);
      assert.equal(result.watches[0].status, "failed");
      assert.equal(result.watches[0].reason.code, failure.code);
      assert.match(result.watches[0].reason.message, failure.message);
      assert.equal(result.watches[1].status, "ok");
      site.failures.delete(NO_OPTIONS_URL);
      site.pages.set(NO_OPTIONS_URL, fixture("product-no-options.html"));
    }
    const after = await snapshot(supplier);
    const ember = (list) => list.find((row) => row.externalId === "5121");
    assert.deepEqual(ember(after), ember(before), "the item of the failed watch is untouched");
  });

  test("a failed watch does not hold back the misses of another watch", async () => {
    const { supplier } = await setup("Kalyanchik retail 5", [NO_OPTIONS_URL, OUT_OF_STOCK_URL]);
    const site = createSite(
      new Map([
        [NO_OPTIONS_URL, fixture("product-no-options.html")],
        [OUT_OF_STOCK_URL, fixture("product-out-of-stock.html")],
      ])
    );
    await crawl(supplier, site);
    site.pages.set(NO_OPTIONS_URL, fixture("cloudflare-challenge.html"));
    site.pages.delete(OUT_OF_STOCK_URL);

    await crawl(supplier, site);
    const result = await crawl(supplier, site);

    assert.deepEqual(result.watches.map((run) => run.status), ["failed", "ok"]);
    const items = await rows(supplier);
    assert.deepEqual(
      items.map((row) => [row.externalId, row.state, row.missedRuns ?? 0]),
      [
        ["3738", "gone", 2],
        ["5121", "new", 0],
      ]
    );
  });

  test("a watch moved to a URL that does not exist fails and leaves its old item alone", async () => {
    const { supplier, watches } = await setup("Kalyanchik retail 6", [NO_OPTIONS_URL]);
    const site = createSite(new Map([[NO_OPTIONS_URL, fixture("product-no-options.html")]]));
    await crawl(supplier, site);
    await strapi.documents(SUPPLIER_WATCH_UID).update({ documentId: watches[0].documentId, data: { listingUrl: `${SITE}/uk/typo-product/` } });

    const result = await crawl(supplier, site);

    assert.equal(result.watches[0].status, "failed");
    assert.equal(result.watches[0].reason.status, 404);
    const [item] = await rows(supplier);
    assert.deepEqual([item.state, item.missedRuns ?? 0], ["new", 0]);
  });

  test("a new watch whose page does not exist fails instead of listing nothing", async () => {
    const { supplier } = await setup("Kalyanchik retail 4", [`${SITE}/uk/no-such-product/`]);
    const result = await crawl(supplier, createSite(new Map()));
    assert.equal(result.status, "failed");
    assert.equal(result.watches[0].reason.code, "product-page-error");
    assert.equal(result.watches[0].reason.status, 404);
    assert.deepEqual(await rows(supplier), []);
  });
});
