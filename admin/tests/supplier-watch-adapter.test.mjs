import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { ADAPTER_NAMES, getAdapter } = require("../src/supplier-watch/adapters/index.js");
const adapter = require("../src/supplier-watch/adapters/kalyanchik-opt.js");
const { createHttpClient } = require("../src/supplier-watch/http.js");

const fixture = (name) => readFileSync(new URL(`./fixtures/supplier-watch/${name}`, import.meta.url), "utf8");
const SITE = "https://opt.kalyanchik.ua";
const isParseError = (pattern) => (error) => {
  assert.equal(error.code, "SUPPLIER_PARSE_ERROR");
  assert.match(error.message, pattern);
  return true;
};

describe("supplier adapter registry", () => {
  test("finds adapters by name and rejects unknown ones", () => {
    assert.deepEqual(ADAPTER_NAMES, ["kalyanchik-opt", "stormhookah", "kalyanchik-retail"]);
    assert.equal(getAdapter("kalyanchik-opt"), adapter);
    assert.throws(() => getAdapter("schema-org"), /unknown supplier adapter "schema-org"/);
    assert.throws(() => getAdapter("toString"), /unknown supplier adapter/);
  });
});

describe("kalyanchik-opt URLs", () => {
  test("normalises links to absolute https URLs on the supplier host", () => {
    assert.equal(adapter.normalizeUrl("/kaljany/"), `${SITE}/kaljany/`);
    assert.equal(adapter.normalizeUrl("http://opt.kalyanchik.ua/kaljany/#top"), `${SITE}/kaljany/`);
    assert.equal(adapter.normalizeUrl(" https://OPT.kalyanchik.ua:443//kaljany//x/ "), `${SITE}/kaljany/x/`);
    assert.equal(adapter.normalizeUrl(`${SITE}/kaljany/?page=1`), `${SITE}/kaljany/`);
    assert.equal(adapter.normalizeUrl(`${SITE}/kaljany/?utm_source=x&page=2`), `${SITE}/kaljany/?page=2`);
    assert.equal(adapter.normalizeUrl(`${SITE}/kaljany/?sort=p.price&limit=100`), `${SITE}/kaljany/?limit=100&sort=p.price`);
    assert.equal(adapter.normalizeUrl("?page=3", `${SITE}/kaljany/`), `${SITE}/kaljany/?page=3`);
  });

  test("rejects other hosts and malformed URLs", () => {
    assert.throws(() => adapter.normalizeUrl("https://kalyanchik.ua/kaljany/"), isParseError(/not a opt\.kalyanchik\.ua URL/));
    assert.throws(() => adapter.normalizeUrl("ftp://opt.kalyanchik.ua/"), isParseError(/not a opt\.kalyanchik\.ua URL/));
    assert.throws(() => adapter.normalizeUrl("https://[bad"), isParseError(/invalid URL/));
  });

  test("rejects the Ukrainian version of the site", () => {
    for (const url of [`${SITE}/uk/kaljany/`, `${SITE}/uk`, `${SITE}/UK/10226_kalyan/`]) {
      assert.throws(() => adapter.normalizeUrl(url), isParseError(/Ukrainian version of opt\.kalyanchik\.ua is not supported/));
    }
    assert.equal(adapter.normalizeUrl(`${SITE}/ukrainian-hookahs/`), `${SITE}/ukrainian-hookahs/`);
  });

  test("rejects URLs with credentials without repeating them", () => {
    for (const url of [`https://user:secret@opt.kalyanchik.ua/kaljany/`, "https://user:secret@evil.example/", "https://user:secret@[bad/"]) {
      assert.throws(
        () => adapter.normalizeUrl(url),
        (error) => {
          assert.equal(error.code, "SUPPLIER_PARSE_ERROR");
          assert.doesNotMatch(error.message, /secret/);
          return true;
        }
      );
    }
    assert.throws(() => adapter.normalizeUrl(`https://user:secret@opt.kalyanchik.ua/kaljany/`), isParseError(/credentials/));
  });

  test("reads the product id from links that start with it", () => {
    assert.equal(adapter.externalIdFromUrl(`${SITE}/10277_kalyan_hornet_wing/`), "10277");
    assert.equal(adapter.externalIdFromUrl(`${SITE}/kalyan-hornet-flash/`), null);
    assert.equal(adapter.externalIdFromUrl(`${SITE}/kaljany/`), null);
  });
});

