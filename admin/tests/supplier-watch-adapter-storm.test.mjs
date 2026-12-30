import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { getAdapter } = require("../src/supplier-watch/adapters/index.js");
const adapter = require("../src/supplier-watch/adapters/stormhookah.js");
const { HttpError } = require("../src/supplier-watch/http.js");
const { runSupplier } = require("../src/supplier-watch/run.js");
const { crawlSupplier } = require("../src/supplier-watch/crawl.js");
const { linkProductToSupplierItem } = require("../src/supplier-watch/link.js");
const { SUPPLIER_ITEM_UID, SUPPLIER_UID, SUPPLIER_WATCH_SETTINGS_UID, SUPPLIER_WATCH_UID } = require("../src/supplier-watch/content-types.js");

const fixture = (name) => readFileSync(new URL(`./fixtures/supplier-watch/storm/${name}`, import.meta.url), "utf8");
const SITE = "https://www.stormhookah.com.ua";
const LISTING_URL = `${SITE}/kaliany-uk`;
const IN_STOCK_URL = `${SITE}/kalian-storm-hookah-mini-dark-crystal-glass-82c-4583349258`;
const OUT_OF_STOCK_URL = `${SITE}/kalyan-adalya-ath-l-steel-with-firuze-base-rana-stem-4583346987`;
const ON_SALE_URL = `${SITE}/kolba-ukraina-drop-tonovana-9-sht-iashch-4583349312`;
const IN_STOCK_REGULAR_PRICE = '<span class="us-price-actual" >₴2 600</span>';
const isParseError = (pattern) => (error) => {
  assert.equal(error.code, "SUPPLIER_PARSE_ERROR");
  assert.match(error.message, pattern);
  return true;
};
const replaceOnce = (text, from, to) => {
  assert.ok(text.includes(from), `fixture contains ${from}`);
  return text.replace(from, to);
};

describe("stormhookah registration", () => {
  test("the registry returns the adapter by name", () => {
    assert.equal(getAdapter("stormhookah"), adapter);
    assert.equal(adapter.name, "stormhookah");
    assert.equal(adapter.baseUrl, `${SITE}/`);
  });
});

describe("stormhookah card and product page agree", () => {
  test("a card of the saved listing has the same id, name, price and stock as its product page", () => {
    const { items } = adapter.parseListing(fixture("listing-first-page.html"), LISTING_URL);
    const card = items.find((item) => item.externalId === "1339");
    const product = adapter.parseProduct(fixture("product-in-listing.html"), card.url);
    assert.equal(product.externalId, card.externalId);
    assert.equal(product.name, card.name);
    assert.equal(product.price, card.price);
    assert.equal(product.inStock, card.inStock);
    assert.equal(product.url, card.url);
  });
});

describe("stormhookah pagination", () => {
  test("the next page keeps the sort and limit of a watch URL", () => {
    const { nextUrl } = adapter.parseListing(fixture("listing-first-page.html"), `${LISTING_URL}?sort=p.price&order=DESC&limit=100`);
    const next = new URL(nextUrl);
    assert.equal(next.searchParams.get("page"), "2");
    assert.equal(next.searchParams.get("sort"), "p.price");
    assert.equal(next.searchParams.get("order"), "DESC");
    assert.equal(next.searchParams.get("limit"), "100");
  });
});

describe("stormhookah URLs", () => {
  test("normalises links to absolute https URLs on the www host", () => {
    assert.equal(adapter.normalizeUrl("/kaliany-uk"), LISTING_URL);
    assert.equal(adapter.normalizeUrl("http://stormhookah.com.ua/kaliany-uk#top"), LISTING_URL);
    assert.equal(adapter.normalizeUrl(" https://WWW.stormhookah.com.ua:443//kaliany-uk//kaliany-storm-uk "), `${LISTING_URL}/kaliany-storm-uk`);
    assert.equal(adapter.normalizeUrl(`${LISTING_URL}?page=1`), LISTING_URL);
    assert.equal(adapter.normalizeUrl(`${LISTING_URL}?utm_source=x&page=2`), `${LISTING_URL}?page=2`);
    assert.equal(adapter.normalizeUrl(`${LISTING_URL}?sort=p.price&limit=100`), `${LISTING_URL}?limit=100&sort=p.price`);
    assert.equal(adapter.normalizeUrl("?page=3", LISTING_URL), `${LISTING_URL}?page=3`);
  });

  test("rejects other hosts and malformed URLs", () => {
    assert.throws(() => adapter.normalizeUrl("https://opt.kalyanchik.ua/kaljany/"), isParseError(/not a www\.stormhookah\.com\.ua URL/));
    assert.throws(() => adapter.normalizeUrl("https://shop.stormhookah.com.ua/kaliany-uk"), isParseError(/not a www\.stormhookah/));
    assert.throws(() => adapter.normalizeUrl("ftp://www.stormhookah.com.ua/"), isParseError(/not a www\.stormhookah/));
    assert.throws(() => adapter.normalizeUrl("https://[bad"), isParseError(/invalid URL/));
  });

  test("rejects /ru URLs", () => {
    for (const url of [`${SITE}/ru/kaliany-uk`, `${SITE}/ru`, `${SITE}/RU/`]) {
      assert.throws(() => adapter.normalizeUrl(url), isParseError(/Russian version of www\.stormhookah\.com\.ua is not supported/));
    }
    assert.equal(adapter.normalizeUrl(`${SITE}/rukav-dlia-kalianu`), `${SITE}/rukav-dlia-kalianu`);
  });

  test("rejects URLs with credentials without repeating them", () => {
    for (const url of [`https://user:secret@www.stormhookah.com.ua/kaliany-uk`, "https://user:secret@evil.example/", "https://user:secret@[bad/"]) {
      assert.throws(
        () => adapter.normalizeUrl(url),
        (error) => {
          assert.equal(error.code, "SUPPLIER_PARSE_ERROR");
          assert.doesNotMatch(error.message, /secret/);
          return true;
        }
      );
    }
  });
});