describe("kalyanchik-opt listing pages", () => {
  test("a first page returns every card, the next page and the manufacturer filter", () => {
    const { items, nextUrl, brands } = adapter.parseListing(fixture("listing-first-page.html"), `${SITE}/kaljany/`);
    assert.equal(items.length, 24);
    assert.equal(nextUrl, `${SITE}/kaljany/?page=2`);
    assert.deepEqual(items[0], {
      externalId: "10238",
      url: `${SITE}/10238_kalyan_hornet_eco_01/`,
      name: "Кальян Hornet ECO 01",
      price: 1500,
      inStock: true,
    });
    for (const item of items) {
      assert.match(item.url, /^https:\/\/opt\.kalyanchik\.ua\/[^?#]+\/$/);
      assert.ok(item.name.length > 0);
      assert.equal(typeof item.price, "number");
      assert.equal(typeof item.inStock, "boolean");
    }
    assert.equal(new Set(items.map((item) => item.url)).size, 24);
    assert.deepEqual(
      items.filter((item) => item.externalId === null).map((item) => item.url),
      [
        `${SITE}/kalyan-hornet-flash/`,
        `${SITE}/kalyan-hornet-futr/`,
        `${SITE}/kalyan-hornet-nozzle-black/`,
        `${SITE}/kalyan-hornet-ss01/`,
        `${SITE}/kalyan-hornet-tube/`,
        `${SITE}/kalyan-yahya-sky-mini/`,
      ]
    );
    const redLight = items.find((item) => item.externalId === "10227");
    assert.equal(redLight.inStock, true, "a red stock light still means the product can be bought");
    assert.equal(brands.length, 38);
    assert.deepEqual(
      brands.find((brand) => brand.name === "Hornet"),
      { name: "Hornet", url: `${SITE}/kaljany/proizvoditel:hornet/` }
    );
  });

  test("the last page has no next page and marks sold out cards", () => {
    const { items, nextUrl } = adapter.parseListing(fixture("listing-last-page.html"), `${SITE}/kaljany/?page=47`);
    assert.equal(nextUrl, null);
    assert.equal(items.length, 11);
    assert.ok(items.every((item) => item.inStock === false && typeof item.price === "number"));
    assert.deepEqual(items[0], {
      externalId: "8157",
      url: `${SITE}/8157_shahta_yahya_full_box_sky/`,
      name: "Шахта Yahya Full Box Sky",
      price: 3127,
      inStock: false,
    });
  });

  test("a brand category on a single page has no next page", () => {
    const { items, nextUrl, brands } = adapter.parseListing(
      fixture("listing-brand-single-page.html"),
      `${SITE}/kaljany/kalny-hornet/`
    );
    assert.equal(nextUrl, null);
    assert.equal(items.length, 19);
    assert.ok(items.every((item) => item.name.includes("Hornet") && typeof item.price === "number"));
    assert.equal(items.filter((item) => item.externalId === null).length, 5);
    assert.deepEqual(brands, [{ name: "Hornet", url: `${SITE}/kaljany/kalny-hornet/proizvoditel:hornet/` }]);
  });

  test("guest cards drop old prices and reject split, duplicate or abnormally large prices", () => {
    const listing = fixture("listing-first-page.html");
    const price = (markup) => adapter.parseListing(listing.replace("РРЦ: 1500 грн   </p>", markup), `${SITE}/kaljany/`).items[0].price;
    for (const struck of [
      '<span class="old-price">1 800</span>',
      '<span class="crossed">1 800</span>',
      '<span style="text-decoration-line: line-through">1 800</span>',
      "<s>1 800</s>",
      "<del>1 800</del>",
      "<strike>1 800</strike>",
    ]) {
      assert.equal(price(`${struck}1 500 грн</span>`), 1500, struck);
    }
    for (const ambiguous of ["<span>1</span> 500 грн", "1 800 грн 1 500 грн", "900 800 грн", "120 800 грн", "1 200 000 грн", "200001 грн"]) {
      assert.equal(price(`${ambiguous}</span>`), null, ambiguous);
    }
    assert.equal(price("12&nbsp;500 грн</span>"), 12500);
    assert.equal(price("200000 грн</span>"), 200000);
  });

  test("a page past the end raises an error instead of returning an empty list", () => {
    assert.throws(
      () => adapter.parseListing(fixture("listing-past-end.html"), `${SITE}/kaljany/?page=48`),
      isParseError(/no product cards/)
    );
  });

  test("a 404 page or a product page is not a listing", () => {
    assert.throws(() => adapter.parseListing(fixture("not-found.html"), `${SITE}/nope/`), isParseError(/not a listing page/));
    assert.throws(
      () => adapter.parseListing(fixture("product-colours.html"), `${SITE}/10226_kalyan_tiaga_bita_shahta/`),
      isParseError(/not a listing page/)
    );
  });
});

describe("kalyanchik-opt dealer prices", () => {
  const loginUrl = `${SITE}/login/`;
  const action = `${SITE}/index.php?route=account/login`;
  const listingUrl = `${SITE}/kaljany/kalny-hornet/`;
  const env = { KALYANCHIK_DEALER_LOGIN: "dealer@example.com", KALYANCHIK_DEALER_PASSWORD: "test-password" };
  const login = fixture("kalyanchik-dealer-login.html");
  const dealer = fixture("kalyanchik-dealer-listing.html");
  const liveDealer = fixture("kalyanchik-dealer-listing-live.html");
  const liveListingUrl = `${SITE}/component/shlangi-dlja-kaljana/`;
  const guest = fixture("listing-brand-single-page.html");
  const flashPrice = '<span class="opt-price--close">Ваша цена: 1 200 грн</span>';
  const validCosts = (result) => result.costs
    .filter(({ price }) => price !== null)
    .map(({ externalId, url, price }) => [externalId ?? url, price]);

  for (const name of ["kalyanchik-dealer-listing-live.html", "kalyanchik-dealer-listing-live-raw.html"]) {
    test(`reads labelled dealer costs and RRP from ${name}`, () => {
      const listing = adapter.readDealerListing(fixture(name), liveListingUrl, liveListingUrl);

      assert.deepEqual(listing.costs.map(({ price, rrp }) => [price, rrp]), [[15, 39], [130, 199], [171, 299]]);
      assert.equal(listing.incomplete, false);
    });
  }

  test("requires one labelled, unambiguous dealer price per card", () => {
    const span = '<span class="opt-price--close">Ваша цена: 15 грн </span>';
    for (const replacement of [
      "",
      `${span}${span}`,
      '<span class="opt-price--close">Цена: 15 грн</span>',
      '<span class="opt-price--close">Скидка. Ваша цена: 15 грн</span>',
      '<span class="opt-price--close">Ваша цена: 15 грн 20 грн</span>',
      '<span class="opt-price--close">Ваша цена (розница): 15 грн</span>',
      '<span class="opt-price--close">Ваша цена: 15 грн в розницу</span>',
      '<span class="opt-price--close">Ваша цена: 15 грн <b>акция</b></span>',
      '<span class="opt-price--close">Ваша цена: 15 грн <a>в розницу</a></span>',
      '<del><span class="opt-price--close">15 грн</span></del>',
      '<span class="opt-price--close">Ваша цена: 15</span>',
      '<span class="opt-price--close">Ваша ціна: <del>130 грн</del> <span>РРЦ: 199 грн</span></span>',
      '<span class="opt-price--close">Ваша цена: 39 грн РРЦ</span>',
      '<span class="opt-price--close">Ваша ціна: <span>роздріб: 199 грн</span></span>',
      '<span class="opt-price--close">Ваша ціна: роз<span>дріб</span> 199 грн</span>',
      '<span class="opt-price--close">Ваша цена: розничная 199 грн</span>',
      `<div class="options-category">${span}</div>`,
    ]) {
      const html = liveDealer.replace(span, replacement);
      const listing = adapter.readDealerListing(html, liveListingUrl, liveListingUrl);

      assert.deepEqual(listing.costs.map(({ price }) => price), [null, 130, 171], replacement);
      assert.equal(listing.incomplete, true, replacement);
    }
  });

  test("reads a single nested RRP amount and marks unclear RRP incomplete", () => {
    const html = liveDealer.replace("ВАША ЦІНА: 130 грн", "ВАША ЦІНА: 199 грн");
    const readWithRrp = (markup) => adapter.readDealerListing(html.replace("РРЦ: 199 грн", markup), liveListingUrl, liveListingUrl);
    for (const markup of [
      "РРЦ: <b>199 грн</b>",
      "Р\u200bР\u200bЦ\u200b <b>199</b> грн.",
      'РРЦ: <del>299 грн</del> 199 грн <button>Купить</button><a class="btn--wrap">Докладніше</a>',
    ]) {
      const listing = readWithRrp(markup);
      assert.equal(listing.costs[1].price, 199, markup);
      assert.equal(listing.costs[1].rrp, 199, markup);
      assert.equal(listing.incomplete, false, markup);
    }

    for (const markup of [
      "",
      "Роздрібна ціна: 199 грн",
      "Рекомендованная розничная цена 199 грн",
      "РРЦ:",
      "РРЦ: 199",
      "РРЦ: 199 грн <b>299 грн</b>",
      "РРЦ: 199 грн <a>Роздрібна ціна: 189 грн</a>",
      "РРЦ: РРЦ: 199 грн",
      "Р\u200bР\u200bЦ\u200b: <b></b>",
      "<del>РРЦ: 199 грн</del>",
      "РРЦ: <del>299 грн 399 грн</del> 199 грн",
    ]) {
      const incomplete = readWithRrp(markup);
      assert.equal(incomplete.costs[1].price, null, markup);
      assert.equal(incomplete.costs[1].rrp, null, markup);
      assert.equal(incomplete.costs[1].rrpInvalid, true, markup);
      assert.equal(incomplete.incomplete, true, markup);
    }
  });

  test("rejects a dealer span with struck text other than a single old amount", () => {
    for (const markup of [
      "ВАША ЦІНА: 130 грн <del>РРЦ: 199 грн</del>",
      "Ваша цена <del>(розница)</del>: 189 грн",
      "Ваша цена: <del>150 грн 199 грн</del> 130 грн",
    ]) {
      const html = liveDealer.replace("ВАША ЦІНА: 130 грн", markup);
      const listing = adapter.readDealerListing(html, liveListingUrl, liveListingUrl);

      assert.equal(listing.costs[1].price, null, markup);
      assert.equal(listing.costs[1].rrpInvalid, true, markup);
      assert.equal(listing.incomplete, true, markup);
    }
  });

  test("does not read the amount from an options table inside the dealer span", () => {
    const options = '<div class="options-category"><table><tr><td>130 грн</td></tr></table></div>';
    const html = liveDealer.replace("ВАША ЦІНА: 130 грн", `ВАША ЦІНА: ${options}`);
    const listing = adapter.readDealerListing(html, liveListingUrl, liveListingUrl);

    assert.equal(listing.costs[1].price, null);
    assert.equal(listing.costs[1].rrpInvalid, true);
    assert.equal(listing.incomplete, true);

    const withAmount = html.replace(`ВАША ЦІНА: ${options}`, `ВАША ЦІНА: 130 грн ${options}`);
    const complete = adapter.readDealerListing(withAmount, liveListingUrl, liveListingUrl);
    assert.equal(complete.costs[1].price, 130);
    assert.equal(complete.incomplete, false);
  });

  test("keeps guest buy controls out of dealer costs even with a labelled price", () => {
    const html = liveDealer.replace("btn-buy btn-opt", "btn-buy btn-opt modal-login");
    const listing = adapter.readDealerListing(html, liveListingUrl, liveListingUrl);

    assert.deepEqual(listing.costs.map(({ price }) => price), [null, 130, 171]);
    assert.equal(listing.incomplete, true);
  });

  test("opens a cookie session, submits only to the login action and follows dealer pagination", async () => {
    const calls = [];
    const nextUrl = `${listingUrl}?page=2`;
    const accountUrl = `${SITE}/index.php?route=account/account`;
    const { fetchText } = createHttpClient({
      cookies: true,
      delayMs: 0,
      request: async (url, { method = "GET", body, headers }) => {
        calls.push([method, url.href, headers.Cookie, body]);
        if (url.href === loginUrl) return { status: 200, headers: { "set-cookie": ["session=guest; Path=/"] }, body: Buffer.from(login) };
        if (url.href === action) return { status: 302, headers: { location: accountUrl, "set-cookie": ["session=dealer; Path=/"] } };
        if (url.href === accountUrl) return { status: 200, body: Buffer.from("Account") };
        if (url.href === listingUrl) {
          const page = dealer.replace("</main>", '<a class="next-pagination" href="?page=2">Next</a></main>');
          return { status: 200, body: Buffer.from(page) };
        }
        const page = dealer.replace("1 200 грн", "1 250 грн");
        return { status: 200, body: Buffer.from(page) };
      },
    });

    const result = await adapter.loadCosts({ fetchText, listingUrls: [listingUrl], env });

    assert.deepEqual([...result.incompleteUrls], [listingUrl]);
    assert.deepEqual(validCosts(result), [
      ["10238", 1500], [`${SITE}/kalyan-hornet-flash/`, 1200],
      ["10238", 1500], [`${SITE}/kalyan-hornet-flash/`, 1250],
    ]);
    assert.deepEqual(calls, [
      ["GET", loginUrl, undefined, undefined],
      ["POST", action, "session=guest", "token=test-token&email=dealer%40example.com&password=test-password"],
      ["GET", accountUrl, "session=dealer", undefined],
      ["GET", listingUrl, "session=dealer", undefined],
      ["GET", nextUrl, "session=dealer", undefined],
    ]);
  });

  test("keeps dealer observations when the next link is invalid", async () => {
    const page = dealer.replace("</main>", '<a class="next-pagination" href="https://example.test/">Next</a></main>');
    const fetchText = async (url, options) => ({ url, text: options?.form ? "Account" : url === loginUrl ? login : page });
    const result = await adapter.loadCosts({ fetchText, listingUrls: [listingUrl], env });
    assert.deepEqual([...result.incompleteUrls], [listingUrl]);
    assert.deepEqual(validCosts(result), [["10238", 1500], [`${SITE}/kalyan-hornet-flash/`, 1200]]);
  });

  test("returns a single warning when the credentials are rejected or the session stays a guest", async () => {
    for (const post of [login, "Account"]) {
      const fetchText = async (url, options) => ({
        url,
        text: options?.form ? post : url === loginUrl ? login : guest,
      });
      const result = await adapter.loadCosts({ fetchText, listingUrls: [listingUrl, `${listingUrl}?page=2`], env });
      assert.equal(result.costs, null);
      assert.equal(result.warning.code, "dealer-login-failed");
      assert.doesNotMatch(JSON.stringify(result), /dealer@example\.com|test-password/);
    }
  });

  test("a transport error cannot leak the submitted credentials in the warning", async () => {
    const fetchText = async (url, options) => {
      if (options?.form) throw Object.assign(new Error(JSON.stringify(options.form)), { status: 403 });
      return { url, text: login };
    };
    const result = await adapter.loadCosts({ fetchText, listingUrls: [listingUrl], env });
    assert.equal(result.warning.detail, "HTTP 403");
    assert.doesNotMatch(JSON.stringify(result), /dealer@example\.com|test-password/);
  });

  test("reads a dealer price after a nested label", async () => {
    const listing = dealer.replace(flashPrice, '<span class="opt-price--close"><span>Ваша&nbsp; цена</span> <b>1 200</b> грн.</span>');
    const fetchText = async (url, options) => ({ url, text: options?.form ? "Account" : url === loginUrl ? login : listing });

    const result = await adapter.loadCosts({ fetchText, listingUrls: [listingUrl], env });

    assert.ok(validCosts(result).some(([key, price]) => key === `${SITE}/kalyan-hornet-flash/` && price === 1200));
  });

  test("reads the current dealer price after a struck-through price", async () => {
    for (const tag of ["s", "del", "strike"]) {
      const listing = dealer.replace(flashPrice, `<span class="opt-price--close">Ваша цена: <${tag}>1 500</${tag}> 1 200 грн</span>`);
      const fetchText = async (url, options) => ({ url, text: options?.form ? "Account" : url === loginUrl ? login : listing });

      const result = await adapter.loadCosts({ fetchText, listingUrls: [listingUrl], env });

      assert.ok(validCosts(result).some(([key, price]) => key === `${SITE}/kalyan-hornet-flash/` && price === 1200), tag);
    }
  });

  test("reads the current price after an old price struck through by CSS", async () => {
    for (const className of ["old-price", "price--through", "price_strike", "line-through"]) {
      const listing = dealer.replace(
        flashPrice,
        `<span class="opt-price--close">Ваша цена: <span class="${className}"><b>1 500</b></span>1&thinsp;200 грн</span>`
      );
      const fetchText = async (url, options) => ({ url, text: options?.form ? "Account" : url === loginUrl ? login : listing });
      const result = await adapter.loadCosts({ fetchText, listingUrls: [listingUrl], env });
      assert.ok(validCosts(result).some(([key, price]) => key === `${SITE}/kalyan-hornet-flash/` && price === 1200), className);
    }
  });

  test("rejects ambiguous, retail-labelled and struck dealer prices and warns about the incomplete listing", async () => {
    const cases = [
      '<del><span class="opt-price--close">Ваша цена: 900 грн</span></del>',
      '<span class="old-price"><span class="opt-price--close">Ваша цена: 900 грн</span></span>',
      '<span>РРЦ:</span><span class="prod-price__opt">900 грн</span>',
      ...[
        "<span>-10%</span> 900 грн",
        "<span>1</span> 200 грн",
        "1  200 грн",
        "1<!-- separator -->200 грн",
        "900 1200 грн",
        "1 500 грн 1 200 грн",
        "900 800 грн",
        "120 800 грн",
        "200001 грн",
        "1 200 000 грн",
        "Уточнюйте",
      ].map((price) => `<span class="opt-price--close">Ваша цена: ${price}</span>`),
    ];
    for (const markup of cases) {
      const listing = dealer.replace(flashPrice, markup);
      const fetchText = async (url, options) => ({ url, text: options?.form ? "Account" : url === loginUrl ? login : listing });
      const result = await adapter.loadCosts({ fetchText, listingUrls: [listingUrl], env });
      assert.deepEqual(validCosts(result), [["10238", 1500]], markup);
      assert.deepEqual([...result.incompleteUrls], [listingUrl], markup);
    }
  });

  test("keeps guest and retail-only cards out of dealer costs", async () => {
    const retailOnly = dealer.replaceAll(/<span class="opt-price--close">Ваша цена: (.*?)<\/span>/g, "РРЦ: $1");
    const fetchText = async (url, options) => ({ url, text: options?.form ? "Account" : url === loginUrl ? login : retailOnly });
    const result = await adapter.loadCosts({ fetchText, listingUrls: [listingUrl, `${listingUrl}?page=2`], env });
    assert.deepEqual(validCosts(result), []);
    assert.deepEqual([...result.incompleteUrls], [listingUrl, `${listingUrl}?page=2`]);
    assert.ok(adapter.parseListing(guest, listingUrl).items.every((item) => !Object.hasOwn(item, "costPrice")));
  });

  test("rejects a dealer card with a retail label followed by two price spans", async () => {
    for (const label of ["РРЦ", "Р&#8203;РЦ"]) {
      const listing = dealer.replace(
        flashPrice,
        `<span>${label}:</span><span class="prod-price__opt">4800 грн</span><span>1500 грн</span>`
      );
      const fetchText = async (url, options) => ({ url, text: options?.form ? "Account" : url === loginUrl ? login : listing });
      const result = await adapter.loadCosts({ fetchText, listingUrls: [listingUrl], env });
      assert.deepEqual(validCosts(result), [["10238", 1500]]);
    }
  });

  test("never posts credentials to an external action or a same-site non-login endpoint", async () => {
    for (const target of ["https://example.com/login/", `${SITE}/contact-us/`]) {
      const calls = [];
      const fetchText = async (url) => {
        calls.push(url);
        return { url, text: login.replace('action="index.php?route=account/login"', `action="${target}"`) };
      };
      const result = await adapter.loadCosts({ fetchText, listingUrls: [listingUrl], env });
      assert.equal(result.warning.code, "dealer-login-failed");
      assert.deepEqual(calls, [loginUrl]);
    }
  });

  test("leaves the dealer crawl disabled when either credential is missing", async () => {
    for (const env of [{}, { KALYANCHIK_DEALER_LOGIN: "dealer@example.com" }, { KALYANCHIK_DEALER_PASSWORD: "test-password" }]) {
      const fetchText = async () => assert.fail("unexpected dealer request");
      assert.deepEqual(await adapter.loadCosts({ fetchText, listingUrls: [listingUrl], env }), { costs: null, warning: null });
    }
  });
});

describe("kalyanchik-opt product pages", () => {
  test("a product with colour variants lists the colours in stock", () => {
    const product = adapter.parseProduct(fixture("product-colours.html"), `${SITE}/10226_kalyan_tiaga_bita_shahta/`);
    const { images, ...fields } = product;
    assert.deepEqual(fields, {
      externalId: "10226",
      url: `${SITE}/10226_kalyan_tiaga_bita_shahta/`,
      name: "Кальян Tiaga Бита (Шахта)",
      brand: "TIAGA",
      model: "21740",
      price: 3400,
      inStock: true,
      options: [
        { name: "Червоний", id: "8081" },
        { name: "Чорний", id: "8032" },
        { name: "Рожевий", id: "8082" },
      ],
    });
    assert.equal(images.length, 9);
    assert.equal(images[0], `${SITE}/image/cache/data/87/4e/kalyan_tiaga_bita_shahta_logo-701x701.jpg`);
    assert.equal(new Set(images).size, images.length);
  });

  test("a product without variants has no options", () => {
    const product = adapter.parseProduct(fixture("product-no-options.html"), `${SITE}/10238_kalyan_hornet_eco_01/`);
    assert.equal(product.externalId, "10238");
    assert.equal(product.name, "Кальян Hornet ECO 01");
    assert.equal(product.brand, "Hornet");
    assert.equal(product.model, "21653");
    assert.equal(product.price, 1500);
    assert.equal(product.inStock, true);
    assert.deepEqual(product.options, []);
    assert.equal(product.images.length, 4);
  });

  test("checks the whole retail field for a single price and ignores struck values", () => {
    const url = `${SITE}/10238_kalyan_hornet_eco_01/`;
    const page = fixture("product-no-options.html");
    const parse = (markup) => adapter.parseProduct(page.replace("<span>1500 грн </span>", markup), url, { requestUrl: url });
    assert.equal(parse("<span>4800 грн</span><span>1500 грн</span>").price, null);
    assert.equal(parse("<span>1</span><span>500 грн</span>").price, null);
    assert.equal(parse('<span class="old-price">4800 грн</span><span>1&nbsp;500 грн</span>').price, 1500);
    assert.equal(parse("<span>Unavailable</span>").price, null);
    assert.equal(parse("<div>2000 грн</div>").price, null);
  });

  test("skips whole struck retail rows and rejects multiple active rows", () => {
    const url = `${SITE}/10238_kalyan_hornet_eco_01/`;
    const page = fixture("product-no-options.html");
    const activeRow = '<div class="one-card__model"><span>Цена РРЦ: </span><span>1500 грн </span></div>';
    const oldRow = activeRow.replace("1500", "4800");
    const parse = (markup) => adapter.parseProduct(page.replace(activeRow, markup), url, { requestUrl: url });
    for (const tag of ["del", "s", "strike"]) {
      assert.equal(parse(`<${tag}>${oldRow}</${tag}>${activeRow}`).price, 1500, tag);
    }
    assert.equal(parse(oldRow.replace("one-card__model", "one-card__model old-price") + activeRow).price, 1500);
    assert.equal(parse(oldRow + activeRow).price, null);
    assert.equal(parse(`<del>${oldRow}</del>`).price, null);
  });

  test("an out of stock product keeps its price and has no options", () => {
    const product = adapter.parseProduct(fixture("product-out-of-stock.html"), `${SITE}/8157_shahta_yahya_full_box_sky/`);
    assert.equal(product.externalId, "8157");
    assert.equal(product.name, "Шахта Yahya Full Box Sky");
    assert.equal(product.brand, "YAHYA");
    assert.equal(product.model, "22023");
    assert.equal(product.price, 3127);
    assert.equal(product.inStock, false);
    assert.deepEqual(product.options, []);
  });

  test("the canonical link replaces the requested URL", () => {
    const product = adapter.parseProduct(
      fixture("product-no-options.html"),
      `${SITE}/10238_kalyan_hornet_eco_01/?utm_source=feed`
    );
    assert.equal(product.url, `${SITE}/10238_kalyan_hornet_eco_01/`);
  });

  test("brands passed by the caller win over the site menu", () => {
    const product = adapter.parseProduct(fixture("product-colours.html"), `${SITE}/10226_kalyan_tiaga_bita_shahta/`, {
      brands: [{ name: "Tiaga", url: null }],
    });
    assert.equal(product.brand, "Tiaga");
  });

  test("a 404 page or a listing is not a product", () => {
    assert.throws(() => adapter.parseProduct(fixture("not-found.html"), `${SITE}/nope/`), isParseError(/not a product page/));
    assert.throws(
      () => adapter.parseProduct(fixture("listing-first-page.html"), `${SITE}/kaljany/`),
      isParseError(/not a product page/)
    );
  });
});

describe("kalyanchik-opt brand detection", () => {
  const BRANDS = ["Hookah", "Sky Hookah", "Geometry Hookah", "YAHYA", "Aroma Hookah", "Hornet", "T-HOOKAH", "2x2 hookah"];

  test("matches whole words, prefers the longest full name, then a name without the generic suffix", () => {
    assert.equal(adapter.detectBrand("Шахта кальяна SKY HOOKAH Vertigo Black", BRANDS), "Sky Hookah");
    assert.equal(adapter.detectBrand("Шахта кальяна Geometry Hookah Litle Bro Dragon", BRANDS), "Geometry Hookah");
    assert.equal(adapter.detectBrand("Кальян Yahya Sky", BRANDS), "YAHYA");
    assert.equal(adapter.detectBrand("Шахта кальяна Aroma Classic", BRANDS), "Aroma Hookah");
    assert.equal(adapter.detectBrand("Чаша силиконовая Hornet, под калауд", BRANDS), "Hornet");
    assert.equal(adapter.detectBrand("Кальян T-Hookah Edge", BRANDS), "T-HOOKAH");
    assert.equal(adapter.detectBrand("Кальян 2X2 Hookah Bomb", BRANDS), "2x2 hookah");
  });

  test("returns null when no brand matches", () => {
    assert.equal(adapter.detectBrand("Щипцы для угля", BRANDS), null);
    assert.equal(adapter.detectBrand("Кальян Hornetto", BRANDS), null);
    assert.equal(adapter.detectBrand("Кальян Hornet", []), null);
  });
});

describe("kalyanchik-opt broken pages", () => {
  const listing = fixture("listing-first-page.html");
  const product = fixture("product-colours.html");
  const LISTING_URL = `${SITE}/kaljany/`;
  const PRODUCT_URL = `${SITE}/10226_kalyan_tiaga_bita_shahta/`;

  test("empty or non-HTML input raises an explicit error", () => {
    for (const html of ["", "   ", "<html><body>Service unavailable</body></html>", undefined, null]) {
      assert.throws(() => adapter.parseListing(html, LISTING_URL), isParseError(/listing/));
      assert.throws(() => adapter.parseProduct(html, PRODUCT_URL), isParseError(/product/));
    }
  });

  test("a listing cut off before the cards raises an error", () => {
    const cut = listing.slice(0, listing.indexOf('id="catalog-list"') + 20);
    assert.throws(() => adapter.parseListing(cut, LISTING_URL), isParseError(/no product cards/));
  });

  test("skips malformed cards and keeps the rest of an incomplete listing", () => {
    for (const [before, after, message] of [
      [">Купить</a>", ">Под заказ</a>", /unknown stock label/],
      ['class="prod-name"', 'class="title"', /without a name/],
      ["btn-buy", "btn-other", /without a buy button/],
    ]) {
      const parsed = adapter.parseListing(listing.replace(before, after), LISTING_URL);
      assert.equal(parsed.items.length, 23);
      assert.equal(parsed.errors.length, 1);
      assert.match(parsed.errors[0].message, message);
    }
  });

  test("keeps parsed cards when pagination points outside the supplier", () => {
    const parsed = adapter.parseListing(listing.replace(/(class="next-pagination"[^>]*href=")[^"]+/, "$1https://example.test/"), LISTING_URL);
    assert.equal(parsed.items.length, 24);
    assert.equal(parsed.nextUrl, null);
    assert.equal(parsed.errors.length, 1);
  });

  test("a product page without id, price or stock status raises an error", () => {
    assert.throws(
      () => adapter.parseProduct(product.replace('name="product_id"', 'name="other_id"'), PRODUCT_URL),
      isParseError(/without a product id/)
    );
    assert.throws(
      () => adapter.parseProduct(product.replace("Цена РРЦ:", "Цена:"), PRODUCT_URL),
      isParseError(/recommended retail price/)
    );
    assert.throws(
      () => adapter.parseProduct(product.replace("one-card__available", "one-card__status"), PRODUCT_URL),
      isParseError(/stock status/)
    );
  });

  test("a zero price is a missing price on the product page and on the listing card", () => {
    const zeroProduct = adapter.parseProduct(product.replace("<span>3400 грн </span>", "<span>0 грн</span>"), PRODUCT_URL);
    assert.equal(zeroProduct.price, null);
    assert.equal(zeroProduct.externalId, "10226");
    const firstCard = listing.indexOf("РРЦ: 1500 грн");
    const zeroListing = `${listing.slice(0, firstCard)}РРЦ: 0 грн${listing.slice(firstCard + "РРЦ: 1500 грн".length)}`;
    const [card, next] = adapter.parseListing(zeroListing, LISTING_URL).items;
    assert.equal(card.price, null);
    assert.equal(next.price, 1500);
  });

  test("markup inside HTML comments is ignored", () => {
    const commented = product.replace('<div class="one-card__info"', "<!-- <div class=\"one-card__info\"> --><div class=\"one-card__info\"");
    assert.equal(adapter.parseProduct(commented, PRODUCT_URL).externalId, "10226");
    const hidden = listing.replace(/<div class="catalog-list "[\s\S]*$/, '<div id="catalog-list"><!-- <div class="productions-slider__card"> --></div>');
    assert.notEqual(hidden, listing);
    assert.throws(() => adapter.parseListing(hidden, LISTING_URL), isParseError(/no product cards/));
  });
});