describe("stormhookah listing pages", () => {
  test("a first page returns every card with its id, price and stock, and the next page", () => {
    const { items, nextUrl } = adapter.parseListing(fixture("listing-first-page.html"), LISTING_URL);
    assert.equal(items.length, 24);
    assert.equal(nextUrl, `${LISTING_URL}?page=2`);
    assert.deepEqual(items[0], {
      externalId: "1296",
      url: `${SITE}/amotion-pedal-rx-azure-mundshtuk-dlia-kalianu-4583349266`,
      name: "Amotion Pedal RX Azure – мундштук для кальяну",
      price: 1300,
      inStock: true,
    });
    for (const item of items) {
      assert.match(item.externalId, /^\d+$/);
      assert.match(item.url, /^https:\/\/www\.stormhookah\.com\.ua\/[^?#]+$/);
      assert.ok(item.name.length > 0);
      assert.equal(typeof item.price, "number");
      assert.equal(item.inStock, true);
    }
    assert.equal(new Set(items.map((item) => item.externalId)).size, 24);
  });

  test("the last page has no next page and marks cards whose button says out of stock as out of stock", () => {
    const { items, nextUrl } = adapter.parseListing(fixture("listing-last-page.html"), `${LISTING_URL}?page=15`);
    assert.equal(nextUrl, null);
    assert.equal(items.length, 20);
    assert.ok(items.every((item) => item.inStock === false));
    assert.deepEqual(items[0], {
      externalId: "1641",
      url: `${SITE}/kalyan-totem-idol-old-wood-4583349405`,
      name: "Кальян Totem Idol Old Wood",
      price: 6900,
      inStock: false,
    });
  });

  test("a card on sale reads the regular price, not the sale price", () => {
    const listing = replaceOnce(
      fixture("listing-first-page.html"),
      '<span class="us-module-price-actual">₴1 300</span>',
      '<span class="us-module-price-old">₴1 300</span><span class="us-module-price-new">₴1 105</span>'
    );
    const [card] = adapter.parseListing(listing, LISTING_URL).items;
    assert.equal(card.externalId, "1296");
    assert.equal(card.price, 1300);
  });

  test("a card with only a sale price has no price", () => {
    const listing = replaceOnce(
      fixture("listing-first-page.html"),
      '<span class="us-module-price-actual">₴1 300</span>',
      '<span class="us-module-price-new">₴1 105</span>'
    );
    const [card] = adapter.parseListing(listing, LISTING_URL).items;
    assert.equal(card.externalId, "1296");
    assert.equal(card.price, null);
  });

  test("HTML entities in card names are decoded", () => {
    const listing = fixture("listing-first-page.html").replace(
      ">Amotion Pedal RX Azure – мундштук для кальяну</a>",
      ">Amotion Pedal RX Azure &amp; Grape</a>"
    );
    assert.equal(adapter.parseListing(listing, LISTING_URL).items[0].name, "Amotion Pedal RX Azure & Grape");
  });

  test("a page past the end raises an error instead of returning an empty list", () => {
    assert.throws(
      () => adapter.parseListing(fixture("listing-past-end.html"), `${LISTING_URL}?page=16`),
      isParseError(/no product cards/)
    );
  });

  test("a 404 page or a product page is not a listing", () => {
    assert.throws(() => adapter.parseListing(fixture("not-found.html"), `${SITE}/nope`), isParseError(/not a listing page/));
    assert.throws(() => adapter.parseListing(fixture("product-in-stock.html"), IN_STOCK_URL), isParseError(/not a listing page/));
  });

  test("the Russian version of a listing is refused by its page language", () => {
    assert.throws(
      () => adapter.parseListing(fixture("listing-russian.html"), `${SITE}/kaliany`),
      isParseError(/Russian version of www\.stormhookah\.com\.ua is not supported \(page language "ru"\)/)
    );
  });

  test("a card without a link, a name or a cart button, or with an unknown stock label, raises an error", () => {
    const listing = fixture("listing-first-page.html");
    assert.throws(
      () => adapter.parseListing(listing.replace('<div class="us-module-title">', '<div class="title">'), LISTING_URL),
      isParseError(/without a link/)
    );
    assert.throws(
      () => adapter.parseListing(listing.replace(">Amotion Pedal RX Azure – мундштук для кальяну</a>", "> </a>"), LISTING_URL),
      isParseError(/without a name/)
    );
    assert.throws(
      () => adapter.parseListing(listing.replace("us-module-cart-btn", "us-module-other-btn"), LISTING_URL),
      isParseError(/without a cart button/)
    );
    assert.throws(
      () => adapter.parseListing(listing.replace(">До кошика</button>", ">Знято з продажу</button>"), LISTING_URL),
      isParseError(/unknown stock label "Знято з продажу"/)
    );
  });

  test("known non-purchasable labels mean out of stock", () => {
    const listing = fixture("listing-first-page.html");
    for (const label of ["Очікується", "Передзамовлення", "Під замовлення"]) {
      const [first, second] = adapter.parseListing(listing.replace(">До кошика</button>", `>${label}</button>`), LISTING_URL).items;
      assert.equal(first.inStock, false, label);
      assert.equal(second.inStock, true);
    }
  });

  test("a card without data-pid has no id, so the crawl resolves it from the product page", () => {
    const listing = fixture("listing-first-page.html").replace(' data-pid="1296"', "");
    const [first, second] = adapter.parseListing(listing, LISTING_URL).items;
    assert.equal(first.externalId, null);
    assert.equal(second.externalId, "1299");
  });
});

describe("stormhookah product pages", () => {
  test("an in-stock product reads id, name, brand, article, retail price and gallery", () => {
    const { images, ...fields } = adapter.parseProduct(fixture("product-in-stock.html"), IN_STOCK_URL);
    assert.deepEqual(fields, {
      externalId: "1217",
      url: IN_STOCK_URL,
      name: "Кальян Storm Hookah Mini DARK, Crystal Glass 82C",
      brand: "Storm hookah",
      model: "4583349258",
      sku: "4583349258",
      price: 2600,
      inStock: true,
      options: [],
    });
    assert.equal(images.length, 9);
    assert.equal(images[0], `${SITE}/image/cache/catalog/storm%20hookah/Storm%20Mini/DARK/%20Storm%20Hookah%20Mini%20Dark,%20Crystal%20Glass%2082C-1000x1000.png`);
    assert.equal(new Set(images).size, images.length);
  });

  test("dealer evidence reads the current Product.sku apart from the catalogue model", () => {
    const page = fixture("product-in-stock.html");
    const read = (html) => {
      const { model, sku } = adapter.parseProduct(html, IN_STOCK_URL);
      return { model, sku };
    };
    assert.deepEqual(read(replaceOnce(page, '"sku": "4583349258"', '"sku": " 00ST-07b "')), { model: "00ST-07b", sku: "00ST-07b" });
    assert.deepEqual(read(replaceOnce(page, '"sku": "4583349258",', "")), { model: "4583349258", sku: null });
    assert.deepEqual(read(replaceOnce(page, '"sku": "4583349258"', '"sku": ""')), { model: null, sku: null });
    assert.deepEqual(read(replaceOnce(page, '"sku": "4583349258"', '"sku": {"@type": "PropertyValue"}')).sku, null);
  });

  test("an out-of-stock product keeps its price and decodes entities in the name", () => {
    const product = adapter.parseProduct(fixture("product-out-of-stock.html"), OUT_OF_STOCK_URL);
    assert.equal(product.externalId, "1338");
    assert.equal(product.name, "Кальян Adalya ATH L-Steel With Firuze Base & Rana Stem");
    assert.equal(product.brand, "Adalya Hookah");
    assert.equal(product.model, "4583346987");
    assert.equal(product.price, 4500);
    assert.equal(product.inStock, false);
    assert.deepEqual(product.options, []);
    assert.equal(product.images.length, 1);
  });

  test("a product on sale reads the regular price, not the sale price", () => {
    const product = adapter.parseProduct(fixture("product-on-sale.html"), ON_SALE_URL);
    assert.equal(product.externalId, "1223");
    assert.equal(product.url, ON_SALE_URL);
    assert.equal(product.price, 570);
    assert.equal(product.inStock, true);
  });

  test("the regular price wins over a different JSON-LD price, which is used only without the price block", () => {
    const product = fixture("product-in-stock.html");
    const higher = replaceOnce(product, '"price": "2600"', '"price": "3000"');
    assert.equal(adapter.parseProduct(higher, IN_STOCK_URL).price, 2600);
    const withoutBlock = replaceOnce(product, 'id="storm-price"', 'id="other-price"');
    assert.equal(adapter.parseProduct(replaceOnce(withoutBlock, '"price": "2600"', '"price": "2400"'), IN_STOCK_URL).price, 2400);
  });

  test("without the regular price span the struck-through old price is read, never the JSON-LD sale price", () => {
    const sale = fixture("product-on-sale.html");
    const withoutActual = replaceOnce(sale, '<span class="us-price-actual" style="display:none">₴570</span>', "");
    assert.equal(adapter.parseProduct(withoutActual, ON_SALE_URL).price, 570);
    const withoutEither = replaceOnce(withoutActual, '<del class="us-price-old" >₴570</del>', "");
    assert.throws(() => adapter.parseProduct(withoutEither, ON_SALE_URL), isParseError(/price block without a regular price/));
  });

  test("a nested div inside the price block does not hide the regular price", () => {
    const sale = fixture("product-on-sale.html");
    const nested = replaceOnce(
      sale,
      '<div id="storm-price"><span class="us-price-actual" style="display:none">₴570</span>',
      '<div id="storm-price"><div class="wrap"><span class="us-price-new">₴484</span></div><span class="us-price-actual" style="display:none">₴570</span>'
    );
    assert.equal(adapter.parseProduct(nested, ON_SALE_URL).price, 570);
  });

  test("only an exact storm-price id marks the price block", () => {
    const product = fixture("product-in-stock.html");
    const dataId = replaceOnce(product, 'id="storm-price"', 'data-id="storm-price"');
    assert.equal(adapter.parseProduct(replaceOnce(dataId, '"price": "2600"', '"price": "2400"'), IN_STOCK_URL).price, 2400);
  });

  test("the product name matches its listing card so a known card does not need its page again", () => {
    const product = adapter.parseProduct(fixture("product-in-stock.html"), IN_STOCK_URL);
    assert.notEqual(product.name, "Storm Hookah mini DARK Crystal Glass 82C – міні-кальян з чорною кристалічною колбою");
    const page = replaceOnce(fixture("product-in-stock.html"), `"@id": "${IN_STOCK_URL}"`, `"@id": "${LISTING_URL}"`);
    assert.equal(
      adapter.parseProduct(page, IN_STOCK_URL).name,
      "Storm Hookah mini DARK Crystal Glass 82C – міні-кальян з чорною кристалічною колбою",
      "without a breadcrumb for the product itself the Product name is used"
    );
  });

  test("availability values map to stock explicitly", () => {
    const page = fixture("product-in-stock.html");
    const cases = {
      "https://schema.org/InStock": true,
      "http://schema.org/LimitedAvailability": true,
      "https://schema.org/OutOfStock": false,
      "https://schema.org/SoldOut": false,
      "https://schema.org/Discontinued": false,
      "https://schema.org/PreOrder": false,
      "https://schema.org/PreSale": false,
      "https://schema.org/BackOrder": false,
      "https://schema.org/MadeToOrder": false,
      InStock: true,
    };
    for (const [value, inStock] of Object.entries(cases)) {
      const changed = replaceOnce(page, '"availability": "https://schema.org/InStock"', `"availability": "${value}"`);
      assert.equal(adapter.parseProduct(changed, IN_STOCK_URL).inStock, inStock, value);
    }
    assert.throws(
      () => adapter.parseProduct(replaceOnce(page, "https://schema.org/InStock", "Очікується"), IN_STOCK_URL),
      isParseError(/unknown availability "Очікується"/)
    );
    assert.throws(
      () => adapter.parseProduct(replaceOnce(page, '"availability": "https://schema.org/InStock",', ""), IN_STOCK_URL),
      isParseError(/stock status/)
    );
  });

  test("the canonical link replaces the requested URL", () => {
    const product = adapter.parseProduct(fixture("product-in-stock.html"), `${IN_STOCK_URL}?utm_source=feed`);
    assert.equal(product.url, IN_STOCK_URL);
  });

  test("a 404 page or a listing is not a product", () => {
    assert.throws(() => adapter.parseProduct(fixture("not-found.html"), `${SITE}/nope`), isParseError(/not a product page/));
    assert.throws(() => adapter.parseProduct(fixture("listing-first-page.html"), LISTING_URL), isParseError(/not a product page/));
  });

  test("a Russian product page is refused by its page language", () => {
    const russian = replaceOnce(fixture("product-in-stock.html"), '<html dir="ltr" lang="uk">', '<html dir="ltr" lang="ru">');
    assert.throws(() => adapter.parseProduct(russian, IN_STOCK_URL), isParseError(/Russian version/));
  });

  test("a product with OpenCart options raises an error instead of hiding the colours", () => {
    const page = replaceOnce(
      fixture("product-in-stock.html"),
      '<div id="product"',
      '<div id="us-product-options-box"><select name="option[12]"><option value="5">Червоний</option></select></div><div id="product"'
    );
    assert.throws(() => adapter.parseProduct(page, IN_STOCK_URL), isParseError(/options are not supported/));
  });
});

describe("stormhookah broken pages", () => {
  const product = fixture("product-in-stock.html");
  const withoutPriceBlock = replaceOnce(product, 'id="storm-price"', 'id="other-price"');

  test("empty or non-HTML input raises an explicit error", () => {
    for (const html of ["", "   ", "<html><body>Service unavailable</body></html>", undefined, null]) {
      assert.throws(() => adapter.parseListing(html, LISTING_URL), isParseError(/listing/));
      assert.throws(() => adapter.parseProduct(html, IN_STOCK_URL), isParseError(/product/));
    }
  });

  test("a listing cut off before the cards raises an error", () => {
    const listing = fixture("listing-first-page.html");
    const cut = listing.slice(0, listing.indexOf('<div class="row us-category-products">') + 40);
    assert.throws(() => adapter.parseListing(cut, LISTING_URL), isParseError(/no product cards/));
  });

  test("broken JSON-LD, a missing id, price or offer, or another currency raises an error", () => {
    assert.throws(
      () => adapter.parseProduct(replaceOnce(product, '"productID": "1217",', '"productID": "1217",,'), IN_STOCK_URL),
      isParseError(/invalid JSON-LD/)
    );
    assert.throws(
      () => adapter.parseProduct(replaceOnce(product, '"productID": "1217"', '"productID": ""'), IN_STOCK_URL),
      isParseError(/without a product id/)
    );
    assert.throws(
      () => adapter.parseProduct(replaceOnce(withoutPriceBlock, '"price": "2600"', '"price": ""'), IN_STOCK_URL),
      isParseError(/without a price/)
    );
    assert.throws(
      () => adapter.parseProduct(replaceOnce(product, '"priceCurrency": "UAH"', '"priceCurrency": "USD"'), IN_STOCK_URL),
      isParseError(/unexpected currency "USD"/)
    );
    assert.throws(
      () => adapter.parseProduct(replaceOnce(product, '"offers"', '"offersMissing"'), IN_STOCK_URL),
      isParseError(/without an offer/)
    );
  });

  test("a zero or negative price is a missing price on the product page and on the listing card", () => {
    for (const price of ["0", "-100"]) {
      const page = replaceOnce(withoutPriceBlock, '"price": "2600"', `"price": "${price}"`);
      const parsed = adapter.parseProduct(page, IN_STOCK_URL);
      assert.equal(parsed.price, null, price);
      assert.equal(parsed.externalId, "1217");
    }
    const zeroRegular = replaceOnce(product, IN_STOCK_REGULAR_PRICE, '<span class="us-price-actual" >₴0</span>');
    assert.equal(adapter.parseProduct(zeroRegular, IN_STOCK_URL).price, null);
    const listing = replaceOnce(fixture("listing-first-page.html"), ">₴1 300</span>", ">₴0</span>");
    const [card, next] = adapter.parseListing(listing, LISTING_URL).items;
    assert.equal(card.price, null);
    assert.equal(next.price, 1300);
  });

  test("markup inside HTML comments is ignored", () => {
    const commented = product.replace(/<script type="application\/ld\+json">/g, '<!-- <script type="application/ld+json"> -->');
    assert.throws(() => adapter.parseProduct(commented, IN_STOCK_URL), isParseError(/invalid JSON-LD|not a product page/));
    const hidden = `<!-- <script type="application/ld+json">{"@type": "Product", "productID": "1"}</script> -->${product}`;
    assert.equal(adapter.parseProduct(hidden, IN_STOCK_URL).externalId, "1217");
  });
});

describe("stormhookah dealer prices", () => {
  const DEALER_URL = `${LISTING_URL}?limit=1000`;
  const LOGIN_URL = `${SITE}/index.php?route=account/login`;
  const ACCOUNT_URL = `${SITE}/index.php?route=account/account`;
  const ENV = { STORM_DEALER_EMAIL: "dealer@example.com", STORM_DEALER_PASSWORD: "secret-pass" };

  const dealerSite = ({ account = { url: ACCOUNT_URL, text: fixture("dealer-account.html") }, pages = {} } = {}) => {
    const requests = [];
    const site = new Map([
      [DEALER_URL, fixture("dealer-listing-first-page.html")],
      [`${DEALER_URL}&page=2`, fixture("dealer-listing-last-page.html")],
      ...Object.entries(pages),
    ]);
    const fetchText = async (url, options = {}) => {
      requests.push({ url, form: options.form ?? null });
      if (url === LOGIN_URL) {
        if (account instanceof Error) throw account;
        return { status: 200, ...account };
      }
      if (!site.has(url)) throw new HttpError("HTTP 404", { url, status: 404 });
      return { url, status: 200, text: site.get(url) };
    };
    return { fetchText, requests };
  };

  test("a logged-in card gives the dealer price, the promo price while a promo runs", () => {
    const { costs, nextUrl } = adapter.parseDealerListing(fixture("dealer-listing-first-page.html"), DEALER_URL);
    assert.deepEqual(costs, [
      { externalId: "1296", costPrice: 910 },
      { externalId: "1299", costPrice: 378 },
    ]);
    assert.equal(nextUrl, `${DEALER_URL}&page=2`);
  });

  test("a listing without the logout link is not trusted as a dealer listing", () => {
    assert.throws(() => adapter.parseDealerListing(fixture("listing-first-page.html"), LISTING_URL), isParseError(/not logged in/));
  });

  test("logs in with the env credentials and reads every page of each listing with the large limit", async () => {
    const { fetchText, requests } = dealerSite();
    const { costs, warning } = await adapter.loadCosts({ fetchText, listingUrls: [LISTING_URL, `${LISTING_URL}?limit=100`], env: ENV });
    assert.equal(warning, null);
    assert.deepEqual([...costs], [["1296", 910], ["1299", 378], ["1641", 4830]]);
    assert.deepEqual(requests, [
      { url: LOGIN_URL, form: { email: "dealer@example.com", password: "secret-pass" } },
      { url: DEALER_URL, form: null },
      { url: `${DEALER_URL}&page=2`, form: null },
    ]);
  });

  test("missing credentials skip the dealer prices without a request", async () => {
    for (const env of [{}, { STORM_DEALER_EMAIL: "dealer@example.com" }, { STORM_DEALER_PASSWORD: "secret-pass" }]) {
      const { fetchText, requests } = dealerSite();
      const { costs, warning } = await adapter.loadCosts({ fetchText, listingUrls: [LISTING_URL], env });
      assert.equal(costs, null);
      assert.equal(warning.code, "dealer-credentials-missing");
      assert.equal(requests.length, 0);
    }
  });

  test("a refused or failed login gives no costs and a warning without the credentials", async () => {
    const outcomes = [
      { url: LOGIN_URL, text: "<p>Неправильна адреса або пароль</p>" },
      { url: ACCOUNT_URL, text: "<p>no logout link</p>" },
      new HttpError("HTTP 503", { url: LOGIN_URL, status: 503 }),
    ];
    for (const account of outcomes) {
      const { fetchText, requests } = dealerSite({ account });
      const { costs, warning } = await adapter.loadCosts({ fetchText, listingUrls: [LISTING_URL], env: ENV });
      assert.equal(costs, null);
      assert.equal(warning.code, "dealer-login-failed");
      assert.equal(warning.detail, account instanceof HttpError ? "HTTP 503" : null);
      assert.doesNotMatch(JSON.stringify(warning), /dealer@example\.com|secret-pass/);
      assert.equal(requests.length, 1);
    }
  });

  test("a listing that fails or loses the session keeps the costs read elsewhere and warns", async () => {
    const other = `${SITE}/chashi-uk`;
    const { fetchText } = dealerSite({ pages: { [`${other}?limit=1000`]: fixture("listing-first-page.html") } });
    const { costs, warning } = await adapter.loadCosts({ fetchText, listingUrls: [LISTING_URL, other, `${SITE}/missing`], env: ENV });
    assert.deepEqual([...costs.keys()], ["1296", "1299", "1641"]);
    assert.equal(warning.code, "dealer-listing-failed");
    assert.match(warning.message, /chashi-uk\?limit=1000: the dealer listing is not logged in/);
    assert.match(warning.message, /missing\?limit=1000: HTTP 404/);
    assert.equal(warning.detail, `${other}?limit=1000, ${SITE}/missing?limit=1000`);
  });
});

describe("stormhookah crawl on Strapi", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let orderFixtures;
  let clock = Date.parse("2026-12-01T03:00:00.000Z");
  const now = () => new Date(clock);
  const sharedFixtures = () => (orderFixtures ??= createOrderFixtures(strapi));

  before(async () => {
    app = await startStrapi({ name: "supplier_watch_storm" });
    strapi = app.strapi;
  });

  after(() => app?.stop());

  const productPage = (card) => {
    let page = fixture("product-in-stock.html").replaceAll(IN_STOCK_URL, card.url);
    page = replaceOnce(page, '"productID": "1217"', `"productID": "${card.externalId}"`);
    page = replaceOnce(page, '"name": "Кальян Storm Hookah Mini DARK, Crystal Glass 82C"', `"name": ${JSON.stringify(card.name)}`);
    page = replaceOnce(page, '"price": "2600"', `"price": "${card.price}"`);
    page = replaceOnce(page, IN_STOCK_REGULAR_PRICE, `<span class="us-price-actual" >₴${card.price}</span>`);
    if (!card.inStock) page = replaceOnce(page, "https://schema.org/InStock", "https://schema.org/OutOfStock");
    return page;
  };

  test("walks two listing pages, reads every product once and later trusts the listing cards", async () => {
    const supplier = await strapi.documents(SUPPLIER_UID).create({
      data: { name: "Storm Hookah", baseUrl: `${SITE}/`, adapter: "stormhookah", enabled: true },
    });
    await strapi.documents(SUPPLIER_WATCH_UID).create({
      data: { supplier: supplier.documentId, title: "Кальяни", listingUrl: LISTING_URL },
    });
    const first = fixture("listing-first-page.html");
    const second = fixture("listing-last-page.html");
    const cards = [
      ...adapter.parseListing(first, LISTING_URL).items,
      ...adapter.parseListing(second, `${LISTING_URL}?page=2`).items,
    ];
    const pages = new Map([
      [LISTING_URL, first],
      [`${LISTING_URL}?page=2`, second],
      ...cards.map((card) => [card.url, productPage(card)]),
    ]);
    const requests = [];
    const fetchText = async (url) => {
      requests.push(url);
      if (!pages.has(url)) throw new HttpError("HTTP 404", { url, status: 404 });
      return { url, status: 200, text: pages.get(url) };
    };

    clock += 24 * 60 * 60 * 1000;
    const result = await crawlSupplier({ strapi, supplier: supplier.documentId, fetchText, now });
    const run = result.watches[0];
    assert.equal(run.status, "ok");
    assert.equal(run.counts.listed, 44);
    assert.equal(run.counts.listingPages, 2);
    assert.equal(run.counts.productPages, 44);
    assert.equal(run.counts.productPageErrors, 0);
    assert.equal(run.newItems.length + run.ignoredItems.length, 44);

    const rows = await strapi.db.query(SUPPLIER_ITEM_UID).findMany({ where: { supplier: { documentId: supplier.documentId } } });
    assert.equal(rows.length, 44);
    const azure = rows.find((row) => row.externalId === "1296");
    assert.equal(azure.url, `${SITE}/amotion-pedal-rx-azure-mundshtuk-dlia-kalianu-4583349266`);
    assert.equal(azure.name, "Amotion Pedal RX Azure – мундштук для кальяну");
    assert.equal(azure.brand, "Storm hookah");
    assert.equal(Number(azure.price), 1300);
    assert.equal(azure.inStock, true);
    assert.equal(rows.find((row) => row.externalId === "1641").inStock, false);

    requests.length = 0;
    clock += 24 * 60 * 60 * 1000;
    const again = (await crawlSupplier({ strapi, supplier: supplier.documentId, fetchText, now })).watches[0];
    assert.equal(again.status, "ok");
    assert.equal(again.counts.productPages, 0);
    assert.deepEqual(requests, [LISTING_URL, `${LISTING_URL}?page=2`]);
  });

  test("stores the dealer price as the item cost, keeps it when the login fails and updates it quietly", async () => {
    const supplier = await strapi.documents(SUPPLIER_UID).create({
      data: { name: "Storm Hookah dealer", baseUrl: `${SITE}/`, adapter: "stormhookah", enabled: true },
    });
    await strapi.documents(SUPPLIER_WATCH_UID).create({
      data: { supplier: supplier.documentId, title: "Кальяни", listingUrl: LISTING_URL },
    });
    const first = fixture("listing-first-page.html");
    const second = fixture("listing-last-page.html");
    const cards = [
      ...adapter.parseListing(first, LISTING_URL).items,
      ...adapter.parseListing(second, `${LISTING_URL}?page=2`).items,
    ];
    const pages = new Map([
      [LISTING_URL, first],
      [`${LISTING_URL}?page=2`, second],
      ...cards.map((card) => [card.url, productPage(card)]),
    ]);
    const fetchText = async (url) => {
      if (!pages.has(url)) throw new HttpError("HTTP 404", { url, status: 404 });
      return { url, status: 200, text: pages.get(url) };
    };
    const dealerPages = new Map([
      [`${LISTING_URL}?limit=1000`, fixture("dealer-listing-first-page.html")],
      [`${LISTING_URL}?limit=1000&page=2`, fixture("dealer-listing-last-page.html")],
    ]);
    let loginAccepted = true;
    const sessionRequests = [];
    const sessionFetchText = async (url, options = {}) => {
      sessionRequests.push(url);
      if (options.form) {
        const url = `${SITE}/index.php?route=account/${loginAccepted ? "account" : "login"}`;
        return { url, status: 200, text: loginAccepted ? fixture("dealer-account.html") : "<p>login</p>" };
      }
      if (!dealerPages.has(url)) throw new HttpError("HTTP 404", { url, status: 404 });
      return { url, status: 200, text: dealerPages.get(url) };
    };
    const env = { STORM_DEALER_EMAIL: "dealer@example.com", STORM_DEALER_PASSWORD: "secret-pass" };
    const itemRows = () => strapi.db.query(SUPPLIER_ITEM_UID).findMany({ where: { supplier: { documentId: supplier.documentId } } });
    const costs = async () => Object.fromEntries((await itemRows()).filter((row) => row.costPrice !== null).map((row) => [row.externalId, Number(row.costPrice)]));
    const costTimes = async () =>
      Object.fromEntries((await itemRows()).filter((row) => row.costPrice !== null).map((row) => [row.externalId, new Date(row.costChangedAt).toISOString()]));
    const crawl = () => crawlSupplier({ strapi, supplier: supplier.documentId, fetchText, sessionFetchText, env, now });

    clock += 24 * 60 * 60 * 1000;
    const created = await crawl();
    assert.equal(created.watches[0].status, "ok");
    assert.deepEqual(created.warnings, []);
    assert.deepEqual(await costs(), { 1296: 910, 1299: 378, 1641: 4830 });
    assert.deepEqual(await costTimes(), { 1296: created.startedAt, 1299: created.startedAt, 1641: created.startedAt });

    loginAccepted = false;
    clock += 24 * 60 * 60 * 1000;
    const refused = await crawl();
    assert.deepEqual(refused.warnings.map((warning) => warning.code), ["dealer-login-failed"]);
    assert.doesNotMatch(JSON.stringify(refused), /dealer@example\.com|secret-pass/);
    assert.deepEqual(await costs(), { 1296: 910, 1299: 378, 1641: 4830 });

    loginAccepted = true;
    dealerPages.set(
      `${LISTING_URL}?limit=1000`,
      replaceOnce(fixture("dealer-listing-first-page.html"), '<span class="us-module-price-new">₴378</span>', "")
        .replace('<span class="us-module-price-old">₴420</span>', '<span class="us-module-price-actual">₴420</span>')
    );
    sessionRequests.length = 0;
    clock += 24 * 60 * 60 * 1000;
    const promoOver = await crawl();
    const run = promoOver.watches[0];
    assert.equal(run.status, "ok");
    assert.deepEqual(promoOver.warnings, []);
    assert.deepEqual(await costs(), { 1296: 910, 1299: 420, 1641: 4830 });
    assert.deepEqual(run.changedItems, [], "a cost change alone is not reported as an item change");
    assert.deepEqual(sessionRequests, [`${SITE}/index.php?route=account/login`, `${LISTING_URL}?limit=1000`, `${LISTING_URL}?limit=1000&page=2`]);
    assert.deepEqual(await costTimes(), { 1296: created.startedAt, 1299: promoOver.startedAt, 1641: created.startedAt }, "only a changed cost is stamped");

    const fixtures = sharedFixtures();
    const product = await fixtures.createProduct({ name: "Storm linked", price: 1300, stock: 5 });
    const linked = (await itemRows()).find((row) => row.externalId === "1296");
    await linkProductToSupplierItem(strapi, { product: product.documentId, supplierItem: linked.documentId });
    dealerPages.set(`${LISTING_URL}?limit=1000`, dealerPages.get(`${LISTING_URL}?limit=1000`).replace(/<div class="product-layout[^"]*" data-pid="1296">[\s\S]*?(?=<div class="product-layout[^"]*" data-pid="1299">)/, ""));
    clock += 24 * 60 * 60 * 1000;
    const missing = await crawl();
    assert.deepEqual(missing.warnings.map((warning) => [warning.code, warning.count]), [["dealer-cost-missing", 1]]);
    assert.deepEqual(await costs(), { 1296: 910, 1299: 420, 1641: 4830 }, "the last cost is kept");

    const dealerUrl = `${LISTING_URL}?limit=1000`;
    dealerPages.set(dealerUrl, fixture("dealer-listing-first-page.html"));
    await strapi.documents(SUPPLIER_UID).update({
      documentId: supplier.documentId, data: { mode: "apply", minChangeFloor: 0, maxChangeShare: 0 },
    });
    const monitor = (mode = null) => {
      clock += 24 * 60 * 60 * 1000;
      return runSupplier({
        strapi, supplier: supplier.documentId, mode, now,
        deps: { fetchText, sessionFetchText, env, refresh: async () => ({ ok: true }) },
      });
    };
    const settled = await monitor();
    assert.equal(settled.status, "ok");
    dealerPages.set(dealerUrl, replaceOnce(fixture("dealer-listing-first-page.html"), "₴910</span>", "₴1200</span>"));
    const reportedCost = await monitor("report");
    assert.equal(reportedCost.status, "ok");
    assert.equal((await costTimes())[1296], reportedCost.startedAt);
    await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).create({ data: { minMarginPercent: 20 } });

    const blocked = await monitor();
    assert.equal(blocked.status, "blocked");
    assert.equal(blocked.apply.blocked.code, "max-change-share");
    assert.equal(blocked.apply.valveExemptProducts, 0);
    assert.deepEqual(blocked.apply.changes.map(({ field, to }) => [field, to]), [["price", 1500], ["purchasePrice", 1200]]);
    const storedPrices = await fixtures.products().where("document_id", product.documentId).select("price", "purchase_price");
    assert.ok(storedPrices.length > 0);
    assert.ok(storedPrices.every(({ price, purchase_price }) => Number(price) === 1300 && Number(purchase_price) === 910));

  });

  // One Storm listing whose item 1641 is read from its product page; `edit.next` runs once, while the
  // crawl reads the dealer listing.
  const setupSkuSupplier = async (name) => {
    const supplier = await strapi.documents(SUPPLIER_UID).create({
      data: { name, baseUrl: `${SITE}/`, adapter: "stormhookah", enabled: true },
    });
    const listingUrl = `${LISTING_URL}?page=2`;
    await strapi.documents(SUPPLIER_WATCH_UID).create({ data: { supplier: supplier.documentId, title: "Кальяни", listingUrl } });
    const listing = fixture("listing-last-page.html");
    const cards = adapter.parseListing(listing, listingUrl).items;
    const card = cards.find(({ externalId }) => externalId === "1641");
    const skuPage = (sku) => replaceOnce(productPage(card), '"sku": "4583349258",', sku);
    const pages = new Map([[listingUrl, listing], ...cards.map((other) => [other.url, productPage(other)])]);
    const fetchText = async (url) => {
      if (!pages.has(url)) throw new HttpError("HTTP 404", { url, status: 404 });
      return { url, status: 200, text: pages.get(url) };
    };
    const dealerUrl = `${LISTING_URL}?limit=1000&page=2`;
    const edit = { next: null };
    const sessionFetchText = async (url, options = {}) => {
      if (options.form) return { url: `${SITE}/index.php?route=account/account`, status: 200, text: fixture("dealer-account.html") };
      if (url !== dealerUrl) throw new HttpError("HTTP 404", { url, status: 404 });
      const pending = edit.next;
      edit.next = null;
      await pending?.();
      return { url, status: 200, text: fixture("dealer-listing-last-page.html") };
    };
    const env = { STORM_DEALER_EMAIL: "dealer@example.com", STORM_DEALER_PASSWORD: "secret-pass" };
    const monitor = () => {
      clock += 24 * 60 * 60 * 1000;
      return runSupplier({
        strapi, supplier: supplier.documentId, mode: "report", now,
        deps: { fetchText, sessionFetchText, env, refresh: async () => ({ ok: true }) },
      });
    };
    const stored = () => strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { supplier: { documentId: supplier.documentId }, externalId: "1641" } });
    const run = async (page) => {
      pages.set(card.url, page);
      const result = await monitor();
      assert.equal(result.status, "ok", JSON.stringify(result.reason));
      assert.equal(edit.next, null, "the edit ran during the crawl");
      return { result, item: await stored() };
    };
    return { supplier, card, pages, skuPage, edit, monitor, stored, run };
  };

  // The item after its first run, linked to a product so that every later run reads its page.
  const linkedSkuItem = async (name) => {
    const site = await setupSkuSupplier(name);
    const { item } = await site.run(site.skuPage('"sku": "ST-07",'));
    const product = await sharedFixtures().createProduct({ name: `${name} linked`, price: 6900, stock: 5 });
    await linkProductToSupplierItem(strapi, { product: product.documentId, supplierItem: item.documentId });
    const reread = () => strapi.db.query(SUPPLIER_ITEM_UID).findOne({
      where: { documentId: item.documentId },
      populate: { supplier: { select: ["documentId"] } },
    });
    const update = (data) => strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: item.documentId, data });
    return { ...site, first: item, reread, update };
  };

  const fullRunIdOf = async ({ documentId }) =>
    (await strapi.db.query(SUPPLIER_UID).findOne({ select: ["dealerFullRunId"], where: { documentId } })).dealerFullRunId;

  // Commits a person's edit at the moment the crawl waits for the row that edit still holds.
  const commitWhileCrawlWaits = async (edit, startCrawl) => {
    const edited = Promise.withResolvers();
    const held = strapi.db.transaction(async () => {
      await edit();
      edited.resolve();
      for (let attempt = 0; attempt < 500; attempt += 1) {
        const waiting = await strapi.db.connection.raw(
          "select 1 from pg_stat_activity where datname = current_database() and wait_event_type = 'Lock'"
        );
        if (waiting.rows.length > 0) return;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error("the crawl never waited for the edited row");
    });
    held.catch(edited.reject);
    await edited.promise;
    const [result] = await Promise.all([startCrawl(), held]);
    return result;
  };

  test("dealer evidence drops missing Storm SKU", async () => {
    const { supplier, card, pages, skuPage, monitor, stored, run } = await setupSkuSupplier("Storm Hookah SKU");

    const { result: firstRun, item: firstStorm } = await run(skuPage('"sku": "ST-07",'));
    const product = await sharedFixtures().createProduct({ name: "Storm SKU linked", price: 6900, stock: 5 });
    await linkProductToSupplierItem(strapi, { product: product.documentId, supplierItem: firstStorm.documentId });
    assert.equal(firstStorm.model, "ST-07");
    assert.equal(firstStorm.dealerEvidence.stormSku, "ST-07");
    assert.deepEqual(firstStorm.dealerEvidence, {
      supplierDocumentId: supplier.documentId,
      adapter: "stormhookah",
      externalId: "1641",
      runAt: firstRun.startedAt,
      visitAt: firstRun.crawl.startedAt,
      priceCheckedAt: firstRun.startedAt,
      checkedCostKop: 483000,
      priceScope: "variant",
      tableCheckedAt: null,
      colors: [],
      stormSku: "ST-07",
      choice: null,
      runStatus: "ok",
      fullRunId: await fullRunIdOf(supplier),
    });
    assert.match(firstStorm.dealerEvidence.fullRunId, /^[0-9a-f-]{36}$/);

    const { item: nextStorm } = await run(skuPage(""));
    assert.equal(nextStorm.dealerEvidence.stormSku, null);
    assert.equal(nextStorm.model, "4583349258", "the catalogue model still falls back to Product.model");
    assert.equal(nextStorm.dealerEvidence.checkedCostKop, 483000);

    const { result: bareRun, item: bare } = await run(replaceOnce(skuPage(""), '"model": "4583349258",', ""));
    assert.equal(bare.model, "4583349258", "a missing model keeps the stored one");
    assert.deepEqual(bareRun.crawl.watches[0].changedItems, []);
    assert.equal(bare.dealerEvidence.runAt, bareRun.startedAt, "an unchanged item still gets the evidence of its run");
    assert.equal(bare.dealerEvidence.stormSku, null);
    assert.equal(JSON.stringify(bare.dealerEvidence).includes("4583349258"), false);

    const { item: back } = await run(skuPage('"sku": "ST-08",'));
    assert.deepEqual([back.model, back.dealerEvidence.stormSku], ["ST-08", "ST-08"]);

    pages.delete(card.url);
    const failed = await monitor();
    assert.equal(failed.crawl.watches[0].counts.productPageErrors, 1);
    const unread = await stored();
    assert.equal(unread.model, "ST-08");
    assert.equal(unread.dealerEvidence.stormSku, null, "an unread page gives no SKU");
    assert.equal(unread.dealerEvidence.runAt, failed.startedAt);
  });

  test("dealer evidence drops a Storm price check that a concurrent cost edit made stale", async () => {
    const { supplier, first, edit, skuPage, run, update } = await linkedSkuItem("Storm cost edit");
    assert.deepEqual([Number(first.costPrice), first.dealerEvidence.checkedCostKop], [4830, 483000]);

    edit.next = () => update({ costPrice: 4000 });
    const { result, item } = await run(skuPage('"sku": "ST-07",'));
    const [watch] = result.crawl.watches;
    assert.equal(Number(item.costPrice), 4000, "the cost a person set during the crawl is kept");
    assert.deepEqual(item.dealerEvidence, {
      ...first.dealerEvidence,
      runAt: result.startedAt,
      visitAt: result.crawl.startedAt,
      priceCheckedAt: null,
      checkedCostKop: null,
      priceScope: "unknown",
      fullRunId: await fullRunIdOf(supplier),
    }, "the dealer price of 4830 is not a check of the stored 4000, the SKU read stands");
    assert.notEqual(item.dealerEvidence.fullRunId, first.dealerEvidence.fullRunId, "each full run names its own checks");
    assert.deepEqual([watch.counts.updated, watch.changedItems, watch.counts.writeErrors], [0, [], 0]);
  });

  test("dealer evidence stays off a Storm item whose identity changed during the crawl", async (t) => {
    // What is left on such an item: the visit under the identity the run read, with nothing checked.
    const visit = ({ supplier }, { startedAt: runAt, crawl }, runStatus) => ({
      supplierDocumentId: supplier.documentId,
      adapter: "stormhookah",
      externalId: "1641",
      runAt,
      visitAt: crawl.startedAt,
      priceCheckedAt: null,
      checkedCostKop: null,
      priceScope: "unknown",
      tableCheckedAt: null,
      colors: [],
      stormSku: null,
      choice: null,
      runStatus,
    });

    await t.test("an unchanged item moved to another supplier", async () => {
      const site = await linkedSkuItem("Storm moved");
      const { first, edit, skuPage, run, reread, update } = site;
      const other = await strapi.documents(SUPPLIER_UID).create({
        data: { name: "Storm moved target", baseUrl: `${SITE}/`, adapter: "stormhookah", enabled: true },
      });
      edit.next = () => update({ supplier: other.documentId });
      const { result } = await run(skuPage('"sku": "ST-07",'));
      const moved = await reread();
      assert.equal(moved.supplier.documentId, other.documentId);
      assert.equal(first.dealerEvidence.checkedCostKop, 483000);
      const { runOwner, ...unconfirmed } = moved.dealerEvidence;
      assert.deepEqual(unconfirmed, visit(site, result, null), "a run cannot confirm an item that is no longer its supplier's");
      assert.match(runOwner, /^[0-9a-f-]{36}$/, "the unconfirmed visit still names the run that made it");
      assert.equal(result.crawl.watches[0].counts.writeErrors, 0);
    });

    await t.test("an unchanged item whose ID changes while the crawl writes it", async () => {
      const site = await linkedSkuItem("Storm renumbered");
      const { pages, card, skuPage, monitor, reread, update } = site;
      pages.set(card.url, skuPage('"sku": "ST-07",'));
      const result = await commitWhileCrawlWaits(() => update({ externalId: "1641-renumbered" }), monitor);
      const renumbered = await reread();
      assert.equal(result.status, "ok", JSON.stringify(result.reason));
      assert.equal(renumbered.externalId, "1641-renumbered");
      assert.deepEqual(
        renumbered.dealerEvidence,
        { ...visit(site, result, "ok"), fullRunId: await fullRunIdOf(site.supplier) },
        "the visit names the ID that was read, not the new one"
      );
      assert.deepEqual([result.crawl.watches[0].counts.updated, result.crawl.watches[0].counts.writeErrors], [0, 0]);
    });

    await t.test("a changed item keeps its page data without the check of the old ID", async () => {
      const site = await linkedSkuItem("Storm renumbered and changed");
      const { edit, skuPage, run, reread, update } = site;
      edit.next = () => update({ externalId: "1641-changed" });
      const { result } = await run(skuPage('"sku": "ST-09",'));
      const changed = await reread();
      assert.deepEqual([changed.externalId, changed.model], ["1641-changed", "ST-09"]);
      assert.deepEqual(
        changed.dealerEvidence,
        { ...visit(site, result, "ok"), fullRunId: await fullRunIdOf(site.supplier) },
        "the code read from the page is not kept as a check"
      );
      assert.deepEqual(result.crawl.watches[0].changedItems.map(({ changes }) => changes), [{ model: { from: "ST-07", to: "ST-09" } }]);
    });
  });

  test("without dealer credentials the crawl warns once and makes no dealer request", async () => {
    const supplier = await strapi.documents(SUPPLIER_UID).create({
      data: { name: "Storm Hookah guest", baseUrl: `${SITE}/`, adapter: "stormhookah", enabled: true },
    });
    await strapi.documents(SUPPLIER_WATCH_UID).create({
      data: { supplier: supplier.documentId, title: "Кальяни", listingUrl: `${LISTING_URL}?page=2` },
    });
    const second = fixture("listing-last-page.html");
    const cards = adapter.parseListing(second, `${LISTING_URL}?page=2`).items;
    const pages = new Map([[`${LISTING_URL}?page=2`, second], ...cards.map((card) => [card.url, productPage(card)])]);
    const fetchText = async (url) => {
      if (!pages.has(url)) throw new HttpError("HTTP 404", { url, status: 404 });
      return { url, status: 200, text: pages.get(url) };
    };
    const sessionFetchText = async () => assert.fail("no dealer request without credentials");
    clock += 24 * 60 * 60 * 1000;
    const result = await crawlSupplier({ strapi, supplier: supplier.documentId, fetchText, sessionFetchText, env: {}, now });
    assert.equal(result.watches[0].status, "ok");
    assert.deepEqual(result.warnings.map((warning) => warning.code), ["dealer-credentials-missing"]);
    const rows = await strapi.db.query(SUPPLIER_ITEM_UID).findMany({ where: { supplier: { documentId: supplier.documentId } } });
    assert.ok(rows.length > 0 && rows.every((row) => row.costPrice === null));
  });
});
