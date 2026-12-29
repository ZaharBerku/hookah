import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";
import { afterCommit, otherProcess, refusingCommits, takeOver } from "./support/supplier-runs.mjs";

const require = createRequire(import.meta.url);
const { HttpError } = require("../src/supplier-watch/http.js");
const { readDealerListing } = require("../src/supplier-watch/adapters/kalyanchik-opt.js");
const {
  RUN_LEASE_MS,
  STALE_RUN_MS,
  acquireDealerSampleLock,
  crawlSupplier,
  resetInterruptedRuns,
  withSupplierLock,
} = require("../src/supplier-watch/crawl.js");
const { buildDealerEvidence } = require("../src/supplier-watch/dealer-evidence.js");
const { verifyCosts } = require("../src/supplier-watch/kalyanchik-costs.js");
const { formatMcpRunReport } = require("../src/supplier-watch/mcp-report.js");
const { buildRunTool } = require("../src/supplier-watch/mcp-tools.js");
const { formatRunReport } = require("../src/supplier-watch/report.js");
const { loadSupplierWorkList } = require("../src/supplier-watch/work-list.js");
const { applyChanges, planChanges } = require("../src/supplier-watch/apply.js");
const { runSupplier } = require("../src/supplier-watch/run.js");
const {
  SUPPLIER_ITEM_UID,
  SUPPLIER_LINK_UID,
  SUPPLIER_UID,
  SUPPLIER_WATCH_SETTINGS_UID,
  SUPPLIER_WATCH_UID,
} = require("../src/supplier-watch/content-types.js");

const BASE = "https://supplier.test/";
const PAGE_SIZE = 3;
const fixture = (name) => readFileSync(new URL(`./fixtures/supplier-watch/${name}`, import.meta.url), "utf8");

const fakeAdapter = {
  name: "fake",
  normalizeUrl: (raw, base = BASE) => new URL(raw, base).href,
  parseListing: (text, url) => {
    const page = JSON.parse(text);
    if (page.kind !== "listing") throw new Error(`not a listing page (${url})`);
    if (page.items.length === 0) throw new Error(`listing page has no product cards (${url})`);
    return { items: page.items, nextUrl: page.nextUrl, brands: page.brands ?? [] };
  },
  parseProduct: (text, url) => {
    const page = JSON.parse(text);
    if (page.kind !== "product") throw new Error(`not a product page (${url})`);
    return page.product;
  },
};

/** A supplier site served from memory: listings split into pages, product pages, and injected failures. */
const createSite = () => {
  const products = new Map();
  const listings = new Map();
  const failures = new Map();
  const requests = [];

  const productUrl = ({ externalId, slug }) => `${BASE}${slug ?? `${externalId}_item`}/`;
  const card = (product) => ({
    externalId: product.slug ? null : product.externalId,
    url: productUrl(product),
    name: product.name,
    price: product.price,
    inStock: product.inStock,
  });

  const site = {
    requests,
    product(externalId, fields = {}) {
      const current = products.get(externalId) ?? {
        externalId,
        name: `Кальян Hornet ${externalId}`,
        brand: "Hornet",
        model: `M${externalId}`,
        price: 1000,
        inStock: true,
        options: [],
        slug: null,
      };
      products.set(externalId, { ...current, ...fields });
      return productUrl(products.get(externalId));
    },
    listing(path, externalIds) {
      listings.set(path, externalIds);
    },
    fail(url, status = 500) {
      failures.set(url, status);
    },
    heal(url) {
      failures.delete(url);
    },
    pageUrl: (path, page) => `${BASE}${path}${page > 1 ? `?page=${page}` : ""}`,
    clearRequests() {
      requests.length = 0;
    },
    productRequests: () => requests.filter((url) => !/\/listing-/.test(url)),
    listingRequests: () => requests.filter((url) => /\/listing-/.test(url)),
    async fetchText(url) {
      requests.push(url);
      if (failures.has(url)) throw new HttpError(`HTTP ${failures.get(url)}`, { url, status: failures.get(url) });
      for (const [path, ids] of listings) {
        const pages = Math.max(1, Math.ceil(ids.length / PAGE_SIZE));
        for (let page = 1; page <= pages; page += 1) {
          if (url !== site.pageUrl(path, page)) continue;
          const items = ids.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((id) => card(products.get(id)));
          const nextUrl = page < pages ? site.pageUrl(path, page + 1) : null;
          return { url, status: 200, text: JSON.stringify({ kind: "listing", items, nextUrl, brands: [{ name: "Hornet" }] }) };
        }
      }
      for (const product of products.values()) {
        if (productUrl(product) !== url) continue;
        const { slug, ...fields } = product;
        return { url, status: 200, text: JSON.stringify({ kind: "product", product: { ...fields, url } }) };
      }
      throw new HttpError("HTTP 404", { url, status: 404 });
    },
  };
  return site;
};

describe("verifyCosts with dealer RRP", () => {
  const externalId = "10252";
  const url = "https://opt.kalyanchik.ua/10252_item/";
  const listingUrl = "https://opt.kalyanchik.ua/listing/";
  const card = (price, rrp) => ({ externalId, url, listingUrl, price, rrp });
  const verify = (cards, incomplete = new Set()) => verifyCosts({
    idsByUrl: new Map(),
    redirected: new Set(),
    retail: new Map([[externalId, [{ price: 55, name: "Item" }]]]),
  }, cards, incomplete, () => listingUrl);

  test("rejects a cost at or above the card RRP", () => {
    for (const price of [39, 40]) {
      const result = verify([card(price, 39)]);
      assert.equal(result.verified.size, 0);
      assert.deepEqual([...result.rejectedRetailCosts], [[externalId, "Item"]]);
      assert.equal(result.dealerRrpRejected, true);
    }
  });

  test("keeps RRP evidence from a duplicate card with no cost", () => {
    const result = verify([card(null, 39), card(39, 59)]);
    assert.equal(result.verified.size, 0);
    assert.equal(result.dealerRrpRejected, true);
  });

  test("rejects conflicting RRPs even when the cost is below both", () => {
    const incomplete = new Set();
    assert.equal(verify([card(null, 39), card(30, 59)], incomplete).verified.size, 0);
    assert.deepEqual([...incomplete], [listingUrl]);
    assert.equal(verify([card(null, 39), card(30, 39)]).verified.get(externalId), 30);
  });

  test("rejects a cost when a duplicate card has an unreadable RRP", () => {
    const result = verify([{ ...card(null, null), rrpInvalid: true }, card(30, 39)]);
    assert.equal(result.verified.size, 0);
  });

  test("rejects duplicate dealer costs when one card has RRP inside the dealer span", () => {
    const dealerCard = (price) => `
      <div class="productions-slider__card">
        <a href="${url}">Item</a>
        <span class="prod-price__opt">${price}</span>
        <a class="btn-buy">Купить</a>
      </div>`;
    const html = `
      <a href="/logout/">Logout</a>
      <main class="catalog-block__right"><div id="catalog-list">
        ${dealerCard('<span class="opt-price--close"><del>130 грн</del><span>РРЦ: 189 грн</span></span>')}
        ${dealerCard('РРЦ: 199 грн <span class="opt-price--close">Ваша цена: 189 грн</span>')}
      </div></main>`;
    const listing = readDealerListing(html, listingUrl, listingUrl);
    const result = verifyCosts({
      idsByUrl: new Map(),
      redirected: new Set(),
      retail: new Map([[externalId, [{ price: 220, name: "Item" }]]]),
    }, listing.costs, new Set(), () => listingUrl);

    assert.deepEqual(listing.costs.map(({ price }) => price), [null, 189]);
    assert.equal(listing.costs[0].rrpInvalid, true);
    assert.equal(listing.incomplete, true);
    assert.equal(result.verified.size, 0);
  });
});

// What the dealer listing gives for one hose card, with a colour switch and without one, and a check built from it.
const hoseVariants = (inner) => {
  const url = "https://opt.kalyanchik.ua/10253_shlang_hornet_silikon/";
  const html = `
    <a href="/logout/">Logout</a>
    <main class="catalog-block__right"><div id="catalog-list">
      <div class="productions-slider__card">
        <a href="${url}"><span class="prod-name">Шланг Hornet</span></a>
        ${inner}
        <a class="btn-buy">Купить</a>
      </div>
    </div></main>`;
  return readDealerListing(html, url, url).costs.map(({ variants }) => variants);
};
const hoseSwitch = () => hoseVariants(
  '<div class="opt-cat"><div class="options-category"><select name="option[1]"><option value="7">Blue</option><option value="8">Red</option></select></div></div>'
);
const hosePlain = () => hoseVariants('<span class="prod-price__opt">РРЦ: 999 грн <span class="opt-price--close">Ваша цена: 120 грн</span></span>');
const hoseEvidence = (fields) => buildDealerEvidence({
  supplier: { documentId: "supplier", adapter: "kalyanchik-opt" },
  runAt: "2026-12-27T03:00:00.000Z",
  checkedAt: "2026-12-27T03:00:02.000Z",
  externalId: "10253",
  cost: null,
  variants: null,
  options: [],
  stormSku: null,
  ...fields,
});

test("dealer evidence keeps a colour choice whatever the price check says", () => {
  const switchOnly = hoseSwitch();
  const plain = hosePlain();
  const evidence = hoseEvidence;
  const read = ({ choice, priceScope, colors, runStatus }) => [choice, priceScope, colors, runStatus];

  assert.deepEqual(read(evidence({ variants: switchOnly })), [true, "unknown", [], null], "a selector without a table or a price");
  assert.deepEqual(read(evidence({ variants: switchOnly, cost: 120 })), [true, "card", [], null]);
  assert.deepEqual(read(evidence({ variants: plain, cost: 120 })), [false, "variant", [], null]);
  assert.deepEqual(read(evidence({ variants: plain })), [false, "unknown", [], null]);
  assert.deepEqual(read(evidence({})), [null, "unknown", [], null], "a card the dealer view did not show says nothing");
  assert.equal(evidence({ variants: switchOnly, checkedAt: null }).choice, null, "no dealer read, no signal");
  assert.equal(evidence({ options: [{ name: "Синий", id: "7" }] }).choice, true, "listed colours are a choice");
  assert.equal(evidence({ supplier: { documentId: "supplier", adapter: "stormhookah" }, cost: 120 }).choice, null);

  const known = evidence({ variants: switchOnly, cost: 120 });
  const unread = { checkedAt: null };
  assert.equal(evidence({ ...unread, previous: known }).choice, true, "an unread dealer view does not take back a choice the dealer showed");
  assert.equal(evidence({ previous: known }).choice, true, "nor does a dealer view that left the card out");
  assert.equal(evidence({ ...unread, previous: evidence({ ...unread, previous: known }) }).choice, true, "the choice lasts through several unread visits");
  assert.equal(evidence({ variants: plain, previous: known }).choice, false, "a dealer card read without a selector ends it");
  assert.equal(evidence({ ...unread, previous: evidence({ variants: plain }) }).choice, null);
  const kept = evidence({ ...unread, previous: { ...known, runStatus: "ok" } });
  assert.deepEqual(read(kept), [true, "unknown", [], null], "nothing but the choice is kept");
  assert.deepEqual([kept.checkedCostKop, kept.priceCheckedAt, kept.tableCheckedAt], [null, null, null]);
  const others = [
    { externalId: "10254" },
    { supplier: { documentId: "other", adapter: "kalyanchik-opt" } },
    { supplier: { documentId: "supplier", adapter: "kalyanchik-retail" } },
  ];
  for (const other of others) {
    const foreign = evidence({ variants: switchOnly, ...other });
    assert.equal(foreign.choice, true);
    assert.equal(evidence({ ...unread, previous: foreign }).choice, null, "nothing passes from another card, supplier or adapter");
  }
  for (const previous of [null, undefined, "true", [], { choice: true }]) assert.equal(evidence({ ...unread, previous }).choice, null);
});

test("dealer evidence names the stamp its visit leaves on the cards, whichever side of the run start it falls on", () => {
  const before = "2026-12-27T02:59:59.999Z";
  assert.equal(hoseEvidence({ visitAt: new Date(before) }).visitAt, before);
  assert.equal(hoseEvidence({ visitAt: before, checkedAt: null }).visitAt, before, "a visit that read no dealer view leaves it too");
  assert.equal(hoseEvidence({ visitAt: "2026-12-27T03:00:01.000Z" }).runAt, "2026-12-27T03:00:00.000Z", "the run keeps its own start");
  for (const visitAt of [undefined, null, "not a date"]) assert.equal("visitAt" in hoseEvidence({ visitAt }), false, String(visitAt));
});

test("dealer evidence lifts a known colour choice only through a confirmed read without one", () => {
  const plain = hosePlain();
  const unread = { checkedAt: null };
  const stored = ({ choice, choiceBefore = null, runStatus }) => [choice, choiceBefore, runStatus];
  const known = { ...hoseEvidence({ variants: hoseSwitch(), cost: 120 }), runStatus: "ok" };

  const withoutChoice = hoseEvidence({ variants: plain, cost: 120, previous: known });
  assert.deepEqual(stored(withoutChoice), [false, true, null], "the read carries the choice it would lift until its run is confirmed");
  assert.deepEqual([withoutChoice.checkedCostKop, withoutChoice.priceScope, withoutChoice.colors], [12000, "variant", []], "what the read itself found is stored as read");
  assert.equal("choiceBefore" in hoseEvidence({ variants: plain }), false, "a read with nothing to lift stores no such mark");

  for (const runStatus of [null, undefined, "failed", "blocked", "running", "skipped", "OK", true]) {
    const unconfirmed = { ...withoutChoice, runStatus };
    assert.equal(hoseEvidence({ ...unread, previous: unconfirmed }).choice, true, `a read of a run that ended ${runStatus} lifts nothing`);
    assert.equal(hoseEvidence({ previous: unconfirmed }).choice, true, "nor for a dealer view that left the card out");
    assert.deepEqual(stored(hoseEvidence({ variants: plain, previous: unconfirmed })), [false, true, null], "a second unconfirmed read still carries the choice");
  }
  for (const runStatus of ["ok", "partial"]) {
    const confirmed = { ...withoutChoice, runStatus };
    assert.deepEqual(stored(hoseEvidence({ ...unread, previous: confirmed })), [null, null, null], `a read of a run that ended ${runStatus} lifts the choice`);
    assert.deepEqual(stored(hoseEvidence({ variants: plain, previous: confirmed })), [false, null, null]);
  }

  let last = known;
  for (const visit of [{ variants: plain }, { variants: plain }, unread, { variants: plain }, {}, { variants: plain }]) {
    last = hoseEvidence({ ...visit, previous: last });
  }
  assert.deepEqual(stored(last), [false, true, null], "the choice outlives any number of unconfirmed visits");
  assert.deepEqual(Object.keys(last).sort(), [...Object.keys(known), "choiceBefore"].sort(), "and nothing else is carried along");
  assert.equal(hoseEvidence({ ...unread, previous: last }).choice, true);

  const others = [
    { externalId: "10254" },
    { supplier: { documentId: "other", adapter: "kalyanchik-opt" } },
    { supplier: { documentId: "supplier", adapter: "kalyanchik-retail" } },
  ];
  for (const other of others) {
    assert.deepEqual(stored(hoseEvidence({ ...unread, ...other, previous: withoutChoice })), [null, null, null], "nothing passes to another card, supplier or adapter");
    assert.deepEqual(stored(hoseEvidence({ variants: plain, ...other, previous: withoutChoice })), [false, null, null]);
  }
});

test("dealer evidence remembers a dealer read without a colour choice only from a run that ended usable", () => {
  const plain = hosePlain();
  const unread = { checkedAt: null };
  const checked = (fields) => hoseEvidence({ checked: true, ...fields });
  const stored = ({ choice, choiceBefore = null, noChoiceBefore = null, runStatus }) => [choice, choiceBefore, noChoiceBefore, runStatus];
  const read = checked({ variants: plain, cost: 120 });
  assert.deepEqual(stored(read), [false, null, null, null], "a first read without a choice has nothing to remember yet");

  for (const runStatus of ["ok", "partial"]) {
    const confirmed = { ...read, runStatus };
    assert.deepEqual(stored(checked({ ...unread, previous: confirmed })), [null, null, true, null], `a visit without the dealer view keeps what a run that ended ${runStatus} read`);
    assert.deepEqual(stored(checked({ previous: confirmed })), [null, null, true, null], "and so does a dealer view that left the card out");
    assert.deepEqual(stored(checked({ variants: plain, previous: confirmed })), [false, null, true, null], "a second read carries it whatever its own run ends with");
  }
  for (const runStatus of [null, undefined, "failed", "blocked", "running", "skipped", "OK", true]) {
    const unconfirmed = { ...read, runStatus };
    assert.deepEqual(stored(checked({ ...unread, previous: unconfirmed })), [null, null, null, null], `a read of a run that ended ${runStatus} proves nothing`);
    assert.deepEqual(stored(checked({ variants: plain, previous: unconfirmed })), [false, null, null, null]);
  }

  let guestOnly = null;
  for (const runStatus of ["ok", "partial", "ok"]) guestOnly = { ...checked({ ...unread, previous: guestOnly }), runStatus };
  assert.deepEqual(stored(guestOnly), [null, null, null, "ok"], "any number of confirmed visits without the dealer view prove nothing");
  for (const previous of [null, undefined, "false", [], { choice: false, runStatus: "ok" }, { noChoiceBefore: true }]) {
    assert.equal("noChoiceBefore" in checked({ ...unread, previous }), false, "a stored value that names no card proves nothing");
  }

  let last = { ...read, runStatus: "ok" };
  for (const [visit, runStatus] of [[unread, "ok"], [{}, null], [unread, "failed"], [{ variants: plain }, null], [unread, "blocked"]]) {
    last = { ...checked({ ...visit, previous: last }), runStatus };
  }
  assert.deepEqual(stored(last), [null, null, true, "blocked"], "the memory outlives visits without the dealer view whatever their runs end with");
  assert.deepEqual(Object.keys(last).sort(), [...Object.keys(read), "noChoiceBefore"].sort(), "and nothing else is carried along");
  assert.deepEqual([last.checkedCostKop, last.priceCheckedAt, last.tableCheckedAt, last.priceScope], [null, null, null, "unknown"]);

  const shown = checked({ variants: hoseSwitch(), previous: last });
  assert.deepEqual(stored(shown), [true, null, null, null], "a choice the dealer card shows ends the memory");
  assert.deepEqual(stored(checked({ ...unread, options: [{ name: "Синий", id: "7" }], previous: last })), [true, null, null, null], "and so do listed colours");
  const after = checked({ variants: plain, previous: { ...shown, runStatus: "ok" } });
  assert.deepEqual(stored(after), [false, true, null, null], "the read after it has a choice to lift, not a memory");
  assert.deepEqual(stored(checked({ ...unread, previous: after })), [true, null, null, null], "which an unconfirmed read does not lift");
  assert.deepEqual(stored(checked({ ...unread, previous: { ...after, runStatus: "ok" } })), [null, null, true, null], "and a confirmed one turns into a memory");

  const others = [
    { externalId: "10254" },
    { supplier: { documentId: "other", adapter: "kalyanchik-opt" } },
    { supplier: { documentId: "supplier", adapter: "kalyanchik-retail" } },
  ];
  for (const other of others) {
    for (const previous of [last, { ...read, runStatus: "ok" }]) {
      assert.deepEqual(stored(checked({ ...unread, ...other, previous })), [null, null, null, null], "nothing passes to another card, supplier or adapter");
    }
  }
  assert.deepEqual(stored(hoseEvidence({ ...unread, previous: last })), [null, null, null, null], "a visit that did not check the item keeps no memory");
  assert.deepEqual(stored(hoseEvidence({ ...unread, previous: { ...read, runStatus: "ok" } })), [null, null, null, null]);

  const storm = { documentId: "supplier", adapter: "stormhookah" };
  const stormCheck = { ...hoseEvidence({ supplier: storm, checked: true, cost: 120 }), choice: false, runStatus: "ok" };
  assert.equal("noChoiceBefore" in hoseEvidence({ supplier: storm, checked: true, ...unread, previous: stormCheck }), false, "a supplier without colour cards has nothing to remember");
});

test("dealer evidence carries no read without a colour choice from a check whose run date cannot be read", () => {
  const plain = hosePlain();
  const unread = { checkedAt: null };
  const checked = (fields) => hoseEvidence({ checked: true, ...fields });
  const stored = ({ choice, choiceBefore = null, noChoiceBefore = null }) => [choice, choiceBefore, noChoiceBefore];
  const read = { ...checked({ variants: plain, cost: 120 }), runStatus: "ok" };
  const remembered = { ...checked({ ...unread, previous: read }), runStatus: "ok" };
  assert.deepEqual([stored(read), stored(remembered)], [[false, null, null], [null, null, true]]);

  for (const runAt of [null, undefined, "", "not-a-date", 1670000000000, new Date("2026-12-27T03:00:00.000Z"), {}, true]) {
    for (const proof of [read, remembered]) {
      const previous = { ...proof, runAt };
      for (const visit of [unread, {}]) {
        assert.deepEqual(stored(checked({ ...visit, previous })), [null, null, null], `a check dated ${String(runAt)} proves nothing to the visit after it`);
      }
      assert.deepEqual(stored(checked({ variants: plain, previous })), [false, null, null], "and a read after it starts from nothing");
    }
  }
  assert.deepEqual(stored(checked({ ...unread, previous: { ...remembered, runStatus: "failed" } })), [null, null, true], "a dated memory outlives a failed run");

  const known = { ...checked({ variants: hoseSwitch(), cost: 120 }), runStatus: "ok" };
  for (const runAt of [null, "not-a-date", 1670000000000]) {
    assert.deepEqual(stored(checked({ ...unread, previous: { ...known, runAt } })), [true, null, null], "a known choice is kept whatever the date of its check");
    assert.deepEqual(stored(checked({ variants: plain, previous: { ...known, runAt } })), [false, true, null]);
  }
});

test("dealer evidence takes a shown colour choice and nothing else from a card that was not read whole", () => {
  const plain = hosePlain();
  const checked = (fields) => hoseEvidence({ checked: true, ...fields });
  const stored = ({ choice, choiceBefore = null, noChoiceBefore = null }) => [choice, choiceBefore, noChoiceBefore];
  const read = ({ checkedCostKop, priceScope, tableCheckedAt, colors }) => [checkedCostKop, priceScope, tableCheckedAt, colors];
  const none = [null, "unknown", null, []];

  const seen = checked({ parts: hoseSwitch() });
  assert.deepEqual([stored(seen), read(seen)], [[true, null, null], none], "a choice the part of a card showed is a choice, with no table or price");
  assert.deepEqual(stored(checked({})), [null, null, null], "a part without a choice says nothing");

  const plainBefore = { ...checked({ variants: plain, cost: 120 }), runStatus: "ok" };
  const remembered = { ...checked({ checkedAt: null, previous: plainBefore }), runStatus: "ok" };
  for (const previous of [plainBefore, remembered]) {
    assert.deepEqual(stored(checked({ previous })), [null, null, true], "a part without a choice keeps what a whole read proved before");
    assert.deepEqual(stored(checked({ parts: hoseSwitch(), previous })), [true, null, null], "a choice on a part ends that memory");
  }
  const known = { ...checked({ variants: hoseSwitch(), cost: 120 }), runStatus: "ok" };
  assert.deepEqual(stored(checked({ previous: known })), [true, null, null], "a part without a choice takes no known choice back");

  const both = checked({ variants: plain, cost: 120, parts: hoseSwitch(), previous: plainBefore });
  assert.deepEqual(stored(both), [true, null, null], "a choice on a part stands beside a whole card without one");
  assert.deepEqual([both.checkedCostKop, both.priceScope], [12000, "card"], "and the price of that whole card is then a card price");
  assert.deepEqual(stored(checked({ variants: plain, cost: 120 })), [false, null, null]);

  const storm = { documentId: "supplier", adapter: "stormhookah" };
  assert.equal(hoseEvidence({ supplier: storm, checked: true, parts: hoseSwitch(), cost: 120 }).choice, null, "a supplier without colour cards has no choice to see");
});

test("dealer evidence lets a card that was not read whole dispute the SKU and the price of a whole card", () => {
  const tableOf = (sku, note = "") => hoseVariants(`<div class="opt-cat"><span class="prod-price__opt">РРЦ: 999 грн <span class="opt-price--close">Ваша цена: 120 грн</span>
    <div class="options-category">${note}<table><tr><th>Цвет</th><th>Артикул</th></tr><tr><td>Синий</td><td>${sku}</td></tr></table></div></span></div>`);
  const surcharge = "<span>Доплата +20 грн</span>";
  const options = [{ id: "7", name: "Синий" }];
  const checked = (fields) => hoseEvidence({ checked: true, cost: 120, options, ...fields });
  const read = ({ checkedCostKop, priceScope, tableCheckedAt, colors, choice }) =>
    [checkedCostKop, priceScope, tableCheckedAt !== null, colors.map(({ colorSku, skuStatus }) => [colorSku, skuStatus]), choice];
  const whole = tableOf("817");
  const verified = [12000, "card", true, [["817", "verified"]], true];

  assert.deepEqual(read(checked({ variants: whole })), verified);
  for (const parts of [null, [], tableOf("817"), [...tableOf("817"), ...tableOf("817")]]) {
    assert.deepEqual(checked({ variants: whole, parts }), checked({ variants: whole }), "a part that shows the same leaves the whole card as it is");
  }
  assert.deepEqual(read(checked({ variants: whole, parts: tableOf("817", surcharge) })), [12000, "variantRequired", true, [["817", "verified"]], true], "a surcharge on a part takes the card price out of the sums, not the SKU");
  assert.deepEqual(read(checked({ variants: whole, parts: tableOf("818") })), [12000, "card", true, [[null, "review"]], true], "another SKU on a part sends the SKU to a check, not the price");
  assert.deepEqual(read(checked({ variants: whole, parts: tableOf("818", surcharge) })), [12000, "variantRequired", true, [[null, "review"]], true]);
  assert.deepEqual(read(checked({ variants: tableOf("817", surcharge), parts: tableOf("817") })), [12000, "variantRequired", true, [["817", "verified"]], true], "a part without a price sign takes none off the whole card");

  const unlabelled = [12000, "card", true, [[null, "missing"]], true];
  assert.deepEqual(read(checked({ variants: tableOf("") })), unlabelled);
  assert.deepEqual(read(checked({ variants: tableOf(""), parts: tableOf("817") })), unlabelled, "a part fills no SKU the whole card lacks");

  const alone = [null, "unknown", false, [[null, "review"]], true];
  assert.deepEqual(read(checked({ cost: null })), alone);
  for (const parts of [tableOf("817"), tableOf("818", surcharge)]) {
    assert.deepEqual(read(checked({ cost: null, parts })), alone, "parts alone give no SKU, no table check and no price scope");
  }
  assert.deepEqual(read(checked({ variants: hosePlain(), options: [], parts: hosePlain() })), [12000, "variant", true, [], false], "a part without a choice leaves a whole plain card plain");
  assert.deepEqual(read(checked({ variants: hosePlain(), options: [], parts: tableOf("817") })), [12000, "card", true, [], true], "and a part with one adds the choice, never its colours");

  const storm = { documentId: "supplier", adapter: "stormhookah" };
  assert.deepEqual(read(hoseEvidence({ supplier: storm, checked: true, cost: 120, parts: tableOf("818", surcharge) })), [12000, "variant", false, [], null], "a supplier without colour cards has no parts to hear");
});

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

// The release of a run on a real SQLite database; a row given as a function gets the mark of the run that holds the supplier.
// `fullRunId` is the ID the supplier row holds at the start, `refuseItems` makes the database refuse every write of a card.
const sqliteRelease = async (
  adapter,
  {
    rows = [],
    breakItems = false,
    refuseItems = false,
    statusFails = false,
    client = "sqlite",
    full = false,
    status = "ok",
    lost = false,
    fullRunId = null,
  } = {}
) => {
  const db = require("knex")({ client: "better-sqlite3", connection: { filename: ":memory:" }, useNullAsDefault: true });
  const supplier = { id: 1, documentId: `confirm-${adapter}`, adapter };
  const writes = [];
  const writtenIds = [];
  let storedId = fullRunId;
  const errors = [];
  const statements = [];
  let transactions = 0;
  try {
    await db.schema.createTable("items", (table) => {
      table.integer("id");
      table.text("dealer_evidence");
    });
    await db.schema.createTable("items_supplier_lnk", (table) => {
      table.integer("item_id");
      table.integer("supplier_id");
    });
    const insertRows = async (runOwner) => {
      for (const [id, supplierId, check] of rows) {
        const evidence = typeof check === "function" ? check(runOwner) : check;
        const stored = evidence === null || typeof evidence === "string" ? evidence : JSON.stringify(evidence);
        await db("items").insert({ id, dealer_evidence: stored });
        await db("items_supplier_lnk").insert({ item_id: id, supplier_id: supplierId });
      }
    };
    if (breakItems) await db.schema.renameTable("items", "items_gone");
    if (refuseItems) await db.raw("create trigger refuse_items before update on items begin select raise(abort, 'refused'); end");
    db.on("query", ({ sql }) => /^update/i.test(sql) && statements.push(sql));
    const strapi = {
      log: { error: (message) => errors.push(message) },
      db: {
        dialect: { client },
        metadata: {
          get: () => ({
            tableName: "items",
            attributes: {
              dealerEvidence: { columnName: "dealer_evidence" },
              supplier: { joinTable: { name: "items_supplier_lnk", joinColumn: { name: "item_id" }, inverseJoinColumn: { name: "supplier_id" } } },
            },
          }),
        },
        transaction: (work) => {
          transactions += 1;
          return db.transaction((trx) => work({ trx }));
        },
        query: () => ({
          updateMany: async ({ data }) => {
            writes.push(data.lastRunStatus);
            writtenIds.push(data.dealerFullRunId ?? null);
            if (statusFails && data.lastRunStatus !== "running") throw new Error("database went away");
            if (lost && data.lastRunStatus !== "running") return { count: 0 };
            if (Object.hasOwn(data, "dealerFullRunId")) storedId = data.dealerFullRunId;
            return { count: 1 };
          },
          findOne: async () => ({ dealerFullRunId: storedId }),
        }),
      },
    };
    const startedAt = new Date("2026-12-27T03:00:00.000Z");
    let runOwner = null;
    const outcome = await withSupplierLock({ strapi, supplier, startedAt, full }, async (ownership) => {
      runOwner = ownership.token;
      await insertRows(runOwner);
      return { status };
    });
    assert.deepEqual(outcome, { locked: true, value: { status } });
    const stored = breakItems ? [] : await db("items").select("id", "dealer_evidence").orderBy("id");
    const checks = stored.map((row) => [row.id, row.dealer_evidence === null ? null : JSON.parse(row.dealer_evidence)]);
    const statuses = Object.fromEntries(checks.map(([id, check]) => [id, check === null ? null : check.runStatus]));
    const marked = checks.filter(([, check]) => check !== null && Object.hasOwn(check, "runOwner")).map(([id]) => id);
    return {
      writes,
      writtenIds,
      fullRunId: storedId,
      errors,
      statements,
      transactions,
      statuses,
      marked,
      checks: Object.fromEntries(checks),
      supplier,
      runOwner,
      runAt: startedAt.toISOString(),
    };
  } finally {
    await db.destroy();
  }
};

test("dealer evidence of a run is confirmed in one statement on SQLite", async () => {
  const runAt = "2026-12-27T03:00:00.000Z";
  const check = (fields = {}) => (runOwner) =>
    ({ supplierDocumentId: "confirm-kalyanchik-opt", adapter: "kalyanchik-opt", externalId: "1", runAt, colors: [], runOwner, runStatus: null, ...fields });
  const rows = [
    [1, 1, check()],
    [2, 1, check({ externalId: "2" })],
    [3, 1, check({ runAt: "2026-12-26T03:00:00.000Z" })],
    [4, 2, check()],
    [5, 1, check({ supplierDocumentId: "another" })],
    [6, 1, null],
    [7, 1, check({ runOwner: "another run of the same time" })],
    [8, 1, check({ runOwner: undefined })],
  ];
  const { statuses, marked, statements, errors, writes, transactions } = await sqliteRelease("kalyanchik-opt", { rows });

  assert.deepEqual(statuses, { 1: "ok", 2: "ok", 3: null, 4: null, 5: null, 6: null, 7: null, 8: null });
  assert.deepEqual(marked, [3, 4, 5, 7], "a confirmed check no longer names a run, any other keeps its mark");
  assert.deepEqual([statements.length, errors, writes, transactions], [1, [], ["running", "ok"], 1], "every card of the run in one statement");
  assert.match(statements[0], /json_set/);
});

test("a usable full run of a dealer supplier stores a new full-run ID and puts it only on the checks it confirms", async () => {
  const runAt = "2026-12-27T03:00:00.000Z";
  const before = "11111111-1111-4111-8111-111111111111";
  const named = { supplierDocumentId: "confirm-kalyanchik-opt", adapter: "kalyanchik-opt", externalId: "1", runAt, colors: [] };
  const check = (fields = {}) => (runOwner) => ({ ...named, runOwner, runStatus: null, ...fields });
  const earlier = { ...named, runAt: "2026-12-20T03:00:00.000Z", runStatus: "ok", checkedCostKop: 13000, fullRunId: before };
  const sameTime = { ...named, runStatus: "partial", fullRunId: before };
  const unfinished = { ...named, runStatus: null, fullRunId: before };
  const rows = [
    [1, 1, check({ fullRunId: before })],
    [2, 1, earlier],
    [3, 1, sameTime],
    [4, 1, null],
    [5, 1, "null"],
    [6, 1, check({ runOwner: "another run of the same time", fullRunId: before })],
    [7, 1, unfinished],
    [8, 1, check()],
    [9, 1, "[]"],
    [10, 2, earlier],
    [11, 2, null],
  ];
  const untouched = {
    2: earlier,
    3: sameTime,
    4: null,
    5: null,
    6: { ...named, runOwner: "another run of the same time", runStatus: null, fullRunId: before },
    7: unfinished,
    9: [],
    10: earlier,
    11: null,
  };
  const unconfirmed = (run) => ({
    ...untouched,
    1: { ...named, runOwner: run.runOwner, runStatus: null, fullRunId: before },
    8: { ...named, runOwner: run.runOwner, runStatus: null },
  });
  const confirmed = (runStatus, fullRunId) => {
    const stamp = fullRunId === null ? {} : { fullRunId };
    return { ...untouched, 1: { ...named, runStatus, ...stamp }, 8: { ...named, runStatus, ...stamp } };
  };

  const full = await sqliteRelease("kalyanchik-opt", { rows, full: true, fullRunId: before });
  assert.match(full.fullRunId, UUID);
  assert.ok(full.fullRunId !== before && full.fullRunId !== full.runOwner, "the ID is new and is not the mark of the run");
  assert.deepEqual(full.checks, confirmed("ok", full.fullRunId), "no card the run did not check is rewritten");
  assert.deepEqual(
    [full.statements.length, full.errors, full.writes, full.writtenIds, full.transactions],
    [1, [], ["running", "ok"], [null, full.fullRunId], 1],
    "the status write carries the ID, one statement confirms"
  );

  const partial = await sqliteRelease("kalyanchik-opt", { rows, full: true, status: "partial", fullRunId: before });
  assert.match(partial.fullRunId, UUID);
  assert.notEqual(partial.fullRunId, full.fullRunId);
  assert.deepEqual([partial.checks, partial.writtenIds], [confirmed("partial", partial.fullRunId), [null, partial.fullRunId]]);

  const first = await sqliteRelease("kalyanchik-opt", { rows, full: true });
  assert.match(first.fullRunId, UUID);
  assert.deepEqual(first.checks, confirmed("ok", first.fullRunId), "the first full run that stores an ID");

  const selective = await sqliteRelease("kalyanchik-opt", { rows, fullRunId: before });
  assert.deepEqual(
    [selective.checks, selective.writtenIds, selective.fullRunId, selective.statements.length],
    [confirmed("ok", before), [null, null], before, 1],
    "a run of some watches takes the ID the supplier holds and leaves it"
  );

  const legacy = await sqliteRelease("kalyanchik-opt", { rows });
  assert.deepEqual([legacy.checks, legacy.writtenIds, legacy.fullRunId], [confirmed("ok", null), [null, null], null], "without a stored ID a confirmed check carries none");

  const refused = await sqliteRelease("kalyanchik-opt", { rows, full: true, fullRunId: before, refuseItems: true });
  assert.match(refused.fullRunId, UUID);
  assert.notEqual(refused.fullRunId, before);
  assert.deepEqual(
    [refused.writes, refused.writtenIds, refused.transactions],
    [["running", "ok", "ok"], [null, refused.fullRunId, refused.fullRunId], 1],
    "the status saved alone carries the same new ID"
  );
  assert.deepEqual(refused.checks, unconfirmed(refused), "no check carries the ID of a run that could not confirm");
  assert.deepEqual(refused.errors, ["Supplier watch: the dealer checks of confirm-kalyanchik-opt were not confirmed: the write to the database failed (SQLITE_CONSTRAINT_TRIGGER)"]);

  const refusedSelective = await sqliteRelease("kalyanchik-opt", { rows, fullRunId: before, refuseItems: true });
  assert.deepEqual(
    [refusedSelective.checks, refusedSelective.writes, refusedSelective.writtenIds, refusedSelective.fullRunId],
    [unconfirmed(refusedSelective), ["running", "ok", "ok"], [null, null, null], before]
  );

  for (const status of ["failed", "blocked"]) {
    const unusable = await sqliteRelease("kalyanchik-opt", { rows, full: true, status, fullRunId: before });
    assert.deepEqual(unusable.checks, unconfirmed(unusable), status);
    assert.deepEqual([unusable.statements, unusable.transactions, unusable.writtenIds, unusable.fullRunId], [[], 0, [null, null], before], status);
  }

  const lost = await sqliteRelease("kalyanchik-opt", { rows, full: true, lost: true, fullRunId: before });
  assert.deepEqual(lost.checks, unconfirmed(lost), "a run that lost the supplier confirms nothing");
  assert.deepEqual([lost.statements, lost.errors, lost.fullRunId], [[], [], before], "and the supplier keeps its ID");

  const retail = await sqliteRelease("kalyanchik-retail", { rows: rows.slice(1), full: true, fullRunId: before });
  assert.deepEqual(
    [retail.checks[2], retail.checks[4], retail.statements, retail.writtenIds, retail.fullRunId],
    [earlier, null, [], [null, null], before],
    "a supplier without dealer checks stores no ID"
  );
});

test("dealer evidence that cannot be confirmed leaves the run status saved", async () => {
  const failed = await sqliteRelease("kalyanchik-opt", { breakItems: true });
  assert.deepEqual(failed.writes, ["running", "ok", "ok"], "the status is written again outside the failed transaction");
  assert.deepEqual(failed.errors, ["Supplier watch: the dealer checks of confirm-kalyanchik-opt were not confirmed: the write to the database failed (SQLITE_ERROR)"]);
  assert.match(failed.runOwner, /^[0-9a-f-]{36}$/, "the refused statement named the run, the log does not");

  const confirmed = await sqliteRelease("stormhookah");
  assert.deepEqual([confirmed.writes, confirmed.errors, confirmed.transactions], [["running", "ok"], [], 1]);

  const unsaved = await sqliteRelease("kalyanchik-opt", { statusFails: true });
  assert.deepEqual(unsaved.writes, ["running", "ok"], "a status that could not be written is not written twice");
  assert.equal(unsaved.errors.length, 1);
  assert.match(unsaved.errors[0], /run status of confirm-kalyanchik-opt was not saved: database went away/);

  const retail = await sqliteRelease("kalyanchik-retail", { breakItems: true });
  assert.deepEqual([retail.writes, retail.errors, retail.transactions], [["running", "ok"], [], 0], "a supplier without dealer checks has none to confirm");

  const runAt = "2026-12-27T03:00:00.000Z";
  const row = [1, 1, { supplierDocumentId: "confirm-kalyanchik-opt", adapter: "kalyanchik-opt", externalId: "1", runAt, runStatus: null }];
  const unsupported = await sqliteRelease("kalyanchik-opt", { rows: [row], client: "mysql" });
  assert.deepEqual([unsupported.writes, unsupported.statuses], [["running", "ok", "ok"], { 1: null }], "an unknown database confirms nothing and keeps the status");
  assert.match(unsupported.errors[0], /dealer checks of confirm-kalyanchik-opt were not confirmed/);
});

describe("supplier crawl on Strapi", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let fixtures;
  let clock = Date.parse("2026-12-01T03:00:00.000Z");
  let sequence = 0;
  const now = () => new Date(clock);
  const nextDay = () => {
    clock += 24 * 60 * 60 * 1000;
  };

  before(async () => {
    app = await startStrapi({ name: "supplier_watch_crawl" });
    strapi = app.strapi;
    fixtures = createOrderFixtures(strapi);
    await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).create({
      data: { bannedBrands: ["Hi-tech", "Amy"], bannedCategoryUrls: [`${BASE}listing-banned/`] },
    });
  });

  after(() => app?.stop());

  const setup = async ({ watches = [{}], adapter = "kalyanchik-opt" } = {}) => {
    sequence += 1;
    const supplier = await strapi.documents(SUPPLIER_UID).create({
      data: { name: `Supplier ${sequence}`, baseUrl: BASE, adapter, enabled: true },
    });
    const created = [];
    for (const [index, fields] of watches.entries()) {
      created.push(
        await strapi.documents(SUPPLIER_WATCH_UID).create({
          data: {
            supplier: supplier.documentId,
            title: `Watch ${sequence}.${index}`,
            listingUrl: `${BASE}listing-${sequence}-${index}/`,
            ...fields,
          },
        })
      );
    }
    return { supplier, watches: created, path: (index = 0) => `listing-${sequence}-${index}/` };
  };

  const crawl = (supplier, site, options = {}) => {
    nextDay();
    return crawlSupplier({ strapi, supplier: supplier.documentId, fetchText: site.fetchText, adapter: fakeAdapter, now, ...options });
  };

  const itemRows = (supplier) =>
    strapi.db.query(SUPPLIER_ITEM_UID).findMany({
      where: { supplier: { documentId: supplier.documentId } },
      populate: { watch: { select: ["documentId"] } },
      orderBy: { externalId: "asc" },
    });

  const itemOf = async (supplier, externalId) => (await itemRows(supplier)).find((row) => row.externalId === externalId);

  const withoutSeenAt = (rows) => rows.map(({ lastSeenAt, lastPageAt, ...row }) => row);

  const linkProduct = async (supplier, externalId, { supplierOption = null } = {}) => {
    const item = await itemOf(supplier, externalId);
    const product = await fixtures.createProduct({ name: `Linked ${externalId} ${sequence}`, ruName: `Связан ${externalId}` });
    await strapi.documents(SUPPLIER_LINK_UID).create({ data: { product: product.documentId, supplierItem: item.documentId, supplierOption } });
    return product;
  };

  const ids = (list) => list.map((item) => item.externalId).sort();
  const watchResult = (result, index = 0) => result.watches[index];

  test("the first run walks every listing page, stores the items and resolves listing cards without an id", async () => {
    const { supplier, watches, path } = await setup();
    const site = createSite();
    site.product("101");
    site.product("102", { price: 1200, options: [{ name: "Червоний", id: "1" }] });
    site.product("103", { slug: "kalyan-hornet-flash", name: "Кальян Hornet Flash" });
    site.product("104", { name: "Кальян Hi Tech Square", brand: "HiTech" });
    site.product("105", { name: "Кальян AMY Deluxe", brand: "AMY Deluxe", inStock: false });
    site.listing(path(), ["101", "102", "103", "104", "105"]);

    const result = await crawl(supplier, site);

    assert.equal(result.status, "ok");
    assert.equal(result.supplier.documentId, supplier.documentId);
    const run = watchResult(result);
    assert.equal(run.status, "ok");
    assert.equal(run.reason, null);
    assert.equal(run.watch.documentId, watches[0].documentId);
    assert.deepEqual(site.listingRequests(), [site.pageUrl(path(), 1), site.pageUrl(path(), 2)]);
    assert.equal(site.productRequests().length, 5);
    assert.deepEqual(run.counts, {
      listed: 5,
      listingPages: 2,
      productPages: 5,
      productPageErrors: 0,
      costPricesRead: 0,
      created: 5,
      updated: 0,
      unchanged: 0,
      missed: 0,
      gone: 0,
      writeErrors: 0,
    });
    assert.deepEqual(ids(run.newItems), ["101", "102", "103"]);
    assert.deepEqual(ids(run.ignoredItems), ["104", "105"]);
    assert.deepEqual(
      run.ignoredItems.map((item) => item.reasons),
      [[{ code: "banned-brand", value: "Hi-tech" }], [{ code: "banned-brand", value: "Amy" }]]
    );
    assert.deepEqual(run.changedItems, []);
    assert.deepEqual(run.goneItems, []);
    assert.deepEqual(run.errors, []);

    const rows = await itemRows(supplier);
    assert.deepEqual(
      rows.map((row) => [row.externalId, row.state, row.url]),
      [
        ["101", "new", `${BASE}101_item/`],
        ["102", "new", `${BASE}102_item/`],
        ["103", "new", `${BASE}kalyan-hornet-flash/`],
        ["104", "ignored", `${BASE}104_item/`],
        ["105", "ignored", `${BASE}105_item/`],
      ]
    );
    const red = rows.find((row) => row.externalId === "102");
    assert.equal(Number(red.price), 1200);
    assert.equal(red.inStock, true);
    assert.deepEqual(red.options, [{ name: "Червоний", id: "1" }]);
    assert.equal(red.brand, "Hornet");
    assert.equal(red.model, "M102");
    assert.equal(red.missedRuns, 0);
    assert.equal(red.watch.documentId, watches[0].documentId);
    assert.equal(new Date(red.firstSeenAt).getTime(), clock);
    assert.equal(new Date(red.lastSeenAt).getTime(), clock);
  });

  test("re-running with no supplier changes writes no item data and skips product pages of unlinked items", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["201", "202", "203"]) site.product(id);
    site.product("204", { slug: "kalyan-no-id" });
    site.listing(path(), ["201", "202", "203", "204"]);
    await crawl(supplier, site);
    await linkProduct(supplier, "202");
    const linking = watchResult(await crawl(supplier, site));
    assert.equal(linking.counts.updated, 1, "the newly linked item changes state once");
    assert.equal((await itemOf(supplier, "202")).state, "linked");
    const before = await itemRows(supplier);

    for (let rerun = 0; rerun < 2; rerun += 1) {
      site.clearRequests();
      const run = watchResult(await crawl(supplier, site));

      assert.equal(run.status, "ok");
      assert.deepEqual(site.productRequests(), [`${BASE}202_item/`], "only the linked item page is opened");
      for (const list of ["newItems", "changedItems", "ignoredItems", "returnedItems", "missedItems", "goneItems", "errors"]) {
        assert.deepEqual(run[list], [], list);
      }
      assert.equal(run.counts.created, 0);
      assert.equal(run.counts.updated, 0);
      assert.equal(run.counts.unchanged, 4);
      assert.deepEqual(ids(run.linkedItems), ["202"]);
      assert.equal(run.linkedItems[0].linkedProducts.length, 1);

      const after = await itemRows(supplier);
      assert.deepEqual(withoutSeenAt(after), withoutSeenAt(before), "only lastSeenAt and lastPageAt move");
      for (const row of after) assert.equal(new Date(row.lastSeenAt).getTime(), clock, row.externalId);
      const pageReadAt = Object.fromEntries(after.map((row) => [row.externalId, new Date(row.lastPageAt).getTime()]));
      assert.equal(pageReadAt["202"], clock, "the page of the linked item was read in this run");
      assert.ok(pageReadAt["201"] < clock, "an item whose page was not opened keeps its last page time");
    }
  });

  test("price and stock changes of a linked item are stored and reported", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("301", { price: 1500 });
    site.product("302", { price: 800, inStock: true });
    site.product("303", { price: 900 });
    site.listing(path(), ["301", "302", "303"]);
    await crawl(supplier, site);
    await linkProduct(supplier, "301");
    await linkProduct(supplier, "302");

    site.product("301", { price: 1650 });
    site.product("302", { inStock: false });
    site.product("303", { price: 950 });
    const result = await crawl(supplier, site);

    const run = watchResult(result);
    assert.deepEqual(
      run.changedItems.map((item) => [item.externalId, item.changes]),
      [
        ["301", { price: { from: 1500, to: 1650 } }],
        ["302", { inStock: { from: true, to: false } }],
        ["303", { price: { from: 900, to: 950 } }],
      ]
    );
    assert.deepEqual(ids(run.linkedItems), ["301", "302"]);
    const stored = await itemOf(supplier, "301");
    assert.equal(Number(stored.price), 1650);
    assert.equal(stored.state, "linked");
    assert.deepEqual(stored.lastChange.fields, { price: { from: 1500, to: 1650 } });
    assert.deepEqual(stored.lastChange.state, { from: "new", to: "linked" });
    assert.equal((await itemOf(supplier, "302")).inStock, false);
    assert.equal(Number((await itemOf(supplier, "303")).price), 950, "a changed listing price makes an unlinked item reload");
  });

  test("colours that disappear from the product page are stored", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    const red = { name: "Червоний", id: "1" };
    const black = { name: "Чорний", id: "2" };
    site.product("351", { options: [red, black] });
    site.listing(path(), ["351"]);
    await crawl(supplier, site);
    await linkProduct(supplier, "351", { supplierOption: "Червоний" });

    site.product("351", { options: [black] });
    const run = watchResult(await crawl(supplier, site));

    assert.deepEqual(run.changedItems[0].changes, { options: { from: [red, black], to: [black] } });
    assert.deepEqual((await itemOf(supplier, "351")).options, [black]);

    site.product("351", { options: [black, red] });
    const reordered = watchResult(await crawl(supplier, site));
    assert.deepEqual(reordered.changedItems[0].changes.options.to, [black, red]);
    site.product("351", { options: [red, black] });
    assert.deepEqual(watchResult(await crawl(supplier, site)).changedItems, [], "option order alone is not a change");
  });

  test("an item absent once is missed, absent twice is gone, and back again is returned", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["401", "402", "403"]) site.product(id);
    site.listing(path(), ["401", "402", "403"]);
    await crawl(supplier, site);
    await linkProduct(supplier, "402");

    site.listing(path(), ["401", "403"]);
    const once = watchResult(await crawl(supplier, site));
    assert.deepEqual(ids(once.missedItems), ["402"]);
    assert.deepEqual(once.goneItems, []);
    assert.equal(once.counts.missed, 1);
    let stored = await itemOf(supplier, "402");
    assert.equal(stored.missedRuns, 1);
    assert.equal(stored.state, "new");

    const twice = watchResult(await crawl(supplier, site));
    assert.deepEqual(ids(twice.goneItems), ["402"]);
    assert.deepEqual(twice.goneItems[0].linkedProducts.length, 1);
    assert.equal(twice.counts.gone, 1);
    stored = await itemOf(supplier, "402");
    assert.equal(stored.state, "gone");
    assert.equal(stored.missedRuns, 2);
    assert.deepEqual(stored.lastChange.state, { from: "new", to: "gone" });

    const third = watchResult(await crawl(supplier, site));
    assert.deepEqual(third.goneItems, [], "a gone item is reported once");
    assert.equal((await itemOf(supplier, "402")).missedRuns, 2);

    site.listing(path(), ["401", "402", "403"]);
    const back = watchResult(await crawl(supplier, site));
    assert.deepEqual(ids(back.returnedItems), ["402"]);
    stored = await itemOf(supplier, "402");
    assert.equal(stored.state, "linked");
    assert.equal(stored.missedRuns, 0);
  });

  test("an item seen in one run between two absences is not gone", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["451", "452"]) site.product(id);
    site.listing(path(), ["451", "452"]);
    await crawl(supplier, site);
    site.listing(path(), ["451"]);
    await crawl(supplier, site);
    site.listing(path(), ["451", "452"]);
    await crawl(supplier, site);
    assert.equal((await itemOf(supplier, "452")).missedRuns, 0);
    site.listing(path(), ["451"]);
    const run = watchResult(await crawl(supplier, site));
    assert.deepEqual(ids(run.missedItems), ["452"]);
    assert.equal((await itemOf(supplier, "452")).state, "new");
  });

  test("a failed listing page fails the watch and changes nothing for it", async () => {
    const { supplier, path } = await setup({ watches: [{}, {}] });
    const site = createSite();
    for (const id of ["501", "502", "503", "504", "505"]) site.product(id);
    site.product("506");
    site.listing(path(0), ["501", "502", "503", "504", "505"]);
    site.listing(path(1), ["506"]);
    await crawl(supplier, site);
    await crawl(supplier, site);

    site.listing(path(0), ["501", "502", "503", "504"]);
    site.product("501", { price: 9999 });
    site.fail(site.pageUrl(path(0), 2));
    site.product("507");
    site.listing(path(1), ["507"]);
    const before = await itemRows(supplier);
    site.clearRequests();

    const result = await crawl(supplier, site);

    assert.equal(result.status, "partial");
    const failed = watchResult(result, 0);
    assert.equal(failed.status, "failed");
    assert.equal(failed.reason.code, "listing-error");
    assert.equal(failed.reason.url, site.pageUrl(path(0), 2));
    assert.equal(failed.reason.status, 500);
    assert.deepEqual(failed.newItems, []);
    assert.deepEqual(failed.missedItems, []);
    assert.equal(failed.counts.created, 0);
    assert.ok(!site.productRequests().includes(`${BASE}501_item/`), "no product page is opened for a failed watch");

    const ok = watchResult(result, 1);
    assert.equal(ok.status, "ok");
    assert.deepEqual(ids(ok.newItems), ["507"]);
    assert.deepEqual(ok.missedItems, [], "a failed watch means no misses for any watch of the supplier");
    assert.equal(result.missesCounted, false);

    const after = await itemRows(supplier);
    const untouched = (rows) => rows.filter((row) => !["506", "507"].includes(row.externalId));
    assert.equal((await itemOf(supplier, "506")).missedRuns, 0);
    assert.deepEqual(untouched(after), untouched(before), "items of the failed watch keep every field, lastSeenAt included");

    site.heal(site.pageUrl(path(0), 2));
    const allFailed = await crawl(supplier, { ...site, fetchText: async (url) => { throw new HttpError("HTTP 503", { url, status: 503 }); } });
    assert.equal(allFailed.status, "failed");
    assert.ok(allFailed.watches.every((run) => run.status === "failed"));
  });

  test("an item listed by two watches is missed only when no watch of the run lists it", async () => {
    const { supplier, watches, path } = await setup({ watches: [{}, {}] });
    const site = createSite();
    for (const id of ["551", "552", "553"]) site.product(id);
    site.listing(path(0), ["551", "552"]);
    site.listing(path(1), ["552", "553"]);
    const first = await crawl(supplier, site);
    assert.deepEqual(ids(watchResult(first, 0).newItems), ["551", "552"]);
    assert.deepEqual(ids(watchResult(first, 1).newItems), ["553"]);
    assert.equal((await itemOf(supplier, "552")).watch.documentId, watches[0].documentId);

    site.listing(path(0), ["551", "553"]);
    for (let run = 0; run < 2; run += 1) {
      const result = await crawl(supplier, site);
      assert.ok(result.watches.every((watch) => watch.missedItems.length === 0 && watch.goneItems.length === 0));
    }
    assert.equal((await itemOf(supplier, "552")).state, "new");

    await strapi.documents(SUPPLIER_WATCH_UID).update({ documentId: watches[0].documentId, data: { enabled: false } });
    site.listing(path(1), ["551", "552", "553"]);
    const reassigned = await crawl(supplier, site);
    assert.equal(reassigned.watches.length, 1);
    assert.equal((await itemOf(supplier, "551")).watch.documentId, watches[1].documentId, "items of a disabled watch move to the watch that lists them");
  });

  test("a listing that shrank below half of the previous run fails the watch", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    const all = ["601", "602", "603", "604", "605", "606"];
    for (const id of all) site.product(id);
    site.listing(path(), all);
    await crawl(supplier, site);
    const before = await itemRows(supplier);

    site.listing(path(), ["601", "602"]);
    const shrunk = watchResult(await crawl(supplier, site));
    assert.equal(shrunk.status, "failed");
    assert.equal(shrunk.reason.code, "listing-shrank");
    assert.match(shrunk.reason.message, /2 items, the previous successful run saw 6/);
    assert.deepEqual(await itemRows(supplier), before);

    site.listing(path(), ["601", "602", "603"]);
    const half = watchResult(await crawl(supplier, site));
    assert.equal(half.status, "ok", "exactly half is still a successful run");
    assert.deepEqual(ids(half.missedItems), ["604", "605", "606"]);
  });

  test("a page after the last listing page is never requested and an empty listing fails", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["651", "652", "653"]) site.product(id);
    site.listing(path(), ["651", "652", "653"]);
    await crawl(supplier, site);
    assert.deepEqual(site.listingRequests(), [site.pageUrl(path(), 1)]);

    site.listing(path(), []);
    const empty = watchResult(await crawl(supplier, site));
    assert.equal(empty.status, "failed");
    assert.equal(empty.reason.code, "listing-error");
    assert.match(empty.reason.message, /no product cards/);
  });

  test("a failed product page keeps the stored data of the item", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("701", { price: 1500, options: [{ name: "Чорний", id: "2" }] });
    site.product("702", { slug: "new-without-id" });
    site.listing(path(), ["701"]);
    await crawl(supplier, site);
    await linkProduct(supplier, "701");

    site.product("701", { price: 1700, inStock: false });
    site.fail(`${BASE}701_item/`);
    site.listing(path(), ["701", "702"]);
    site.fail(`${BASE}new-without-id/`, 404);
    const run = watchResult(await crawl(supplier, site));

    assert.equal(run.status, "ok");
    assert.equal(run.counts.productPageErrors, 2);
    assert.deepEqual(
      run.errors.map(({ code, url, externalId, status }) => [code, url, externalId, status]),
      [
        ["product-page", `${BASE}701_item/`, "701", 500],
        ["product-page", `${BASE}new-without-id/`, null, 404],
      ]
    );
    assert.deepEqual(run.changedItems, []);
    const after = await itemOf(supplier, "701");
    assert.equal(Number(after.price), 1500);
    assert.equal(after.inStock, true);
    assert.deepEqual(after.options, [{ name: "Чорний", id: "2" }]);
    assert.equal(after.missedRuns, 0);
    assert.equal(new Date(after.lastSeenAt).getTime(), clock);
    assert.equal(after.state, "linked");
    assert.deepEqual(
      run.linkedItems.map((item) => [item.externalId, item.stale]),
      [["701", true]]
    );
    assert.equal(after.lastPageError.status, 500);
    assert.equal((await itemRows(supplier)).length, 1, "an item without a resolvable id is not stored");

    site.heal(`${BASE}701_item/`);
    const healed = watchResult(await crawl(supplier, site));
    assert.deepEqual(healed.linkedItems.map((item) => [item.externalId, item.stale]), [["701", false]]);
    assert.equal((await itemOf(supplier, "701")).lastPageError, null);
  });

  test("a listing card without an id that resolves to a known item updates its URL", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("801");
    site.listing(path(), ["801"]);
    await crawl(supplier, site);

    site.product("801", { slug: "kalyan-renamed" });
    const run = watchResult(await crawl(supplier, site));

    assert.equal(run.counts.created, 0);
    assert.deepEqual(run.changedItems[0].changes, { url: { from: `${BASE}801_item/`, to: `${BASE}kalyan-renamed/` } });
    const rows = await itemRows(supplier);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].url, `${BASE}kalyan-renamed/`);

    site.clearRequests();
    await crawl(supplier, site);
    assert.deepEqual(site.productRequests(), [], "the stored URL now matches the card without an id");
  });

  test("eligibility follows the watch rules and is re-checked for rule-ignored items only", async () => {
    const { supplier, watches, path } = await setup({ watches: [{ requireInStock: true, excludeBrands: ["Tiaga"] }] });
    const site = createSite();
    site.product("901", { inStock: false });
    site.product("902", { name: "Чаша Tiaga", brand: "TIAGA" });
    site.product("903");
    site.listing(path(), ["901", "902", "903"]);
    const first = watchResult(await crawl(supplier, site));
    assert.deepEqual(ids(first.newItems), ["903"]);
    assert.deepEqual(
      first.ignoredItems.map((item) => [item.externalId, item.reasons.map((reason) => reason.code)]),
      [
        ["901", ["out-of-stock"]],
        ["902", ["brand-excluded"]],
      ]
    );

    const manual = await itemOf(supplier, "903");
    await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: manual.documentId, data: { state: "ignored", lastChange: null } });

    site.product("901", { inStock: true });
    await strapi.documents(SUPPLIER_WATCH_UID).update({ documentId: watches[0].documentId, data: { excludeBrands: [] } });
    const second = watchResult(await crawl(supplier, site));
    assert.deepEqual(ids(second.newItems), ["901", "902"]);
    assert.deepEqual(second.ignoredItems, []);
    assert.equal((await itemOf(supplier, "903")).state, "ignored", "an item ignored by a person stays ignored");
  });

  test("an in-stock-only brand from the settings is ignored while out of stock", async () => {
    const settings = await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst();
    await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).update({
      documentId: settings.documentId,
      data: { inStockOnlyBrands: ["Yahya"] },
    });
    try {
      const { supplier, path } = await setup();
      const site = createSite();
      site.product("951", { name: "Кальян Yahya Mini", brand: "YAHYA", inStock: false });
      site.product("952", { name: "Кальян Yahya Maxi", brand: "YAHYA" });
      site.product("953", { inStock: false });
      site.listing(path(), ["951", "952", "953"]);
      const first = watchResult(await crawl(supplier, site));
      assert.deepEqual(ids(first.newItems), ["952", "953"]);
      assert.deepEqual(
        first.ignoredItems.map((item) => [item.externalId, item.reasons]),
        [["951", [{ code: "brand-in-stock-only", value: "Yahya" }]]]
      );

      site.product("951", { inStock: true });
      const second = watchResult(await crawl(supplier, site));
      assert.deepEqual(ids(second.newItems), ["951"]);
    } finally {
      await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).update({
        documentId: settings.documentId,
        data: { inStockOnlyBrands: null },
      });
    }
  });

  test("the real adapter resolves a card without an id from its product page", async () => {
    const { supplier } = await setup({
      watches: [{ listingUrl: "https://opt.kalyanchik.ua/kaljany/kalny-hornet/" }],
    });
    const listingUrl = "https://opt.kalyanchik.ua/kaljany/kalny-hornet/";
    const ecoUrl = "https://opt.kalyanchik.ua/10238_kalyan_hornet_eco_01/";
    const flashUrl = "https://opt.kalyanchik.ua/kalyan-hornet-flash/";
    const eco = fixture("product-no-options.html");
    const flash = eco
      .replaceAll("10238_kalyan_hornet_eco_01/", "kalyan-hornet-flash/")
      .replace('name="product_id" value="10238"', 'name="product_id" value="10243"')
      .replaceAll("Кальян Hornet ECO 01 оптом - 21653", "Кальян Hornet Flash оптом - 21656")
      .replace("<span>1500 грн </span>", "<span>2100 грн </span>");
    const pages = new Map([
      [listingUrl, fixture("listing-brand-single-page.html")],
      [ecoUrl, eco],
      [flashUrl, flash],
    ]);
    const requests = [];
    const fetchText = async (url) => {
      requests.push(url);
      if (!pages.has(url)) throw new HttpError("HTTP 404", { url, status: 404 });
      return { url, status: 200, text: pages.get(url) };
    };

    nextDay();
    const result = await crawlSupplier({ strapi, supplier: supplier.documentId, fetchText, now });

    const run = watchResult(result);
    assert.equal(run.status, "ok");
    assert.equal(run.counts.listed, 19);
    assert.equal(run.counts.listingPages, 1);
    assert.equal(run.counts.productPageErrors, 17);
    assert.deepEqual(ids(run.newItems), ["10238", "10243"]);
    const flashItem = await itemOf(supplier, "10243");
    assert.equal(flashItem.url, flashUrl);
    assert.equal(flashItem.name, "Кальян Hornet Flash");
    assert.equal(flashItem.brand, "Hornet");
    assert.equal(Number(flashItem.price), 2100);

    requests.length = 0;
    nextDay();
    await crawlSupplier({ strapi, supplier: supplier.documentId, fetchText, now });
    assert.ok(!requests.includes(flashUrl), "a known card without an id is matched by its URL");
    assert.ok(!requests.includes(ecoUrl));
    assert.equal(requests.filter((url) => url !== listingUrl).length, 17, "only the unresolved cards are retried");

    const loginUrl = "https://opt.kalyanchik.ua/login/";
    const login = fixture("kalyanchik-dealer-login.html");
    const dealer = fixture("kalyanchik-dealer-listing.html").replace("1 500 грн", "1 400 грн");
    const env = { KALYANCHIK_DEALER_LOGIN: "dealer@example.com", KALYANCHIK_DEALER_PASSWORD: "test-password" };
    const report = (sessionFetchText, credentials = env) => {
      nextDay();
      return runSupplier({
        strapi,
        supplier: supplier.documentId,
        mode: "report",
        watchDocumentIds: [run.watch.documentId],
        now,
        deps: { fetchText, sessionFetchText, env: credentials },
      });
    };
    const guest = await report(async () => assert.fail("no dealer requests without credentials"), {});
    assert.equal(guest.crawl.watches[0].counts.costPricesRead, 0);
    assert.equal((await itemOf(supplier, "10238")).costPrice, null);
    assert.deepEqual(guest.crawl.warnings, []);

    const failed = await report(async (url) => ({ url, text: login }));
    assert.equal(failed.status, "ok");
    assert.equal(failed.crawl.watches[0].counts.costPricesRead, 0);
    assert.equal((await itemOf(supplier, "10238")).costPrice, null);
    assert.deepEqual(failed.crawl.warnings.map((warning) => warning.code), ["dealer-login-failed"]);
    assert.match(formatMcpRunReport(failed).join("\n"), /не вдалося увійти в дилерський кабінет/);
    const [header, failure] = formatRunReport(failed);
    assert.match(header, /збоїв читання закупки: 1(?:,|$)/);
    assert.equal(failure, "Закупку не прочитано: не вдалося увійти в дилерський кабінет");

    const signedIn = (listing) => async (url, options) => ({
      url,
      text: options?.form ? "Account" : url === loginUrl ? login : listing,
    });
    const success = await report(signedIn(dealer));
    assert.equal(success.status, "ok");
    assert.equal(success.crawl.watches[0].counts.costPricesRead, 2);
    assert.deepEqual(success.crawl.warnings.map((warning) => warning.code), ["kalyanchik-dealer-listing-incomplete"]);
    const dealerEco = await itemOf(supplier, "10238");
    const dealerFlash = await itemOf(supplier, "10243");
    assert.deepEqual([Number(dealerEco.costPrice), Number(dealerEco.price)], [1400, 1500]);
    assert.deepEqual([Number(dealerFlash.costPrice), Number(dealerFlash.price)], [1200, 2100]);

    const steady = await report(signedIn(dealer));
    assert.equal(steady.crawl.watches[0].counts.costPricesRead, 2);
    assert.equal(new Date((await itemOf(supplier, "10238")).costChangedAt).getTime(), Date.parse(success.startedAt));

    await linkProduct(supplier, "10238");
    const missing = await report(signedIn(dealer.replaceAll(/<span class="opt-price--close">Ваша цена: (.*?)<\/span>/g, "РРЦ: $1")));
    assert.equal(missing.crawl.watches[0].counts.costPricesRead, 0);
    assert.equal(Number((await itemOf(supplier, "10238")).costPrice), 1400);
    assert.deepEqual(missing.crawl.warnings.map((warning) => warning.code), ["kalyanchik-dealer-listing-incomplete"]);
    assert.ok(formatMcpRunReport(missing).join("\n").includes(listingUrl));

    const signedInDealer = signedIn(dealer);
    const afterDeletion = await report(async (url, options) => {
      if (url === listingUrl) await strapi.documents(SUPPLIER_ITEM_UID).delete({ documentId: dealerFlash.documentId });
      return signedInDealer(url, options);
    });
    assert.equal(afterDeletion.crawl.watches[0].counts.costPricesRead, 1);
    assert.equal(await itemOf(supplier, "10243"), undefined);
  });

  const listingPrice = (price, signedIn) => {
    if (price == null) return "";
    const text = `${price} грн`;
    return `<span class="prod-price__opt">${signedIn ? `РРЦ: 10 000 грн <span class="opt-price--close">Ваша цена: ${text}</span>` : text}</span>`;
  };

  test("rejects retail matches per product and applies unrelated dealer costs", async () => {
    const base = "https://opt.kalyanchik.ua/";
    const listingUrl = (index) => `${base}listing-${index}/`;
    const { supplier, watches } = await setup({ watches: [{ listingUrl: listingUrl(0) }, { listingUrl: listingUrl(1) }] });
    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { mode: "apply" } });
    const externalIds = ["10238", "10239", "10240", "10241"];
    const productUrl = (id) => `${base}${id}_kalyan_hornet_eco_01/`;
    const login = fixture("kalyanchik-dealer-login.html");
    const listing = (index, prices, session = "") => `
      ${session}
      <main class="catalog-block__right"><div id="catalog-list">
        ${externalIds.slice(index * 2, index * 2 + 2).map((id, offset) => `
          <div class="productions-slider__card">
            <a href="${productUrl(id)}"><span class="prod-name">Кальян Hornet ECO 01</span></a>
            ${listingPrice(prices?.[index * 2 + offset], Boolean(session))}
            <a class="btn-buy">Купить</a>
          </div>
        `).join("")}
      </div></main>`;
    const indexOf = (url) => [listingUrl(0), listingUrl(1)].indexOf(url);
    let guestPrices = null;
    const fetchText = async (url) => {
      const index = indexOf(url);
      if (index !== -1) return { url, text: listing(index, guestPrices) };
      const id = externalIds.find((externalId) => productUrl(externalId) === url);
      assert.ok(id, "expected a guest product request");
      return { url, text: fixture("product-no-options.html").replaceAll("10238", id) };
    };
    const monitor = (prices, options = {}) => {
      nextDay();
      const sessionFetchText = async (url, request) => ({
        url,
        text: url === `${base}login/` || !prices
          ? login
          : request?.form ? "Account" : listing(indexOf(url), prices, '<a href="/logout/">Logout</a>'),
      });
      const env = { KALYANCHIK_DEALER_LOGIN: "example@example.test", KALYANCHIK_DEALER_PASSWORD: "test-password" };
      const refresh = async () => ({ ok: true });
      return runSupplier({ strapi, supplier: supplier.documentId, now, deps: { fetchText, sessionFetchText, env, refresh }, ...options });
    };
    const costs = async () => (await itemRows(supplier)).map((item) => item.costPrice === null ? null : Number(item.costPrice));
    const readCounts = (result) => result.crawl.watches.map((watch) => watch.counts.costPricesRead);

    const partial = await monitor([1300, 1300], { mode: "report", watchDocumentIds: [watches[0].documentId] });
    assert.equal(partial.status, "ok");
    assert.equal(partial.crawl.partialRun, true);
    assert.deepEqual(readCounts(partial), [2]);
    assert.deepEqual(await costs(), [1300, 1300]);
    const product = await linkProduct(supplier, "10238");
    const productRows = () => fixtures.products().where("document_id", product.documentId);
    await productRows().update({ purchase_price: 1100, price: 1500, number_of: 10, stock_base: 10 });
    const productPrices = async () => (await productRows().select("purchase_price", "price"))
      .map(({ purchase_price, price }) => [Number(purchase_price), Number(price)]);

    await withSettings({ minMarginPercent: 20 }, async () => {
      const rejected = await monitor([1500, 1500, 1500, 1400]);
      assert.equal(rejected.status, "ok");
      assert.deepEqual(readCounts(rejected), [0, 1]);
      assert.deepEqual(await costs(), [1300, 1300, null, 1400]);
      assert.deepEqual(rejected.crawl.warnings.map(({ code, count }) => [code, count]), [["kalyanchik-retail-price-rejected", 3]]);
      assert.match(formatMcpRunReport(rejected).join("\n"), /Попередження \(1\):\n• у Kalyanchik дилерська ціна збігається з РРЦ для 3 товарів \(Кальян Hornet ECO 01/);
      assert.deepEqual(rejected.apply.changes, []);
      assert.ok((await productPrices()).every(([cost, price]) => cost === 1100 && price === 1500));

      guestPrices = Array(4).fill('<span class="old-price">1 800</span>1 500');
      const withOldPrice = await monitor([1500, 1500, 1500, 1400]);
      assert.deepEqual(withOldPrice.crawl.warnings.map(({ code, count }) => [code, count]), [
        ["kalyanchik-retail-price-rejected", 3],
      ]);
      assert.deepEqual(readCounts(withOldPrice), [0, 1]);
      assert.deepEqual(withOldPrice.apply.changes, []);
      assert.ok((await productPrices()).every(([cost, price]) => cost === 1100 && price === 1500));

      const ambiguous = await monitor(["900 800", 1200, 1200, 1200], { mode: "report" });
      assert.deepEqual(readCounts(ambiguous), [1, 2]);
      assert.equal(ambiguous.crawl.warnings[0].detail, listingUrl(0));
      assert.equal((await costs())[0], 1300);

      guestPrices = ["1500", "1500", "1500", null];
      const anomalous = await monitor(["900 800", 2251, 2251, 2251]);
      assert.deepEqual(readCounts(anomalous), [0, 0]);
      assert.deepEqual(anomalous.crawl.warnings.map(({ code, detail }) => [code, detail]), [
        ["kalyanchik-dealer-listing-incomplete", `${listingUrl(0)}, ${listingUrl(1)}`],
      ]);
      assert.deepEqual(await costs(), [1300, 1200, 1200, 1200]);
      assert.deepEqual(anomalous.apply.changes, []);
      assert.ok((await productPrices()).every(([cost, price]) => cost === 1100 && price === 1500));

      const failed = await monitor(null);
      assert.deepEqual(failed.crawl.warnings.map((warning) => warning.code), ["dealer-login-failed"]);
      assert.deepEqual(readCounts(failed), [0, 0]);
      assert.deepEqual(failed.apply.changes, []);
      assert.ok((await productPrices()).every(([cost, price]) => cost === 1100 && price === 1500));

      const accepted = await monitor([1496, 1200, 1250, 2250]);
      assert.equal(accepted.status, "ok");
      assert.deepEqual(accepted.crawl.warnings, []);
      assert.deepEqual(readCounts(accepted), [2, 2]);
      assert.deepEqual(await costs(), [1496, 1200, 1250, 2250]);
      assert.deepEqual(accepted.apply.changes.map(({ field, to, status }) => [field, to, status]), [
        ["price", 1870, "applied"],
        ["purchasePrice", 1496, "applied"],
      ]);
      assert.ok((await productPrices()).every(([cost, price]) => cost === 1496 && price === 1870));
    });
  });

  const dealerBase = "https://opt.kalyanchik.ua/";
  const dealerProductUrl = (id) => `${dealerBase}${id}_kalyan_hornet_eco_01/`;
  const dealerPage = (id, canonical = dealerProductUrl(id), retail = 1500) => fixture("product-no-options.html")
    .replace(`href="${dealerProductUrl("10238")}" rel="canonical"`, `href="${canonical}" rel="canonical"`)
    .replace('name="product_id" value="10238"', `name="product_id" value="${id}"`)
    .replace("<span>1500 грн </span>", `<span>${retail} грн </span>`);
  const dealerListing = (cards, { signedIn = false, next = "" } = {}) => `
    ${signedIn ? '<a href="/logout/">Logout</a>' : ""}
    <main class="catalog-block__right"><div id="catalog-list">
      ${cards.map(([url, price, buyLabel = "Купить"]) => `
        <div class="productions-slider__card">
          <a href="${url}"><span class="prod-name">Кальян Hornet ECO 01</span></a>
          ${listingPrice(price, signedIn)}
          <a class="btn-buy">${buyLabel}</a>
        </div>
      `).join("")}
    </div>${next ? `<a class="next-pagination" href="${next}">Next</a>` : ""}</main>`;

  const setupDealerRun = async (urls, productPage, beforeDealerListing = async () => {}) => {
    const { supplier, watches } = await setup({ watches: urls.map((listingUrl) => ({ listingUrl })) });
    const guest = new Map();
    const dealer = new Map();
    const fetchText = async (url) => guest.has(url) ? { url, text: guest.get(url) } : productPage(url);
    const env = { KALYANCHIK_DEALER_LOGIN: "test-user", KALYANCHIK_DEALER_PASSWORD: "test-password" };
    // `within(crawl, startedAt, ownership)` is the whole task of a run that holds the supplier; `crawl` runs the crawl in it.
    const depsOf = ({ useDealer = true, loginFailed = false } = {}) => {
      const sessionFetchText = async (url, options) => {
        if (options?.form && !loginFailed) return { url, text: "Account" };
        if (options?.form || url === `${dealerBase}login/`) return { url, text: fixture("kalyanchik-dealer-login.html") };
        await beforeDealerListing(url);
        return { url, text: dealer.get(url) };
      };
      const refresh = async () => ({ ok: true });
      return { fetchText, refresh, ...(useDealer ? { sessionFetchText, env } : {}) };
    };
    const run = ({
      useDealer = true,
      crawlOnly = false,
      loginFailed = false,
      clock = now,
      watchDocumentIds = null,
      crawlOptions = {},
      within = null,
    } = {}) => {
      nextDay();
      const deps = depsOf({ useDealer, loginFailed });
      const direct = (options) =>
        crawlSupplier({ strapi, supplier: supplier.documentId, now: clock, watchDocumentIds, ...deps, ...crawlOptions, ...options });
      if (within) {
        const startedAt = clock();
        return withSupplierLock({ strapi, supplier, startedAt }, (ownership) =>
          within(() => direct({ ownership, supplierRunAt: startedAt }), startedAt, ownership));
      }
      if (crawlOnly) return direct();
      return runSupplier({ strapi, supplier: supplier.documentId, now: clock, watchDocumentIds, deps });
    };
    return { supplier, watches, guest, dealer, run, depsOf };
  };

  // Each reading is a second later, so the lock, the crawl and the dealer read get different times.
  const tickingClock = () => {
    clock += 1000;
    return new Date(clock);
  };
  const colourPage = (id, url, retail, colours) => dealerPage(id, url, retail).replace(
    '<input type="hidden" name="product_id"',
    `<div class="one-card__color"><span>Вид</span><ul>${colours.map(([name, value]) =>
      `<li><a href="javascript:void(0);" title="${name}"><input type="radio" name="option[1]" value="${value}"/></a></li>`
    ).join("")}</ul></div><input type="hidden" name="product_id"`
  );
  const swap = (text, from, to) => {
    assert.ok(text.includes(from), `fixture contains ${from}`);
    return text.replace(from, to);
  };
  const evidenceOf = async (supplier, externalId) => {
    const item = await itemOf(supplier, externalId);
    return { ...item, costPrice: Number(item.costPrice), costChangedAt: new Date(item.costChangedAt).toISOString() };
  };

  const evidenceCards = [
    [`${dealerBase}10252_pruzhina_hornet_dlya_shlanga_black/`, 55],
    [`${dealerBase}10253_shlang_hornet_silikon/`, 220],
    [`${dealerBase}10254_shlang_hornet_soft_touch/`, 350],
  ];
  const counts = ({ result }) => {
    const { created, updated, unchanged, costPricesRead } = result.crawl.watches[0].counts;
    return { created, updated, unchanged, costPricesRead, changed: result.crawl.watches[0].changedItems.length };
  };
  // The live dealer listing with a spring, a one-colour hose and a second hose; `edit.next` runs once,
  // while the crawl reads the dealer listing.
  const setupEvidenceRun = async (listingUrl) => {
    const edit = { next: null };
    const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async (url) => {
      const [, retail] = evidenceCards.find(([cardUrl]) => url === cardUrl);
      const id = new URL(url).pathname.slice(1).split("_")[0];
      return { url, text: id === "10253" ? colourPage(id, url, retail, [["Синий", "7"]]) : dealerPage(id, url, retail) };
    }, async () => {
      const pending = edit.next;
      edit.next = null;
      await pending?.();
    });
    guest.set(listingUrl, dealerListing(evidenceCards));
    const check = async (html, options = {}) => {
      dealer.set(listingUrl, html);
      const result = await run({ clock: tickingClock, ...options });
      assert.equal(edit.next, null, "the edit ran during the crawl");
      return result;
    };
    const monitor = async (html, options) => {
      const result = await check(html, options);
      return { result, hose: await evidenceOf(supplier, "10253"), spring: await evidenceOf(supplier, "10252") };
    };
    return { supplier, edit, check, monitor };
  };

  test("dealer evidence follows a completed run", async () => {
    const { supplier, monitor } = await setupEvidenceRun(`${dealerBase}component/evidence-shlangi/`);
    const live = fixture("kalyanchik-dealer-listing-live.html");

    const { result: firstRun, hose: first, spring: firstSpring } = await monitor(live);
    assert.equal(firstRun.status, "ok", JSON.stringify(firstRun.reason));
    assert.notEqual(firstRun.crawl.startedAt, firstRun.startedAt, "the crawl clock is later than the lock");
    const fullRunId = await strapi.db.query(SUPPLIER_UID).findOne({ select: ["dealerFullRunId"], where: { id: supplier.id } });
    assert.deepEqual(first.dealerEvidence, {
      supplierDocumentId: supplier.documentId,
      adapter: "kalyanchik-opt",
      externalId: "10253",
      runAt: firstRun.startedAt,
      visitAt: firstRun.crawl.startedAt,
      priceCheckedAt: first.dealerEvidence.priceCheckedAt,
      checkedCostKop: 13000,
      priceScope: "card",
      tableCheckedAt: first.dealerEvidence.priceCheckedAt,
      colors: [{ optionId: "7", name: "Синий", colorSku: "817", skuStatus: "verified" }],
      stormSku: null,
      choice: true,
      fullRunId: fullRunId.dealerFullRunId,
      runStatus: "ok",
    });
    assert.match(fullRunId.dealerFullRunId, UUID, "the full run stored its ID and put it on the check it confirmed");
    assert.ok(Date.parse(first.dealerEvidence.priceCheckedAt) > Date.parse(firstRun.crawl.startedAt), "the dealer read is timed on its own");
    assert.ok(Date.parse(first.dealerEvidence.priceCheckedAt) < Date.parse(firstRun.finishedAt));
    assert.equal(first.costChangedAt, firstRun.crawl.startedAt, "the cost change keeps the crawl clock");
    assert.equal(new Date(first.lastSeenAt).toISOString(), first.dealerEvidence.visitAt, "the check names the stamp its visit left on the card");
    assert.deepEqual([firstSpring.dealerEvidence.priceScope, firstSpring.dealerEvidence.checkedCostKop, firstSpring.dealerEvidence.colors], ["variant", 1500, []]);
    assert.equal(firstSpring.dealerEvidence.choice, false, "a dealer card without a selector has no choice");
    assert.equal(firstSpring.dealerEvidence.tableCheckedAt, firstSpring.dealerEvidence.priceCheckedAt);
    assert.deepEqual(counts({ result: firstRun }), { created: 3, updated: 0, unchanged: 0, costPricesRead: 3, changed: 0 });
    assert.equal(JSON.stringify(firstRun).includes("dealerEvidence"), false);
    assert.equal(formatMcpRunReport(firstRun).join("\n").includes("817"), false);
    assert.deepEqual(first.options, [{ name: "Синий", id: "7" }]);

    const { result: secondRun, hose: second } = await monitor(swap(live, "<td>817</td>", "<td>00817-B</td>"));
    assert.equal(second.costChangedAt, first.costChangedAt);
    assert.equal(second.dealerEvidence.runAt, secondRun.startedAt);
    assert.ok(Date.parse(second.dealerEvidence.priceCheckedAt) > Date.parse(first.dealerEvidence.priceCheckedAt));
    assert.ok(Date.parse(second.dealerEvidence.priceCheckedAt) > Date.parse(secondRun.startedAt));
    assert.equal(second.dealerEvidence.checkedCostKop, 13000);
    assert.deepEqual(counts({ result: secondRun }), { created: 0, updated: 0, unchanged: 3, costPricesRead: 3, changed: 0 });
    assert.deepEqual(secondRun.apply.changes, []);

    const { hose: removed } = await monitor(swap(live, "<td>817</td>", "<td></td>"));
    assert.deepEqual([first, second, removed].map((item) => item.dealerEvidence.colors[0].colorSku), ["817", "00817-B", null]);
    assert.deepEqual(removed.dealerEvidence.colors, [{ optionId: "7", name: "Синий", colorSku: null, skuStatus: "missing" }]);
    assert.equal(removed.dealerEvidence.priceScope, "card");
    assert.equal(removed.dealerEvidence.checkedCostKop, 13000, "a missing SKU does not touch the price check");

    const { hose: lostRow } = await monitor(swap(live, "<tr><td>Синий</td><td>817</td></tr>", "<tr><td>Красный</td><td>900</td></tr>"));
    assert.deepEqual(lostRow.dealerEvidence.colors, [
      { optionId: "7", name: "Синий", colorSku: null, skuStatus: "missing" },
      { optionId: null, name: "Красный", colorSku: "900", skuStatus: "verified" },
    ]);

    const { hose: conflicting } = await monitor(swap(
      live,
      "<tr><td>Синий</td><td>817</td></tr>",
      "<tr><td>Синий</td><td>817</td></tr><tr><td>Синий</td><td>818</td></tr>"
    ));
    assert.deepEqual(conflicting.dealerEvidence.colors, [{ optionId: "7", name: "Синий", colorSku: null, skuStatus: "review" }]);
    assert.equal(JSON.stringify(conflicting.dealerEvidence.colors).includes("81"), false, "an ambiguous SKU is not stored at all");
    assert.equal(conflicting.dealerEvidence.checkedCostKop, 13000);

    const withColumn = (header, cell) => swap(swap(live, "<th>Артикул</th>", `<th>Артикул</th><th>${header}</th>`), "<td>817</td>", `<td>817</td><td>${cell}</td>`);
    const surcharge = await monitor(withColumn("Доплата", "+20 грн"));
    assert.deepEqual(
      [surcharge.hose.dealerEvidence.priceScope, surcharge.hose.dealerEvidence.checkedCostKop, surcharge.hose.dealerEvidence.colors[0].colorSku],
      ["variantRequired", 13000, "817"]
    );
    const unclear = await monitor(withColumn("", "140"));
    assert.equal(unclear.hose.dealerEvidence.priceScope, "unknown");
    assert.equal(unclear.hose.dealerEvidence.checkedCostKop, 13000);

    const { result: incompleteRun, hose: unpriced, spring: confirmedSpring } = await monitor(
      swap(live, '<span class="opt-price--close">ВАША ЦІНА: 130 грн</span>', "")
    );
    assert.deepEqual(incompleteRun.crawl.warnings.map(({ code }) => code), ["kalyanchik-dealer-listing-incomplete"]);
    assert.deepEqual(
      [unpriced.dealerEvidence.runAt, unpriced.dealerEvidence.priceCheckedAt, unpriced.dealerEvidence.checkedCostKop, unpriced.dealerEvidence.priceScope],
      [incompleteRun.startedAt, null, null, "unknown"]
    );
    assert.equal(unpriced.costPrice, first.costPrice);
    assert.equal(unpriced.costChangedAt, first.costChangedAt);
    assert.deepEqual(unpriced.dealerEvidence.colors, first.dealerEvidence.colors, "the table read stands without the price");
    assert.ok(Date.parse(unpriced.dealerEvidence.tableCheckedAt) > Date.parse(incompleteRun.startedAt));
    assert.equal(confirmedSpring.dealerEvidence.runAt, incompleteRun.startedAt);
    assert.equal(confirmedSpring.dealerEvidence.checkedCostKop, 1500);
    assert.ok(Date.parse(confirmedSpring.dealerEvidence.priceCheckedAt) > Date.parse(incompleteRun.startedAt));
    assert.equal(confirmedSpring.costChangedAt, firstSpring.costChangedAt);

    const { result: failedRun, hose: failed, spring: failedSpring } = await monitor(live, { loginFailed: true });
    assert.deepEqual(failedRun.crawl.warnings.map(({ code }) => code), ["dealer-login-failed"]);
    assert.equal(failed.dealerEvidence.priceCheckedAt, null);
    assert.equal(failed.costPrice, first.costPrice);
    assert.deepEqual(failed.dealerEvidence, {
      supplierDocumentId: supplier.documentId,
      adapter: "kalyanchik-opt",
      externalId: "10253",
      runAt: failedRun.startedAt,
      visitAt: failedRun.crawl.startedAt,
      priceCheckedAt: null,
      checkedCostKop: null,
      priceScope: "unknown",
      tableCheckedAt: null,
      colors: [{ optionId: "7", name: "Синий", colorSku: null, skuStatus: "review" }],
      stormSku: null,
      choice: true,
      fullRunId: (await strapi.db.query(SUPPLIER_UID).findOne({ select: ["dealerFullRunId"], where: { id: supplier.id } })).dealerFullRunId,
      runStatus: "ok",
    });
    assert.deepEqual([failedSpring.dealerEvidence.choice, failedSpring.dealerEvidence.runStatus], [null, "ok"], "no dealer read, no choice signal");
    assert.deepEqual(
      [failedSpring.dealerEvidence.priceCheckedAt, failedSpring.dealerEvidence.checkedCostKop, failedSpring.costPrice],
      [null, null, firstSpring.costPrice]
    );
    assert.deepEqual(counts({ result: failedRun }), { created: 0, updated: 0, unchanged: 3, costPricesRead: 0, changed: 0 });

    const { hose: recovered } = await monitor(swap(live, "ВАША ЦІНА: 130 грн", "ВАША ЦІНА: 120 грн"));
    assert.deepEqual([recovered.costPrice, recovered.dealerEvidence.checkedCostKop, recovered.dealerEvidence.colors[0].colorSku], [120, 12000, "817"]);
  });

  test("dealer evidence confirms only the cost stored at the write", async () => {
    const { edit, monitor } = await setupEvidenceRun(`${dealerBase}component/evidence-cost-edit/`);
    const live = fixture("kalyanchik-dealer-listing-live.html");
    const { hose: first } = await monitor(live);
    assert.deepEqual([first.costPrice, first.dealerEvidence.checkedCostKop], [130, 13000]);
    const setCost = (costPrice) => () => strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: first.documentId, data: { costPrice } });

    edit.next = setCost(120);
    const { result: editedRun, hose: edited, spring } = await monitor(live);
    assert.equal(edited.costPrice, 120, "the cost a person set during the crawl is kept");
    assert.deepEqual(
      [edited.dealerEvidence.runAt, edited.dealerEvidence.priceCheckedAt, edited.dealerEvidence.checkedCostKop, edited.dealerEvidence.priceScope],
      [editedRun.startedAt, null, null, "unknown"],
      "the dealer price of 130 is not a check of the stored 120"
    );
    assert.deepEqual(edited.dealerEvidence.colors, first.dealerEvidence.colors, "the table read stands without the price");
    assert.ok(Date.parse(edited.dealerEvidence.tableCheckedAt) > Date.parse(editedRun.startedAt));
    assert.deepEqual([spring.dealerEvidence.runAt, spring.dealerEvidence.checkedCostKop], [editedRun.startedAt, 1500]);
    assert.deepEqual(counts({ result: editedRun }), { created: 0, updated: 0, unchanged: 3, costPricesRead: 3, changed: 0 });

    edit.next = setCost(110);
    const { hose: rewritten } = await monitor(swap(live, "ВАША ЦІНА: 130 грн", "ВАША ЦІНА: 140 грн"));
    assert.deepEqual([rewritten.costPrice, rewritten.dealerEvidence.checkedCostKop], [140, 14000], "a cost the crawl writes is the cost it confirms");
  });

  test("dealer evidence stays off an item that moved to another supplier during the crawl", async () => {
    const { supplier, edit, check, monitor } = await setupEvidenceRun(`${dealerBase}component/evidence-moved/`);
    const { supplier: other } = await setup({ watches: [] });
    const live = fixture("kalyanchik-dealer-listing-live.html");
    const { hose: first } = await monitor(live);
    assert.equal(first.dealerEvidence.checkedCostKop, 13000);

    edit.next = () => strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: first.documentId, data: { supplier: other.documentId } });
    const movedRun = await check(live);
    const moved = await strapi.db.query(SUPPLIER_ITEM_UID).findOne({
      where: { documentId: first.documentId },
      populate: { supplier: { select: ["documentId"] } },
    });
    assert.equal(movedRun.status, "ok", JSON.stringify(movedRun.reason));
    assert.equal(moved.supplier.documentId, other.documentId);
    const visit = {
      supplierDocumentId: supplier.documentId,
      adapter: "kalyanchik-opt",
      externalId: "10253",
      runAt: movedRun.startedAt,
      visitAt: movedRun.crawl.startedAt,
      priceCheckedAt: null,
      checkedCostKop: null,
      priceScope: "unknown",
      tableCheckedAt: null,
      colors: [],
      stormSku: null,
      choice: true,
      runStatus: null,
    };
    const unconfirmed = ({ runOwner, ...check }) => {
      assert.match(String(runOwner), /^[0-9a-f-]{36}$/, "a check no run confirmed keeps the mark of the run that made it");
      return check;
    };
    assert.deepEqual(
      unconfirmed(moved.dealerEvidence),
      visit,
      "the moved item carries no check of the old supplier, only the visit in its name, which that supplier's run cannot confirm"
    );
    const spring = await evidenceOf(supplier, "10252");
    assert.deepEqual([spring.dealerEvidence.runAt, spring.dealerEvidence.checkedCostKop], [movedRun.startedAt, 1500]);
    assert.deepEqual(counts({ result: movedRun }), { created: 0, updated: 0, unchanged: 3, costPricesRead: 3, changed: 0 });

    const { supplier: third } = await setup({ watches: [] });
    const spare = await evidenceOf(supplier, "10254");
    await strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: spare.id }, data: { dealerEvidence: null } });
    edit.next = () => strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: spare.documentId, data: { supplier: third.documentId } });
    const nextRun = await check(live);
    const unchecked = await strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { documentId: spare.documentId } });
    assert.deepEqual(
      unconfirmed(unchecked.dealerEvidence),
      { ...visit, externalId: "10254", runAt: nextRun.startedAt, visitAt: nextRun.crawl.startedAt, choice: null },
      "an item that never had a check gets the same mark"
    );
  });

  test("dealer evidence keeps a known colour choice until the dealer card is read without one", async () => {
    const { supplier, sections, cards, dealer, run } = await setupSectionRuns("evidence-choice");
    const [url] = cards[0];
    const dealerCard = (inner) => `
      <a href="/logout/">Logout</a>
      <main class="catalog-block__right"><div id="catalog-list">
        <div class="productions-slider__card">
          <a href="${url}"><span class="prod-name">Кальян Hornet ECO 01</span></a>
          <div class="opt-cat"><span class="prod-price__opt">РРЦ: 999 грн
            <span class="opt-price--close">Ваша цена: 130 грн</span>
            ${inner}
            <a class="btn-buy">Купить</a>
          </span></div>
        </div>
      </div></main>`;
    const selector = '<div class="options-category"><select name="option[1]"><option value="7">Blue</option><option value="8">Red</option></select></div>';
    const plainCard = `
      <a href="/logout/">Logout</a>
      <main class="catalog-block__right"><div id="catalog-list">
        <div class="productions-slider__card">
          <a href="${url}"><span class="prod-name">Кальян Hornet ECO 01</span></a>
          <span class="prod-price__opt">РРЦ: 999 грн <span class="opt-price--close">Ваша цена: 130 грн</span></span>
          <a class="btn-buy">Купить</a>
        </div>
      </div></main>`;
    const signedInWithoutCard = '<a href="/logout/">Logout</a><main class="catalog-block__right"><div id="catalog-list"></div></main>';
    const visit = async (html, options = {}) => {
      dealer.set(sections[0], html);
      const result = await run({ clock: tickingClock, ...options });
      assert.equal(result.status, "ok", JSON.stringify(result.reason));
      const { options: listed, dealerEvidence } = await itemOf(supplier, "10253");
      return [listed, dealerEvidence.choice, dealerEvidence.checkedCostKop, dealerEvidence.priceScope, dealerEvidence.colors, dealerEvidence.runAt === result.startedAt];
    };

    assert.deepEqual(await visit(dealerCard(selector)), [[], true, 13000, "card", [], true], "only the dealer card shows the choice");
    assert.deepEqual(await visit(dealerCard(selector), { loginFailed: true }), [[], true, null, "unknown", [], true], "a failed dealer login");
    assert.deepEqual(await visit(signedInWithoutCard), [[], true, null, "unknown", [], true], "a dealer listing without the card");
    assert.deepEqual(await visit(dealerCard(selector), { loginFailed: true }), [[], true, null, "unknown", [], true], "several unread visits in a row");
    assert.deepEqual(await visit(plainCard), [[], false, 13000, "variant", [], true], "the dealer card read without a choice");
    assert.deepEqual(await visit(plainCard, { loginFailed: true }), [[], null, null, "unknown", [], true], "nothing to keep after that");
  });

  // Two sections of one dealer with a card each; `edit.next` runs once, before the next dealer listing read.
  const setupSectionRuns = async (name) => {
    const sections = [`${dealerBase}component/${name}-a/`, `${dealerBase}component/${name}-b/`];
    const cards = [[`${dealerBase}10253_shlang_hornet_silikon/`, 220], [`${dealerBase}10254_shlang_hornet_soft_touch/`, 350]];
    const edit = { next: null };
    const { supplier, watches, guest, dealer, run } = await setupDealerRun(sections, async (url) => {
      const [, retail] = cards.find(([cardUrl]) => url === cardUrl);
      return { url, text: dealerPage(new URL(url).pathname.slice(1).split("_")[0], url, retail) };
    }, async () => {
      const pending = edit.next;
      edit.next = null;
      await pending?.();
    });
    const dealerSection = ([url], cost, sku) => `
      <a href="/logout/">Logout</a>
      <main class="catalog-block__right"><div id="catalog-list">
        <div class="productions-slider__card">
          <a href="${url}"><span class="prod-name">Кальян Hornet ECO 01</span></a>
          <div class="opt-cat"><span class="prod-price__opt">РРЦ: 999 грн
            <span class="opt-price--close">Ваша цена: ${cost} грн</span>
            <div class="options-category"><table><tr><th>Цвет</th><th>Артикул</th></tr><tr><td>Синий</td><td>${sku}</td></tr></table></div>
            <a class="btn-buy">Купить</a>
          </span></div>
        </div>
      </div></main>`;
    sections.forEach((url, index) => guest.set(url, dealerListing([cards[index]])));
    dealer.set(sections[0], dealerSection(cards[0], 130, "817"));
    dealer.set(sections[1], dealerSection(cards[1], 171, "B-01"));
    const supplierRow = () => strapi.db.query(SUPPLIER_UID).findOne({ where: { id: supplier.id } });
    // A run whose lease ended: a restart marks it failed after its card writes, then its own process ends the crawl.
    const interrupted = (options, afterWrites = async () => {}) => run({
      ...options,
      within: async (crawl, startedAt) => {
        const result = await crawl();
        await afterWrites(startedAt);
        await strapi.db.query(SUPPLIER_UID).update({ where: { id: supplier.id }, data: { runLeaseUntil: new Date(Date.now() - 1000) } });
        assert.ok((await resetInterruptedRuns(strapi)) >= 1);
        return result;
      },
    });
    return { supplier, watches, sections, cards, guest, dealer, edit, run, interrupted, dealerSection, supplierRow };
  };

  test("dealer evidence lifts a known colour choice only when the run that read the card without one ends usable", async () => {
    const { supplier, watches, sections, cards, dealer, run, interrupted, supplierRow } = await setupSectionRuns("evidence-choice-lift");
    const sectionA = [watches[0].documentId];
    const [url] = cards[0];
    const card = (inner) => `
      <a href="/logout/">Logout</a>
      <main class="catalog-block__right"><div id="catalog-list">
        <div class="productions-slider__card">
          <a href="${url}"><span class="prod-name">Кальян Hornet ECO 01</span></a>
          ${inner}
        </div>
      </div></main>`;
    const price = 'РРЦ: 999 грн <span class="opt-price--close">Ваша цена: 130 грн</span>';
    const withChoice = card(`<div class="opt-cat"><span class="prod-price__opt">${price}
      <div class="options-category"><select name="option[1]"><option value="7">Blue</option><option value="8">Red</option></select></div>
      <a class="btn-buy">Купить</a></span></div>`);
    const withoutChoice = card(`<span class="prod-price__opt">${price}</span><a class="btn-buy">Купить</a>`);
    const stored = async () => {
      const { options, dealerEvidence: check } = await itemOf(supplier, "10253");
      return [options, check.choice, check.choiceBefore ?? null, check.runStatus, check.checkedCostKop, check.colors];
    };
    const visit = async (html, options = {}) => {
      dealer.set(sections[0], html);
      const result = await run({ clock: tickingClock, watchDocumentIds: sectionA, ...options });
      assert.equal(result.status, "ok", JSON.stringify(result.reason));
      return stored();
    };
    const failing = (html) => {
      dealer.set(sections[0], html);
      return assert.rejects(
        run({
          clock: tickingClock,
          watchDocumentIds: sectionA,
          within: async (crawl) => {
            assert.equal((await crawl()).status, "ok");
            throw new Error("failed after the card write");
          },
        }),
        /failed after the card write/
      );
    };

    dealer.set(sections[0], withChoice);
    const fullRun = await run({ clock: tickingClock });
    assert.equal(fullRun.status, "ok", JSON.stringify(fullRun.reason));
    assert.deepEqual(await stored(), [[], true, null, "ok", 13000, []], "only the dealer card shows the choice");

    await failing(withoutChoice);
    assert.deepEqual(await stored(), [[], false, true, null, 13000, []], "a failed run read the card without the choice");
    assert.deepEqual(await visit(withChoice, { loginFailed: true }), [[], true, null, "ok", null, []], "an unread visit after it still knows the choice");

    await failing(withoutChoice);
    dealer.set(sections[0], withoutChoice);
    const cutShort = await interrupted({ clock: tickingClock, watchDocumentIds: sectionA });
    assert.deepEqual([cutShort.value.status, (await supplierRow()).lastRunStatus], ["ok", "failed"]);
    assert.deepEqual(await stored(), [[], false, true, null, 13000, []], "an interrupted run after a failed one");
    const blocked = await run({
      clock: tickingClock,
      watchDocumentIds: sectionA,
      within: async (crawl) => ({ ...(await crawl()), status: "blocked" }),
    });
    assert.deepEqual([blocked.value.status, (await supplierRow()).lastRunStatus], ["blocked", "blocked"]);
    assert.deepEqual(await stored(), [[], false, true, null, 13000, []], "and a blocked one after both");
    assert.deepEqual(await visit(withChoice, { loginFailed: true }), [[], true, null, "ok", null, []], "no number of unconfirmed reads lifts the choice");
    assert.deepEqual(await visit(withChoice, { loginFailed: true }), [[], true, null, "ok", null, []]);

    assert.deepEqual(await visit(withoutChoice), [[], false, true, "ok", 13000, []], "a run that ends usable confirms the read without the choice");
    assert.deepEqual(await visit(withChoice, { loginFailed: true }), [[], null, null, "ok", null, []], "and the next unread visit has nothing to keep");
    assert.deepEqual(await visit(withoutChoice), [[], false, null, "ok", 13000, []]);
  });

  test("dealer evidence remembers a card read without a colour choice once a run that read it ends usable", async () => {
    const { supplier, watches, sections, cards, dealer, run } = await setupSectionRuns("evidence-no-choice");
    const sectionA = [watches[0].documentId];
    const [url] = cards[0];
    const card = (inner) => `
      <a href="/logout/">Logout</a>
      <main class="catalog-block__right"><div id="catalog-list">
        <div class="productions-slider__card">
          <a href="${url}"><span class="prod-name">Кальян Hornet ECO 01</span></a>
          ${inner}
        </div>
      </div></main>`;
    const price = 'РРЦ: 999 грн <span class="opt-price--close">Ваша цена: 130 грн</span>';
    const withChoice = card(`<div class="opt-cat"><span class="prod-price__opt">${price}
      <div class="options-category"><select name="option[1]"><option value="7">Blue</option><option value="8">Red</option></select></div>
      <a class="btn-buy">Купить</a></span></div>`);
    const plain = card(`<span class="prod-price__opt">${price}</span><a class="btn-buy">Купить</a>`);
    const withoutCard = '<a href="/logout/">Logout</a><main class="catalog-block__right"><div id="catalog-list"></div></main>';
    const stored = async () => {
      const { options, dealerEvidence: check } = await itemOf(supplier, "10253");
      return [options, check.choice, check.noChoiceBefore ?? null, check.choiceBefore ?? null, check.runStatus, check.checkedCostKop];
    };
    const visit = async (html, options = {}) => {
      dealer.set(sections[0], html);
      const result = await run({ clock: tickingClock, watchDocumentIds: sectionA, ...options });
      assert.equal(result.status, "ok", JSON.stringify(result.reason));
      return stored();
    };
    const guestOnly = () => visit(plain, { loginFailed: true });
    const failing = async (html) => {
      dealer.set(sections[0], html);
      await assert.rejects(
        run({
          clock: tickingClock,
          watchDocumentIds: sectionA,
          within: async (crawl) => {
            assert.equal((await crawl()).status, "ok");
            throw new Error("failed after the card write");
          },
        }),
        /failed after the card write/
      );
      return stored();
    };

    dealer.set(sections[0], plain);
    const firstRun = await run({ clock: tickingClock, loginFailed: true });
    assert.deepEqual([firstRun.status, firstRun.crawl.warnings.map((warning) => warning.code)], ["ok", ["dealer-login-failed"]]);
    assert.deepEqual(await stored(), [[], null, null, null, "ok", null], "a first full run without the dealer view saw no dealer card");
    assert.deepEqual(await guestOnly(), [[], null, null, null, "ok", null], "and neither did the visit after it");

    assert.deepEqual(await failing(plain), [[], false, null, null, null, 13000], "a failed run read the dealer card without a choice");
    assert.deepEqual(await guestOnly(), [[], null, null, null, "ok", null], "which is no proof for the visit after it");

    assert.deepEqual(await visit(plain), [[], false, null, null, "ok", 13000], "a run that ends usable read it without a choice");
    assert.deepEqual(await guestOnly(), [[], null, true, null, "ok", null], "and the visit without the dealer view remembers that");
    assert.deepEqual(await failing(plain), [[], false, true, null, null, 13000], "through a failed run");
    assert.deepEqual(await guestOnly(), [[], null, true, null, "ok", null]);
    assert.deepEqual(await visit(withoutCard), [[], null, true, null, "ok", null], "and a dealer listing that left the card out");
    assert.deepEqual(await guestOnly(), [[], null, true, null, "ok", null], "however many visits follow");

    assert.deepEqual(await visit(withChoice), [[], true, null, null, "ok", 13000], "a choice on the dealer card ends the memory");
    assert.deepEqual(await guestOnly(), [[], true, null, null, "ok", null]);
    assert.deepEqual(await failing(plain), [[], false, null, true, null, 13000], "a failed read without the choice lifts nothing");
    assert.deepEqual(await guestOnly(), [[], true, null, null, "ok", null]);
    assert.deepEqual(await visit(plain), [[], false, null, true, "ok", 13000], "a confirmed one does");
    assert.deepEqual(await guestOnly(), [[], null, true, null, "ok", null], "and is remembered from then on");
  });

  test("dealer evidence takes no price, SKU or absence of a choice from a dealer card that was not read whole", async () => {
    const { supplier, sections, cards, dealer, run } = await setupSectionRuns("evidence-cut-card");
    const [url] = cards[0];
    const page = (...cardsOf) => `
      <a href="/logout/">Logout</a>
      <main class="catalog-block__right"><div id="catalog-list">${cardsOf.join("")}
      </div></main>`;
    const card = (cardUrl, inner) => `
        <div class="productions-slider__card">
          <a href="${cardUrl}"><span class="prod-name">Кальян Hornet ECO 01</span></a>
          <div class="prod-name--wrap"><span>Hornet</span></div>
          ${inner}
          <a class="btn-buy">Купить</a>
        </div>`;
    const priced = (cost) => `<span class="prod-price__opt">РРЦ: 999 грн <span class="opt-price--close">Ваша цена: ${cost} грн</span></span>`;
    const withTable = (cost, sku) => `<div class="opt-cat"><span class="prod-price__opt">РРЦ: 999 грн <span class="opt-price--close">Ваша цена: ${cost} грн</span>
          <div class="options-category"><table><tr><th>Цвет</th><th>Артикул</th></tr><tr><td>Синий</td><td>${sku}</td></tr></table></div></span></div>`;
    // What is left of a page when the response ends right after `mark`.
    const cutAfter = (html, mark) => {
      assert.ok(html.includes(mark), mark);
      return html.slice(0, html.indexOf(mark) + mark.length);
    };
    const plain = (cost) => page(card(url, priced(cost)));
    const afterName = cutAfter(plain(130), "<span>Hornet</span></div>");
    const afterPrice = (cost) => cutAfter(plain(cost), "грн</span></span>");
    const afterChoice = cutAfter(page(card(url, withTable(130, "817"))), '<div class="opt-cat">');
    const insideTable = cutAfter(page(card(url, withTable(130, "817"))), "<th>Артикул</th></tr>");
    const stored = async () => {
      const { costPrice, dealerEvidence: check } = await itemOf(supplier, "10253");
      const colors = check.colors.map(({ colorSku, skuStatus }) => [colorSku, skuStatus]);
      return [check.choice, check.noChoiceBefore ?? null, check.choiceBefore ?? null, check.checkedCostKop, check.priceScope, check.tableCheckedAt !== null, colors, costPrice];
    };
    const visit = async (html, { warnings = [], ...options } = {}) => {
      dealer.set(sections[0], html);
      const result = await run({ clock: tickingClock, ...options });
      assert.equal(result.status, "ok", JSON.stringify(result.reason));
      assert.deepEqual(result.crawl.warnings.map((warning) => warning.code), warnings);
      return stored();
    };
    const guestOnly = () => visit(plain(130), { loginFailed: true, warnings: ["dealer-login-failed"] });
    const incomplete = { warnings: ["kalyanchik-dealer-listing-incomplete"] };

    dealer.set(sections[0], plain(130));
    const firstRun = await run({ clock: tickingClock, loginFailed: true });
    assert.equal(firstRun.status, "ok", JSON.stringify(firstRun.reason));
    assert.deepEqual(await stored(), [null, null, null, null, "unknown", false, [], null]);

    assert.deepEqual(await visit(afterName, incomplete), [null, null, null, null, "unknown", false, [], null], "a card cut after its name shows no absence of a choice");
    assert.deepEqual(await guestOnly(), [null, null, null, null, "unknown", false, [], null], "and the visit after it has nothing to remember");
    assert.deepEqual(
      await visit(afterPrice(130)),
      [null, null, null, null, "unknown", false, [], 130],
      "a card cut after its price gives the stored cost as before, but no check of it and no absence of a choice"
    );
    assert.deepEqual(await guestOnly(), [null, null, null, null, "unknown", false, [], 130]);

    assert.deepEqual(await visit(afterChoice, incomplete), [true, null, null, null, "unknown", false, [], 130], "a choice shown before the cut is a choice");
    assert.deepEqual(await visit(insideTable), [true, null, null, null, "unknown", false, [], 130], "a table cut short gives no SKU and no table check");
    assert.deepEqual(await visit(afterPrice(130)), [true, null, null, null, "unknown", false, [], 130], "a cut card without the choice takes no known choice back");
    assert.deepEqual(await guestOnly(), [true, null, null, null, "unknown", false, [], 130]);

    assert.deepEqual(await visit(page(card(url, withTable(130, "817")))), [true, null, null, 13000, "card", true, [["817", "verified"]], 130], "the whole card with the table");
    assert.deepEqual(await visit(plain(130)), [false, null, true, 13000, "variant", true, [], 130], "the whole card without a choice lifts it");
    assert.deepEqual(await visit(afterPrice(125)), [null, true, null, null, "unknown", false, [], 125], "a cut card after that keeps the proven absence and checks no price");
    assert.deepEqual(await guestOnly(), [null, true, null, null, "unknown", false, [], 125]);
    assert.deepEqual(await visit(afterChoice, incomplete), [true, null, null, null, "unknown", false, [], 125], "a choice on a cut card ends the proven absence");
    assert.deepEqual(await guestOnly(), [true, null, null, null, "unknown", false, [], 125]);

    assert.deepEqual(await visit(plain(125)), [false, null, true, 12500, "variant", true, [], 125]);
    const second = cards[1][0];
    dealer.set(sections[1], page(card(second, priced(171)), cutAfter(card(url, priced(125)), "грн</span></span>")));
    assert.deepEqual(await visit(plain(125)), [false, true, null, 12500, "variant", true, [], 125], "a whole card in one section counts beside a cut one in another");
    dealer.set(sections[1], page(card(second, priced(171)), cutAfter(card(url, withTable(125, "817")), "<th>Артикул</th></tr>")));
    assert.deepEqual(await visit(plain(125)), [true, null, null, 12500, "card", true, [], 125], "and a choice the cut one shows is not lost beside it");
    const neighbour = (await itemOf(supplier, "10254")).dealerEvidence;
    assert.deepEqual([neighbour.choice, neighbour.checkedCostKop, neighbour.priceScope], [false, 17100, "variant"], "the whole card before a cut one keeps its own check");
  });

  // One dealer card as the listing gives it; `end` is its own closing tag as far as the response carried it.
  const hoseCard = (cardUrl, inner, end = "</div>") => `
        <div class="productions-slider__card">
          <a href="${cardUrl}"><span class="prod-name">Кальян Hornet ECO 01</span></a>
          ${inner}
          <a class="btn-buy">Купить</a>
        ${end}`;
  const hosePage = (...cardsOf) => `<a href="/logout/">Logout</a><main class="catalog-block__right"><div id="catalog-list">${cardsOf.join("")}`;
  const hosePrice = (cost) => `<span class="prod-price__opt">РРЦ: 999 грн <span class="opt-price--close">Ваша цена: ${cost} грн</span></span>`;
  const hoseTable = (cost, sku, note = "") => `<div class="opt-cat"><span class="prod-price__opt">РРЦ: 999 грн <span class="opt-price--close">Ваша цена: ${cost} грн</span>
          <div class="options-category">${note}<table><tr><th>Цвет</th><th>Артикул</th></tr><tr><td>Синий</td><td>${sku}</td></tr></table></div></span></div>`;
  // The stored check and cost of the first card after a run on the given dealer pages that raised `warnings`.
  const hoseVisits = async (name) => {
    const { supplier, sections, cards, dealer, run } = await setupSectionRuns(name);
    const stored = async (externalId = "10253") => {
      const { costPrice, dealerEvidence: check } = await itemOf(supplier, externalId);
      const colors = check.colors.map(({ colorSku, skuStatus }) => [colorSku, skuStatus]);
      return [check.choice, check.noChoiceBefore ?? null, check.choiceBefore ?? null, check.checkedCostKop, check.priceScope, check.tableCheckedAt !== null, colors, costPrice];
    };
    const visit = async (first, second, warnings = []) => {
      dealer.set(sections[0], first);
      dealer.set(sections[1], second);
      const result = await run({ clock: tickingClock });
      assert.equal(result.status, "ok", JSON.stringify(result.reason));
      assert.deepEqual(result.crawl.warnings.map((warning) => warning.code), warnings);
      return stored();
    };
    return { urls: cards.map(([url]) => url), stored, visit };
  };

  test("dealer evidence takes a card whose closing tag has no bracket for a card that was not read whole", async () => {
    const { urls: [url, second], stored, visit } = await hoseVisits("evidence-open-tag");
    const neighbour = hosePage(hoseCard(second, hosePrice(171)));
    const withChoice = hosePage(hoseCard(url, hoseTable(130, "817")));
    const chosen = [true, null, null, 13000, "card", true, [["817", "verified"]], 130];
    const plainRead = [false, null, true, 13000, "variant", true, [], 130];

    for (const end of ["</div", "</div ", "</div\n", "</div\t", '</div <a href="/next/">next</a>']) {
      assert.deepEqual(await visit(withChoice, neighbour), chosen);
      assert.deepEqual(
        await visit(hosePage(hoseCard(url, hosePrice(130), end)), neighbour),
        [true, null, null, null, "unknown", false, [], 130],
        `no absence of a choice and no checked price after ${JSON.stringify(end)}`
      );
    }
    for (const end of ["</div>", "</div >", "</div \n>"]) {
      assert.deepEqual(await visit(withChoice, neighbour), chosen);
      assert.deepEqual(await visit(hosePage(hoseCard(url, hosePrice(130), end)), neighbour), plainRead, `the card is whole with ${JSON.stringify(end)}`);
    }
    assert.deepEqual(
      await visit(hosePage(hoseCard(url, hosePrice(125), "</div ")), neighbour),
      [null, true, null, null, "unknown", false, [], 125],
      "after a proven absence such a card keeps it and checks no price; the stored cost follows the listing as before"
    );
    assert.deepEqual(
      await visit(hosePage(hoseCard(second, hosePrice(171)), hoseCard(url, hosePrice(125), "</div ")), neighbour),
      [null, true, null, null, "unknown", false, [], 125],
      "behind a whole card of the same listing too"
    );
    assert.deepEqual((await stored("10254")).slice(0, 6), [false, true, null, 17100, "variant", true], "the whole cards beside it keep their own check");
  });

  test("dealer evidence lets a cut copy of a card dispute its whole copy and add nothing to it", async () => {
    const { urls: [url, second], stored, visit } = await hoseVisits("evidence-cut-copy");
    const surcharge = "<span>Доплата +20 грн</span>";
    const whole = hosePage(hoseCard(url, hoseTable(130, "817")));
    const neighbour = hoseCard(second, hosePrice(171));
    // The second section: a whole card and the copy of the first card as far as `mark`.
    const copy = (inner, mark = "</table></div>") => {
      const card = hoseCard(url, inner);
      assert.ok(card.includes(mark), mark);
      return hosePage(neighbour, card.slice(0, card.indexOf(mark) + mark.length));
    };
    const read = (scope, colors, cost = 13000) => [true, null, null, cost, scope, true, colors, 130];
    const verified = read("card", [["817", "verified"]]);
    const review = [[null, "review"]];

    assert.deepEqual(await visit(whole, hosePage(neighbour)), verified);
    assert.deepEqual(await visit(whole, copy(hoseTable(130, "817"))), verified, "a cut copy that shows the same changes nothing");
    assert.deepEqual(await visit(whole, copy(hoseTable(130, "817", surcharge))), read("variantRequired", [["817", "verified"]]), "a surcharge on the cut copy takes the card price out, not the SKU");
    assert.deepEqual(await visit(whole, copy(hoseTable(130, "818"))), read("card", review), "another SKU on the cut copy sends the SKU to a check, not the price");
    assert.deepEqual(await visit(whole, copy(hoseTable(130, "818", surcharge))), read("variantRequired", review), "both at once do both");
    assert.deepEqual(await visit(whole, hosePage(neighbour)), verified, "without the copy the whole card stands as before");

    for (const mark of ["<td>Синий</td><td>", "<td>Синий</td><td>8", "<td>Синий</td><td>818", "<td>Синий</td><td>818</td"]) {
      assert.deepEqual(await visit(whole, copy(hoseTable(130, "818"), mark)), verified, `a SKU cell cut after ${mark} is not read`);
    }
    for (const mark of ["<td>Синий</td><td>818</td>", "<td>818</td></tr>"]) {
      assert.deepEqual(await visit(whole, copy(hoseTable(130, "818"), mark)), read("card", review), `a row with both cells closed is: ${mark}`);
    }
    assert.deepEqual(await visit(whole, copy(hoseTable(130, "817"), "<td>Синий</td><td>817</td>")), verified, "the same SKU in such a row disputes nothing");

    // With the SKU column first a SKU alone names no colour and is no amount.
    const turn = (html) =>
      html.replace("<th>Цвет</th><th>Артикул</th>", "<th>Артикул</th><th>Цвет</th>").replace(/<td>Синий<\/td><td>(\d*)<\/td>/, "<td>$1</td><td>Синий</td>");
    const unclear = "<span>170 грн</span>";
    for (const first of [whole, turn(whole)]) {
      assert.deepEqual(await visit(first, hosePage(neighbour)), verified);
      for (const [sku, mark] of [["817", "<td>817</td>"], ["817", "<td>81"], ["818", "<td>818</td>"], ["818", "<td>818</td><td>Син"]]) {
        assert.deepEqual(await visit(first, copy(turn(hoseTable(130, sku)), mark)), verified, `a SKU without its colour changes nothing: ${mark}`);
      }
      for (const mark of ["<td>818</td><td>Синий</td>", "<td>Синий</td></tr>"]) {
        assert.deepEqual(await visit(first, copy(turn(hoseTable(130, "818")), mark)), read("card", review), `another SKU beside its colour is a dispute: ${mark}`);
      }
      assert.deepEqual(
        await visit(first, copy(turn(hoseTable(130, "817", surcharge)), "<td>817</td>")),
        read("variantRequired", [["817", "verified"]]),
        "a surcharge before the table asks for the price of the colour"
      );
      assert.deepEqual(
        await visit(first, copy(turn(hoseTable(130, "817", unclear)), "<td>817</td>")),
        read("unknown", [["817", "verified"]]),
        "an unclear amount before the table leaves the price unconfirmed"
      );
    }
    assert.deepEqual(await visit(whole, hosePage(neighbour)), verified);

    const unlabelled = hosePage(hoseCard(url, hoseTable(130, "")));
    assert.deepEqual(await visit(unlabelled, hosePage(neighbour)), read("card", [[null, "missing"]]));
    assert.deepEqual(await visit(unlabelled, copy(hoseTable(130, "817"))), read("card", [[null, "missing"]]), "the cut copy fills no SKU the whole card lacks");
    assert.deepEqual(await visit(hosePage(hoseCard(url, hosePrice(130))), copy(hoseTable(130, "817"))), read("card", []), "of a choice it shows only that there is one");

    assert.deepEqual(
      await visit(whole, copy(hoseTable(125, "817")), ["kalyanchik-dealer-listing-incomplete"]),
      read("unknown", [["817", "verified"]], null),
      "two dealer prices of one card confirm none, as before, and leave the SKU"
    );
    assert.deepEqual(await visit(whole, hosePage(neighbour)), verified);
    assert.deepEqual((await stored("10254")).slice(0, 6), [false, true, null, 17100, "variant", true], "the whole card beside the cut copy keeps its own check");
  });

  // The first card with two colours in either column order, and a copy of it cut after `mark` behind the whole neighbour.
  const twoColourHose = async (name) => {
    const { urls: [url, second], stored, visit } = await hoseVisits(name);
    const neighbour = hosePage(hoseCard(second, hosePrice(171)));
    const twoColours = (html) => html.replace("</tr></table>", "</tr><tr><td>Красный</td><td>900</td></tr></table>");
    const turn = (html) =>
      html.replace("<th>Цвет</th><th>Артикул</th>", "<th>Артикул</th><th>Цвет</th>").replace(/<td>(Синий|Красный)<\/td><td>(.*?)<\/td>/g, "<td>$2</td><td>$1</td>");
    const asIs = (html) => html;
    const page = (sku, order = asIs) => hosePage(hoseCard(url, order(twoColours(hoseTable(130, sku)))));
    const copy = (inner, mark) => {
      const card = hoseCard(url, inner);
      assert.ok(card.includes(mark), mark);
      return hosePage(hoseCard(second, hosePrice(171)), card.slice(0, card.indexOf(mark) + mark.length));
    };
    const read = (scope, colors) => [true, null, null, 13000, scope, true, colors, 130];
    return { stored, visit, neighbour, turn, asIs, page, copy, read };
  };

  test("dealer evidence leaves out a SKU that shares its cell with an amount and keeps the card price out of the check", async () => {
    const { stored, visit, neighbour, turn, asIs, page, copy, read } = await twoColourHose("evidence-mixed-sku");
    const both = [["817", "verified"], ["900", "verified"]];
    const left = [[null, "review"], ["900", "verified"]];
    const charge = "<b>817</b><div>Доплата +20 грн</div>";
    const amount = "<b>817</b><div>170 грн</div>";

    for (const order of [asIs, turn]) {
      assert.deepEqual(await visit(page("817", order), neighbour), read("card", both));
      for (const [sku, scope] of [["817 Доплата +20 грн", "variantRequired"], [charge, "variantRequired"], ["817 170 грн", "unknown"], [amount, "unknown"]]) {
        assert.deepEqual(await visit(page(sku, order), neighbour), read(scope, left), `the SKU of that colour alone is left out: ${sku}`);
      }
      for (const sku of ["00817-Z", "+50"]) {
        assert.deepEqual(await visit(page(sku, order), neighbour), read("card", [[sku, "verified"], ["900", "verified"]]), `a code without an amount is a SKU: ${sku}`);
      }
    }

    const whole = page("817");
    assert.deepEqual(await visit(whole, copy(turn(hoseTable(130, "817")), "<td>817</td>")), read("card", both));
    assert.deepEqual(
      await visit(whole, copy(turn(hoseTable(130, charge)), `<td>${charge}</td>`)),
      read("variantRequired", both),
      "a surcharge in the SKU cell of a row left open takes the card price out and, without its colour, no SKU"
    );
    assert.deepEqual(await visit(whole, copy(turn(hoseTable(130, amount)), `<td>${amount}</td>`)), read("unknown", both), "an amount there leaves the price unconfirmed");
    assert.deepEqual(await visit(whole, copy(hoseTable(130, charge), `<td>Синий</td><td>${charge}`)), read("variantRequired", both), "a SKU cell that was not closed disputes no SKU");
    assert.deepEqual(await visit(whole, copy(turn(hoseTable(130, charge)), `<td>${charge}</td><td>Синий</td>`)), read("variantRequired", left), "beside its colour it takes the SKU out too");
    assert.deepEqual(await visit(whole, copy(hoseTable(130, "817 170 грн"), "<td>817 170 грн</td>")), read("unknown", left));
    assert.deepEqual(await visit(whole, neighbour), read("card", both), "without the copy the whole card stands as before");
    assert.deepEqual((await stored("10254")).slice(0, 6), [false, true, null, 17100, "variant", true], "the whole card beside it keeps its own check");
  });

  test("dealer evidence reads an amount in a SKU cell as the cell shows it and keeps a code that holds the letters of a currency", async () => {
    const { stored, visit, neighbour, turn, asIs, page, copy, read } = await twoColourHose("evidence-shown-amount");
    const both = [["817", "verified"], ["900", "verified"]];
    const left = [[null, "review"], ["900", "verified"]];
    const code = (sku) => [[sku, "verified"], ["900", "verified"]];
    const charge = "817 <b>+20</b><span hidden>old</span> грн";
    const amount = "817 170<span hidden>old</span>грн";
    const whole = page("817");
    const seen = {};
    const expected = {};
    const check = async (label, first, second, result) => {
      seen[label] = await visit(first, second);
      expected[label] = result;
    };

    for (const [name, order] of [["colour first", asIs], ["SKU first", turn]]) {
      await check(`${name}: a number alone`, page("817", order), neighbour, read("card", both));
      await check(`${name}: a surcharge shown across a fragment that is not rendered`, page(charge, order), neighbour, read("variantRequired", left));
      await check(`${name}: an amount shown across such a fragment`, page(amount, order), neighbour, read("unknown", left));
      await check(`${name}: a surcharge only the markup holds`, page("817<span hidden> +20 грн</span>", order), neighbour, read("variantRequired", both));
      for (const sku of ["AQUAH2O-817", "817UAHtest", "00817-Z"]) await check(`${name}: the code ${sku}`, page(sku, order), neighbour, read("card", code(sku)));
      await check(`${name}: a code across inline tags`, page("AQ<b>UAH</b>2O-817", order), neighbour, read("card", code("AQUAH2O-817")));
      for (const sku of ["817 грн170", "817 170грн", "817 UAH170", "817 170UAH"]) await check(`${name}: the amount in ${sku}`, page(sku, order), neighbour, read("unknown", left));
      await check(`${name}: the surcharge in 817 +20грн`, page("817 +20грн", order), neighbour, read("variantRequired", left));
    }
    await check("a cut SKU cell with the surcharge, without its colour", whole, copy(turn(hoseTable(130, charge)), `<td>${charge}</td>`), read("variantRequired", both));
    await check("a cut SKU cell with the amount, without its colour", whole, copy(turn(hoseTable(130, amount)), `<td>${amount}</td>`), read("unknown", both));
    await check("a SKU cell with the surcharge that was not closed", whole, copy(hoseTable(130, charge), `<td>Синий</td><td>${charge}`), read("variantRequired", both));
    await check("the surcharge beside its colour in a row left open", whole, copy(turn(hoseTable(130, charge)), `<td>${charge}</td><td>Синий</td>`), read("variantRequired", left));
    await check("the amount beside its colour in a row left open", whole, copy(hoseTable(130, amount), `<td>${amount}</td>`), read("unknown", left));
    await check("a cut code that holds the letters of a currency", whole, copy(turn(hoseTable(130, "817UAHtest")), "<td>817UAHtest</td>"), read("card", both));
    await check("without the copy", whole, neighbour, read("card", both));

    assert.deepEqual(seen, expected);
    assert.deepEqual((await stored("10254")).slice(0, 6), [false, true, null, 17100, "variant", true], "the whole card beside it keeps its own check");
  });

  test("dealer evidence marks a card without a check whose ID changed under the crawl", async (t) => {
    const hoses = [[`${dealerBase}10253_shlang_hornet_silikon/`, 220], [`${dealerBase}10254_shlang_hornet_soft_touch/`, 350]];
    const idOf = (url) => new URL(url).pathname.slice(1).split("_")[0];
    // One section with two hoses; `edit.next` runs once inside the next crawl, after it loaded the stored items.
    const setupHoses = async (name) => {
      const listingUrl = `${dealerBase}component/${name}/`;
      const edit = { next: null };
      const editOnce = async () => {
        const pending = edit.next;
        edit.next = null;
        await pending?.();
      };
      const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async (url) => {
        await editOnce();
        return { url, text: dealerPage(idOf(url), url, hoses.find(([cardUrl]) => cardUrl === url)[1]) };
      }, editOnce);
      const list = (cards) => {
        guest.set(listingUrl, dealerListing(cards));
        dealer.set(listingUrl, dealerListing(cards.map(([url]) => [url, 130]), { signedIn: true }));
      };
      list(hoses);
      const rowOf = (id) => strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { id } });
      const renumber = (row, externalId) => () => strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: row.documentId, data: { externalId } });
      const withoutCheck = (row) => strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: row.id }, data: { dealerEvidence: null } });
      const crawled = async (options) => {
        const result = await run({ clock: tickingClock, ...options });
        assert.equal(result.status, "ok", JSON.stringify(result.reason));
        assert.equal(edit.next, null, "the edit ran during the crawl");
        return result;
      };
      return { supplier, edit, list, rowOf, renumber, withoutCheck, crawled };
    };
    // The visit of a full run that ended usable: confirmed with the ID that run stored on its supplier.
    const visitOf = async (supplier, externalId, { startedAt: runAt, crawl }) => {
      const { dealerFullRunId } = await strapi.db.query(SUPPLIER_UID).findOne({ select: ["dealerFullRunId"], where: { id: supplier.id } });
      assert.match(dealerFullRunId, UUID);
      return {
        supplierDocumentId: supplier.documentId,
        adapter: "kalyanchik-opt",
        externalId,
        runAt,
        visitAt: crawl.startedAt,
        priceCheckedAt: null,
        checkedCostKop: null,
        priceScope: "unknown",
        tableCheckedAt: null,
        colors: [],
        stormSku: null,
        choice: null,
        fullRunId: dealerFullRunId,
        runStatus: "ok",
      };
    };
    const kept = ({ costPrice, inStock, lastSeenAt, lastPageAt, missedRuns, state, url }) =>
      [Number(costPrice), inStock, new Date(lastSeenAt).toISOString(), lastPageAt && new Date(lastPageAt).toISOString(), missedRuns, state, url];

    await t.test("a dealer card the run lists", async () => {
      const { supplier, edit, rowOf, renumber, withoutCheck, crawled } = await setupHoses("evidence-renumbered-listed");
      await crawled();
      const [first, second] = [await itemOf(supplier, "10253"), await itemOf(supplier, "10254")];
      assert.deepEqual([first.dealerEvidence.checkedCostKop, second.dealerEvidence.checkedCostKop], [13000, 13000]);

      await withoutCheck(first);
      edit.next = renumber(first, "10255");
      const run = await crawled();
      const renumbered = await rowOf(first.id);
      assert.equal(renumbered.externalId, "10255");
      assert.deepEqual(renumbered.dealerEvidence, await visitOf(supplier, "10253", run), "the visit names the ID the run read, not the new one");
      assert.deepEqual(kept(renumbered), kept(first), "nothing else of the card is written");
      assert.equal(run.crawl.watches[0].counts.writeErrors, 0);

      const before = await rowOf(second.id);
      assert.deepEqual([before.dealerEvidence.runAt, before.dealerEvidence.checkedCostKop], [run.startedAt, 13000]);
      edit.next = renumber(second, "10256");
      await crawled();
      const checked = await rowOf(second.id);
      assert.equal(checked.externalId, "10256");
      assert.deepEqual(
        checked.dealerEvidence,
        before.dealerEvidence,
        "a card that has a check keeps it unchanged: it already names the old ID"
      );
    });

    await t.test("a dealer card the run no longer lists", async () => {
      const { supplier, edit, list, rowOf, renumber, withoutCheck, crawled } = await setupHoses("evidence-renumbered-unlisted");
      await crawled();
      const first = await itemOf(supplier, "10253");
      await withoutCheck(first);
      list([hoses[1]]);
      edit.next = renumber(first, "10255");
      const run = await crawled();
      const renumbered = await rowOf(first.id);
      assert.deepEqual(renumbered.dealerEvidence, await visitOf(supplier, "10253", run));
      assert.deepEqual(kept(renumbered), kept(first), "the miss is still not counted for a card under another ID");
    });

    await t.test("a card of a crawl without the dealer view", async () => {
      const { supplier, edit, list, rowOf, renumber, withoutCheck, crawled } = await setupHoses("evidence-renumbered-guest");
      await crawled({ useDealer: false });
      await linkProduct(supplier, "10254");
      const first = await itemOf(supplier, "10253");
      assert.equal(first.dealerEvidence.externalId, "10253", "a guest crawl of a dealer supplier still marks its visits");
      await withoutCheck(first);
      list([hoses[1]]);
      edit.next = renumber(first, "10255");
      const run = await crawled({ useDealer: false });
      const renumbered = await rowOf(first.id);
      assert.deepEqual(renumbered.dealerEvidence, await visitOf(supplier, "10253", run));
      assert.equal(renumbered.missedRuns, 1, "the miss of such a crawl is counted as before");
    });
  });

  test("dealer evidence accepts a newer targeted check", async () => {
    const { supplier, watches, sections, cards, dealer, edit, run, dealerSection, supplierRow } = await setupSectionRuns("evidence-section");

    const fullRun = await run({ clock: tickingClock });
    assert.equal(fullRun.status, "ok", JSON.stringify(fullRun.reason));
    const beforeTargeted = await supplierRow();
    const checkedBefore = await evidenceOf(supplier, "10253");
    const untouchedBefore = await evidenceOf(supplier, "10254");
    assert.equal(new Date(beforeTargeted.lastFullRunAt).toISOString(), fullRun.startedAt);
    assert.deepEqual([checkedBefore, untouchedBefore].map((item) => item.dealerEvidence.runAt), [fullRun.startedAt, fullRun.startedAt]);
    assert.deepEqual([checkedBefore, untouchedBefore].map((item) => item.dealerEvidence.colors[0].colorSku), ["817", "B-01"]);

    dealer.set(sections[0], dealerSection(cards[0], 120, "00817-B"));
    dealer.set(sections[1], dealerSection(cards[1], 160, "B-02"));
    const targetedRun = await run({ clock: tickingClock, watchDocumentIds: [watches[0].documentId] });
    assert.equal(targetedRun.status, "ok", JSON.stringify(targetedRun.reason));
    assert.equal(targetedRun.crawl.partialRun, true);
    const afterTargeted = await supplierRow();
    const targeted = await evidenceOf(supplier, "10253");
    const untouchedAfter = await evidenceOf(supplier, "10254");

    assert.equal(targeted.dealerEvidence.runAt, targetedRun.startedAt);
    assert.equal(new Date(afterTargeted.lastFullRunAt).getTime(), new Date(beforeTargeted.lastFullRunAt).getTime());
    assert.equal(new Date(afterTargeted.lastRunAt).toISOString(), targetedRun.startedAt);
    assert.deepEqual(untouchedAfter.dealerEvidence, untouchedBefore.dealerEvidence);
    assert.match(beforeTargeted.dealerFullRunId, UUID);
    assert.deepEqual(
      [checkedBefore.dealerEvidence.fullRunId, untouchedBefore.dealerEvidence.fullRunId, targeted.dealerEvidence.fullRunId, afterTargeted.dealerFullRunId],
      Array(4).fill(beforeTargeted.dealerFullRunId),
      "the full run puts its ID on its checks, the targeted check takes the same one and the supplier keeps it"
    );
    assert.deepEqual([untouchedAfter.costPrice, untouchedAfter.costChangedAt], [untouchedBefore.costPrice, untouchedBefore.costChangedAt]);
    assert.deepEqual(
      [targeted.costPrice, targeted.dealerEvidence.checkedCostKop, targeted.dealerEvidence.colors[0].colorSku],
      [120, 12000, "00817-B"]
    );
    assert.ok(Date.parse(targeted.dealerEvidence.priceCheckedAt) > Date.parse(untouchedAfter.dealerEvidence.priceCheckedAt));
    assert.ok(Date.parse(targeted.dealerEvidence.runAt) > Date.parse(new Date(afterTargeted.lastFullRunAt).toISOString()));

    const storedMeanwhile = "5d0c9a4e-7b1f-4c62-8a3d-2e9f6b1c0d47";
    edit.next = () => strapi.db.query(SUPPLIER_UID).update({ where: { id: supplier.id }, data: { dealerFullRunId: storedMeanwhile } });
    const laterRun = await run({ clock: tickingClock, watchDocumentIds: [watches[0].documentId] });
    assert.equal(laterRun.status, "ok", JSON.stringify(laterRun.reason));
    assert.deepEqual(
      [
        (await evidenceOf(supplier, "10253")).dealerEvidence.fullRunId,
        (await evidenceOf(supplier, "10254")).dealerEvidence.fullRunId,
        (await supplierRow()).dealerFullRunId,
      ],
      [storedMeanwhile, beforeTargeted.dealerFullRunId, storedMeanwhile],
      "a targeted check takes the ID stored when its run ends, not the one the run started with"
    );
  });

  test("dealer evidence is confirmed only by the finished run that wrote it", async (t) => {
    const { supplier, watches, sections, cards, guest, dealer, edit, run, interrupted, dealerSection, supplierRow } = await setupSectionRuns("evidence-confirm");
    const [sectionA, sectionB] = watches.map((watch) => [watch.documentId]);
    const state = async () => {
      const read = async (externalId) => {
        const { dealerEvidence } = await itemOf(supplier, externalId);
        return [dealerEvidence.runAt, dealerEvidence.runStatus];
      };
      return { a: await read("10253"), b: await read("10254") };
    };
    const marks = async () => {
      const read = async (externalId) => typeof (await itemOf(supplier, externalId)).dealerEvidence.runOwner;
      return [await read("10253"), await read("10254")];
    };
    const confirmations = async (work) => {
      const statements = [];
      const listen = ({ sql }) => /jsonb_set/.test(sql) && statements.push(sql);
      strapi.db.connection.client.on("query", listen);
      try {
        return { result: await work(), statements };
      } finally {
        strapi.db.connection.client.removeListener("query", listen);
      }
    };

    const { result: fullRun, statements } = await confirmations(() => run({ clock: tickingClock }));
    assert.equal(fullRun.status, "ok", JSON.stringify(fullRun.reason));
    assert.deepEqual(await state(), { a: [fullRun.startedAt, "ok"], b: [fullRun.startedAt, "ok"] });
    assert.equal(statements.length, 1, "one statement confirms every card of the run");
    assert.deepEqual(await marks(), ["undefined", "undefined"], "a confirmed check no longer names a run");
    let confirmed = await state();

    await t.test("a run that fails after its card writes stays unconfirmed when another run starts and ends", async () => {
      dealer.set(sections[0], dealerSection(cards[0], 120, "00817-B"));
      dealer.set(sections[1], dealerSection(cards[1], 160, "B-02"));
      let failedAt = null;
      const failing = confirmations(() => run({
        clock: tickingClock,
        watchDocumentIds: sectionA,
        within: async (crawl, startedAt) => {
          failedAt = startedAt.toISOString();
          assert.equal((await crawl()).status, "ok");
          throw new Error("failed after the card write");
        },
      }));
      await assert.rejects(failing, /failed after the card write/);
      const written = await evidenceOf(supplier, "10253");
      assert.deepEqual(
        [written.costPrice, written.dealerEvidence.checkedCostKop, written.dealerEvidence.colors[0].colorSku],
        [120, 12000, "00817-B"],
        "the failed run did write the card"
      );
      assert.deepEqual(await state(), { a: [failedAt, null], b: confirmed.b });
      assert.deepEqual(await marks(), ["string", "undefined"], "the check of the failed run still names it");
      const afterFailure = await supplierRow();
      assert.equal(afterFailure.lastRunStatus, "failed");
      assert.match(afterFailure.dealerFullRunId, UUID);
      assert.equal(written.dealerEvidence.fullRunId, afterFailure.dealerFullRunId, "the visit keeps the full run the card counted for");

      let whileNextRuns = null;
      edit.next = async () => {
        whileNextRuns = await state();
      };
      const next = await run({ clock: tickingClock, watchDocumentIds: sectionB });
      assert.equal(next.status, "ok", JSON.stringify(next.reason));
      assert.deepEqual(whileNextRuns, { a: [failedAt, null], b: confirmed.b }, "the start of another run confirms nothing");
      assert.deepEqual(await state(), { a: [failedAt, null], b: [next.startedAt, "ok"] }, "a run confirms only its own cards");

      const again = await run({ clock: tickingClock, watchDocumentIds: sectionA });
      assert.equal(again.status, "ok", JSON.stringify(again.reason));
      confirmed = await state();
      assert.deepEqual(confirmed, { a: [again.startedAt, "ok"], b: [next.startedAt, "ok"] }, "an earlier good check outlives a later one");
    });

    await t.test("a failed run stays unconfirmed when the next run starts at the very same time and ends usable", async () => {
      let failedAt = null;
      await assert.rejects(run({
        clock: tickingClock,
        watchDocumentIds: sectionA,
        within: async (crawl, startedAt) => {
          failedAt = startedAt;
          assert.equal((await crawl()).status, "ok");
          throw new Error("failed after the card write");
        },
      }), /failed after the card write/);
      const sameTime = failedAt.toISOString();
      assert.deepEqual(await state(), { a: [sameTime, null], b: confirmed.b });

      const { result: next, statements: written } = await confirmations(() => run({ clock: () => new Date(failedAt), watchDocumentIds: sectionB }));
      assert.deepEqual([next.status, next.startedAt], ["ok", sameTime], JSON.stringify(next.reason));
      assert.equal(written.length, 1);
      assert.deepEqual(await state(), { a: [sameTime, null], b: [sameTime, "ok"] }, "the same start time does not make the failed run's check this run's own");
      confirmed = await state();
    });

    await t.test("a blocked run confirms nothing", async () => {
      let blockedAt = null;
      const { result: outcome, statements: written } = await confirmations(() => run({
        clock: tickingClock,
        watchDocumentIds: sectionA,
        within: async (crawl, startedAt) => {
          blockedAt = startedAt.toISOString();
          return { ...(await crawl()), status: "blocked" };
        },
      }));
      assert.deepEqual([outcome.locked, outcome.value.status], [true, "blocked"]);
      assert.deepEqual(await state(), { a: [blockedAt, null], b: confirmed.b });
      assert.equal((await supplierRow()).lastRunStatus, "blocked");
      assert.deepEqual(written, []);
    });

    await t.test("a run that lost its lock to a takeover confirms nothing, and neither does the run that took it", async () => {
      let lostAt = null;
      let lostOwner = null;
      let endTaker = null;
      const outcome = await run({
        clock: tickingClock,
        watchDocumentIds: sectionA,
        within: async (crawl, startedAt, ownership) => {
          const result = await crawl();
          lostAt = startedAt.toISOString();
          lostOwner = ownership.token;
          endTaker = await takeOver(strapi, supplier, { startedAt });
          return result;
        },
      });
      assert.equal(outcome.value.status, "ok");
      assert.deepEqual(await state(), { a: [lostAt, null], b: confirmed.b });
      const taken = await supplierRow();
      assert.deepEqual([taken.lastRunStatus, new Date(taken.lastRunAt).toISOString()], ["running", lostAt], "the taker started at the very same time");
      assert.ok(taken.runOwner && taken.runOwner !== lostOwner && new Date(taken.runLeaseUntil).getTime() > Date.now(), "the taker's lock is left alone");

      const { statements: written } = await confirmations(endTaker);
      assert.equal(written.length, 1, "the taker ends usable and confirms the checks of its own");
      assert.equal((await supplierRow()).lastRunStatus, "ok");
      assert.deepEqual(await state(), { a: [lostAt, null], b: confirmed.b }, "the taker's good end confirms nothing of the run it took over");
      assert.equal((await itemOf(supplier, "10253")).dealerEvidence.runOwner, lostOwner);
    });

    await t.test("a run interrupted by a restart confirms nothing", async () => {
      let startedAt = null;
      const outcome = await interrupted({ clock: tickingClock, watchDocumentIds: sectionA }, async (at) => {
        startedAt = at.toISOString();
        assert.deepEqual(await state(), { a: [startedAt, null], b: confirmed.b });
      });
      assert.equal(outcome.value.status, "ok");
      assert.deepEqual(await state(), { a: [startedAt, null], b: confirmed.b });
      assert.equal((await supplierRow()).lastRunStatus, "failed", "the run that ended after the restart does not overwrite it");
    });

    await t.test("a partial run confirms the cards of its good sections", async () => {
      const listing = guest.get(sections[1]);
      guest.set(sections[1], "not a listing");
      const partial = await run({ clock: tickingClock });
      guest.set(sections[1], listing);
      assert.equal(partial.status, "partial", JSON.stringify(partial.reason));
      assert.deepEqual(await state(), { a: [partial.startedAt, "partial"], b: confirmed.b });
      assert.equal((await supplierRow()).lastFullRunStatus, "partial");
    });

    await t.test("a crawl under its own lock confirms its cards", async () => {
      const crawled = await run({ clock: tickingClock, crawlOnly: true });
      assert.equal(crawled.status, "ok", JSON.stringify(crawled.reason));
      assert.deepEqual(await state(), { a: [crawled.startedAt, "ok"], b: [crawled.startedAt, "ok"] });
    });

    await t.test("a check of the same run and time on another supplier's card or in another supplier's name stays unconfirmed", async () => {
      const { supplier: other } = await setup({ watches: [] });
      const strays = [];
      let runAt = null;
      let runOwner = null;
      const full = await run({
        clock: tickingClock,
        within: async (crawl, startedAt, ownership) => {
          runAt = startedAt.toISOString();
          runOwner = ownership.token;
          const stray = (owner, named, externalId) => strapi.documents(SUPPLIER_ITEM_UID).create({
            data: {
              supplier: owner.documentId,
              externalId,
              url: `${dealerBase}${externalId}_stray/`,
              name: `Stray ${externalId}`,
              dealerEvidence: { supplierDocumentId: named.documentId, adapter: "kalyanchik-opt", externalId, runAt, runOwner, runStatus: null },
            },
          });
          strays.push(await stray(other, other, "99001"), await stray(supplier, other, "99002"), await stray(other, supplier, "99003"));
          return crawl();
        },
      });
      assert.deepEqual([full.locked, full.value.status], [true, "ok"], JSON.stringify(full.value?.reason));
      assert.deepEqual(await state(), { a: [runAt, "ok"], b: [runAt, "ok"] });
      for (const { documentId } of strays) {
        const { dealerEvidence } = await strapi.db.query(SUPPLIER_ITEM_UID).findOne({ where: { documentId } });
        assert.deepEqual([dealerEvidence.runAt, dealerEvidence.runOwner, dealerEvidence.runStatus], [runAt, runOwner, null]);
      }
    });
  });

  test("dealer evidence confirmation that the database refuses is rolled back and the run status is saved alone", async () => {
    const { supplier, run, supplierRow } = await setupSectionRuns("evidence-rollback");
    const state = async () => {
      const rows = await Promise.all(["10253", "10254"].map((externalId) => itemOf(supplier, externalId)));
      return rows.map(({ dealerEvidence }) => [dealerEvidence.runAt, dealerEvidence.runStatus]);
    };
    const stamps = async () => {
      const rows = await Promise.all(["10253", "10254"].map((externalId) => itemOf(supplier, externalId)));
      return rows.map(({ dealerEvidence }) => dealerEvidence.fullRunId);
    };
    const first = await run({ clock: tickingClock });
    assert.equal(first.status, "ok", JSON.stringify(first.reason));
    assert.deepEqual(await state(), [[first.startedAt, "ok"], [first.startedAt, "ok"]]);
    const firstId = (await supplierRow()).dealerFullRunId;
    assert.match(firstId, UUID);
    assert.deepEqual(await stamps(), [firstId, firstId]);

    const knex = strapi.db.connection;
    const items = strapi.db.metadata.get(SUPPLIER_ITEM_UID);
    const suppliers = strapi.db.metadata.get(SUPPLIER_UID);
    const evidenceColumn = items.attributes.dealerEvidence.columnName;
    const statusColumn = suppliers.attributes.lastRunStatus.columnName;
    // The second card of the confirming statement is refused, and every committed final status is recorded.
    await knex.raw("create table release_probe (status text)");
    await knex.raw(`create function refuse_confirmation() returns trigger language plpgsql as $$ begin
      if new."${evidenceColumn}"->>'runStatus' is not null and new."${evidenceColumn}"->>'externalId' = '10254' then
        raise exception 'confirmation refused';
      end if;
      return new;
    end $$`);
    await knex.raw("create trigger refuse_confirmation before update on ?? for each row execute function refuse_confirmation()", [items.tableName]);
    await knex.raw(`create function probe_status() returns trigger language plpgsql as $$ begin
      insert into release_probe values (new."${statusColumn}");
      return new;
    end $$`);
    await knex.raw(
      `create trigger probe_status after update on ?? for each row when (new.id = ${Number(supplier.id)} and new."${statusColumn}" <> 'running') execute function probe_status()`,
      [suppliers.tableName]
    );
    const dropProbes = async () => {
      await knex.raw("drop trigger if exists refuse_confirmation on ??", [items.tableName]);
      await knex.raw("drop trigger if exists probe_status on ??", [suppliers.tableName]);
      await knex.raw("drop function if exists refuse_confirmation()");
      await knex.raw("drop function if exists probe_status()");
      await knex.raw("drop table if exists release_probe");
    };

    const errors = [];
    const statements = [];
    const logError = strapi.log.error;
    const listen = ({ sql }) => {
      if (/^rollback/i.test(sql)) statements.push("rollback");
      else if (/jsonb_set/.test(sql)) statements.push("confirm");
      else if (new RegExp(`^update (?:"[^"]+"\\.)?"${suppliers.tableName}" set "${statusColumn}"`).test(sql)) statements.push("status");
    };
    try {
      strapi.log.error = (message) => errors.push(String(message));
      strapi.db.connection.client.on("query", listen);
      let refused;
      try {
        refused = await run({ clock: tickingClock });
      } finally {
        strapi.db.connection.client.removeListener("query", listen);
        strapi.log.error = logError;
      }
      assert.equal(refused.status, "ok", JSON.stringify(refused.reason));
      assert.deepEqual(
        statements.slice(-4),
        ["status", "confirm", "rollback", "status"],
        "the status and the confirmation share one transaction, then the status is written alone"
      );
      assert.deepEqual(
        (await knex("release_probe").select("status")).map(({ status }) => status),
        ["ok"],
        "the status write of the refused transaction was rolled back, the later one committed"
      );
      assert.deepEqual(await state(), [[refused.startedAt, null], [refused.startedAt, null]], "no card of the refused statement is confirmed");
      const saved = await supplierRow();
      assert.deepEqual(
        [saved.lastRunStatus, new Date(saved.lastRunAt).toISOString(), saved.lastFullRunStatus, new Date(saved.lastFullRunAt).toISOString()],
        ["ok", refused.startedAt, "ok", refused.startedAt]
      );
      assert.deepEqual(
        errors,
        [`Supplier watch: the dealer checks of ${supplier.documentId} were not confirmed: the write to the database failed (P0001)`],
        "the log names the failure by its code, not by the statement that carries the run's mark"
      );
      assert.match(saved.dealerFullRunId, UUID);
      assert.notEqual(saved.dealerFullRunId, firstId, "the status saved alone carries the ID of the full run that could not confirm");
      assert.deepEqual(await stamps(), [firstId, firstId], "and no check carries that ID");
    } finally {
      await dropProbes();
    }
    const refusedId = (await supplierRow()).dealerFullRunId;

    const recovered = await run({ clock: tickingClock });
    assert.equal(recovered.status, "ok", JSON.stringify(recovered.reason));
    assert.deepEqual(await state(), [[recovered.startedAt, "ok"], [recovered.startedAt, "ok"]], "the next run confirms its own checks as usual");
    const recoveredId = (await supplierRow()).dealerFullRunId;
    assert.ok(recoveredId !== refusedId && recoveredId !== firstId);
    assert.deepEqual(await stamps(), [recoveredId, recoveredId]);
  });

  test("rejects dealer costs at or above the same card's RRP and keeps previous costs", async () => {
    const listingUrl = `${dealerBase}component/shlangi-dlja-kaljana/`;
    const cards = [
      [`${dealerBase}10252_pruzhina_hornet_dlya_shlanga_black/`, 55],
      [`${dealerBase}10253_shlang_hornet_silikon/`, 220],
      [`${dealerBase}10254_shlang_hornet_soft_touch/`, 350],
    ];
    const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async (url) => {
      const [, retail] = cards.find(([cardUrl]) => url === cardUrl);
      const id = new URL(url).pathname.slice(1).split("_")[0];
      return { url, text: dealerPage(id, url, retail) };
    });
    guest.set(listingUrl, dealerListing(cards));
    const live = fixture("kalyanchik-dealer-listing-live.html");
    const confirmed = (crawl) => [...crawl.confirmedCosts.values()].map(({ externalId, price }) => [externalId, price]).sort();
    for (const html of [live, fixture("kalyanchik-dealer-listing-live-raw.html")]) {
      const listing = readDealerListing(html, listingUrl, listingUrl);
      assert.deepEqual(listing.costs.map(({ price, rrp }) => [price, rrp]), [[15, 39], [130, 199], [171, 299]]);
      assert.equal(listing.incomplete, false);

      dealer.set(listingUrl, html);
      const crawl = await run({ crawlOnly: true });
      assert.deepEqual(confirmed(crawl), [["10252", 15], ["10253", 130], ["10254", 171]]);
      assert.equal(crawl.watches[0].counts.costPricesRead, 3);
      assert.deepEqual(crawl.warnings, []);
    }

    dealer.set(listingUrl, live
      .replace("Ваша цена: 15 грн", "Ваша цена: 39 грн")
      .replace("ВАША ЦІНА: 130 грн", "ВАША ЦІНА: 200 грн"));
    const result = await run();

    assert.equal(result.crawl.watches[0].counts.costPricesRead, 1);
    assert.deepEqual(result.crawl.warnings.map(({ code, count }) => [code, count]), [["kalyanchik-retail-price-rejected", 2]]);
    assert.match(formatMcpRunReport(result).join("\n"), /дорівнювали РРЦ чи перевищили її.*За потреби задайте її вручну/);
    assert.match(result.crawl.warnings[0].message, /дорівнювали РРЦ чи перевищили її/);
    assert.equal(Number((await itemOf(supplier, "10252")).costPrice), 15);
    assert.equal(Number((await itemOf(supplier, "10253")).costPrice), 130);

    dealer.set(listingUrl, live
      .replace("РРЦ: 199 грн", "РРЦ: <b>199 грн</b>")
      .replace("ВАША ЦІНА: 130 грн", "ВАША ЦІНА: 199 грн"));
    const product = await linkProduct(supplier, "10253");
    const productRows = () => fixtures.products().where("document_id", product.documentId);
    await productRows().update({ purchase_price: 130, price: 220, number_of: 10, stock_base: 10 });
    const nested = await withSettings({ minMarginPercent: 20 }, () => run());

    assert.equal(nested.crawl.watches[0].counts.costPricesRead, 2);
    assert.deepEqual(nested.crawl.warnings.map(({ code, count }) => [code, count]), [["kalyanchik-retail-price-rejected", 1]]);
    assert.equal(Number((await itemOf(supplier, "10253")).costPrice), 130);
    assert.deepEqual(nested.apply.changes, []);
    const rows = await productRows().select("purchase_price", "price");
    assert.ok(rows.length > 0 && rows.every(({ purchase_price, price }) => Number(purchase_price) === 130 && Number(price) === 220));
  });

  test("keeps the apply plan empty when a labelled dealer cost has no valid card RRP", async () => {
    const id = "10253";
    const productUrl = dealerProductUrl(id);
    const listingUrl = `${dealerBase}invalid-card-rrp/`;
    const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async (url) => ({
      url, text: dealerPage(id, url, 220),
    }));
    guest.set(listingUrl, dealerListing([[productUrl, 220]]));
    await run({ useDealer: false });
    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { mode: "apply" } });
    const product = await linkProduct(supplier, id);
    await fixtures.products().where("document_id", product.documentId)
      .update({ purchase_price: 130, price: 220, number_of: 10, stock_base: 10 });
    const signedIn = dealerListing([[productUrl, 189]], { signedIn: true });

    for (const label of ["Роздрібна ціна: 199 грн", "Рекомендованная розничная цена 199 грн", ""]) {
      dealer.set(listingUrl, signedIn.replace(/(<span class="prod-price__opt">)[^<]*/, `$1${label}`));
      const result = await withSettings({ minMarginPercent: 20 }, () => run());

      assert.equal(result.crawl.watches[0].counts.costPricesRead, 0, label);
      assert.deepEqual(result.apply.changes, [], label);
      assert.equal((await itemOf(supplier, id)).costPrice, null, label);
    }
  });

  for (const paginate of [false, true]) {
    for (const prices of [[1100, 1800], [1800, 1100]]) {
      test(`rejects conflicting dealer cards ${prices.join(" then ")} on ${paginate ? "two pages" : "one page"}`, async () => {
        const id = "10238";
        const productUrl = dealerProductUrl(id);
        const listingUrl = `${dealerBase}dealer-conflict/`;
        const next = paginate ? `${listingUrl}?page=2` : "";
        const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async (url) => ({ url, text: dealerPage(id) }));
        guest.set(listingUrl, dealerListing([[productUrl, 1500]]));
        await run({ useDealer: false });
        const item = await itemOf(supplier, id);
        await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: item.documentId, data: { costPrice: 1000 } });
        const cards = prices.map((price) => [productUrl, price]);
        dealer.set(listingUrl, dealerListing(paginate ? cards.slice(0, 1) : cards, { signedIn: true, next }));
        if (next) dealer.set(next, dealerListing(cards.slice(1), { signedIn: true }));

        const result = await run({ crawlOnly: true });

        assert.deepEqual([...result.confirmedCosts], []);
        assert.equal(Number((await itemOf(supplier, id)).costPrice), 1000);
        assert.ok(result.warnings.some(({ code }) => code === "kalyanchik-dealer-listing-incomplete"));
      });
    }
  }

  test("confirmed listing retail rejects a matching dealer price even when the product page fails", async () => {
    const productIds = ["10238", "10239", "10240"];
    const listingUrl = `${dealerBase}confirmed-listing-retail/`;
    const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async (url) => {
      const id = productIds.find((candidate) => dealerProductUrl(candidate) === url);
      if (id === "10240") throw new HttpError("HTTP 500", { url, status: 500 });
      return { url, text: dealerPage(id, dealerProductUrl(id === productIds[1] ? productIds[0] : id)) };
    });
    const cards = productIds.map((id) => [dealerProductUrl(id), 1500]);
    guest.set(listingUrl, dealerListing(cards));
    dealer.set(listingUrl, dealerListing(cards, { signedIn: true }));

    const result = await run({ crawlOnly: true });

    assert.equal(result.watches[0].counts.productPageErrors, 1);
    assert.deepEqual(result.warnings.map(({ code, count }) => [code, count]), [
      ["kalyanchik-retail-price-rejected", 3],
    ]);
    assert.deepEqual([...result.confirmedCosts], []);
    assert.deepEqual((await itemRows(supplier)).map((item) => item.costPrice), [null, null]);
  });

  for (const pagePrice of [1400, 1500]) {
    test(`rejects a lone dealer cost matching the card retail when the page says ${pagePrice}`, async () => {
      const id = "10238";
      const url = dealerProductUrl(id);
      const listingUrl = `${dealerBase}single-retail-match/`;
      const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl],
        async () => ({ url, text: dealerPage(id, url, pagePrice) })
      );
      guest.set(listingUrl, dealerListing([[url, 1500]]));
      dealer.set(listingUrl, dealerListing([[url, 1500]], { signedIn: true }));

      const result = await run({ crawlOnly: true });

      assert.deepEqual([...result.confirmedCosts], []);
      assert.equal((await itemOf(supplier, id)).costPrice, null);
      assert.deepEqual(result.warnings.map(({ code, count }) => [code, count]), [["kalyanchik-retail-price-rejected", 1]]);
    });
  }

  for (const unknownFirst of [false, true]) {
    for (const cost of [1500, 1700]) {
      test(`rejects dealer cost ${cost} with an unknown stock label on the ${unknownFirst ? "first" : "second"} guest card`, async () => {
        const id = "10238";
        const url = dealerProductUrl(id);
        const listingUrl = `${dealerBase}unknown-stock-label/`;
        const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl],
          async () => ({ url, text: dealerPage(id, url, 1400) })
        );
        const cards = [[url, 1500], [url, 1700, "Unknown"]];
        guest.set(listingUrl, dealerListing(unknownFirst ? cards.reverse() : cards));
        dealer.set(listingUrl, dealerListing([[url, cost]], { signedIn: true }));

        const result = await run({ crawlOnly: true });

        assert.deepEqual([...result.confirmedCosts], []);
        assert.equal((await itemOf(supplier, id)).costPrice, null);
        assert.deepEqual(result.warnings.map(({ code, count }) => [code, count]), [["kalyanchik-retail-price-rejected", 1]]);
        assert.equal(result.watches[0].counts.listed, 1);
        assert.equal(result.watches[0].errors[0]?.code, "listing-error");
        assert.equal(result.missesCounted, false);
      });
    }
  }

  test("compares both costs for a numeric ID whose URL is also another variant's canonical", async () => {
    const [id, variantId] = ["10238", "10239"];
    const [first, variant] = [id, variantId].map(dealerProductUrl);
    const second = `${dealerBase}${id}_alternate/`;
    const listingUrl = `${dealerBase}numeric-cost-conflict/`;
    const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async (url) => ({
      url, text: dealerPage(url === variant ? variantId : id, url === variant ? first : url),
    }));
    guest.set(listingUrl, dealerListing([[first, 1500], [second, 1500], [variant, 1500]]));
    dealer.set(listingUrl, dealerListing([[first, 1100], [second, 1800]], { signedIn: true }));

    const result = await run({ crawlOnly: true });

    assert.equal((await itemOf(supplier, id)).costPrice, null);
    assert.equal(result.watches[0].counts.costPricesRead, 0);
  });

  test("a stored URL that redirects to another ID cannot give its cost to the old ID in either order", async () => {
    const originalId = "10238";
    const targetId = "10239";
    const original = dealerProductUrl(originalId);
    const target = dealerProductUrl(targetId);
    const oldUrl = `${dealerBase}old-hornet/`;
    const listingUrl = `${dealerBase}redirected-alias/`;
    const results = [];
    for (const reverse of [false, true]) {
      let redirect = false;
      const requests = [];
      const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async (url) => {
        requests.push(url);
        if (url === oldUrl && redirect) return { url: target, text: dealerPage(targetId) };
        return { url, text: dealerPage(originalId, url) };
      });
      guest.set(listingUrl, dealerListing([[oldUrl, 1500]]));
      await run({ useDealer: false });
      redirect = true;
      const cards = [[original, 1500], [oldUrl, 1500]];
      guest.set(listingUrl, dealerListing(reverse ? cards.reverse() : cards));
      dealer.set(listingUrl, dealerListing([[oldUrl, 1200]], { signedIn: true }));
      requests.length = 0;

      await run({ crawlOnly: true });

      results.push([requests.includes(oldUrl), (await itemRows(supplier)).map((item) => [
        item.externalId, item.costPrice === null ? null : Number(item.costPrice),
      ])]);
    }
    const expected = [true, [[originalId, null], [targetId, 1200]]];
    assert.deepEqual(results, [expected, expected]);
  });

  test("a shared canonical cannot hide the lowest retail card or identify a dealer URL", async () => {
    const listingUrl = `${dealerBase}shared-canonical-listing/`;
    const productIds = ["10238", "10239", "10240"];
    const shared = `${dealerBase}shared-canonical/`;
    const [first, second, third] = [shared, ...productIds.slice(1).map(dealerProductUrl)];
    const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async (url) => {
      const id = productIds[[first, second, third].indexOf(url)];
      return { url: url === third ? url : shared, text: dealerPage(id, url === third ? url : shared) };
    });
    guest.set(listingUrl, dealerListing([[first, 1300], [first, 900], [second, 1500], [third, 1500]]));
    dealer.set(listingUrl, dealerListing([[dealerProductUrl(productIds[0]), 1800], [shared, 1200], [third, 1100]], { signedIn: true }));

    const result = await run({ crawlOnly: true });

    assert.deepEqual((await itemRows(supplier)).map((item) => item.costPrice === null ? null : Number(item.costPrice)), [null, null, 1100]);
    assert.equal(result.watches[0].counts.productPages, 3);
    assert.ok(result.warnings.some(({ code }) => code === "kalyanchik-dealer-listing-incomplete"));
  });

  test("ignores unsupported redirect URLs when parsing an otherwise valid product page", async () => {
    for (const redirect of ["https://example.test/hornet/", `${dealerBase}uk/hornet/`]) {
      const id = "10238";
      const productUrl = dealerProductUrl(id);
      const listingUrl = `${dealerBase}unsupported-redirect-listing/`;
      const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async () => ({
        url: redirect, text: dealerPage(id, redirect),
      }));
      guest.set(listingUrl, dealerListing([[productUrl, 1500]]));
      dealer.set(listingUrl, dealerListing([[productUrl, 1100]], { signedIn: true }));

      const result = await run({ crawlOnly: true });

      assert.equal(result.watches[0].counts.productPageErrors, 0);
      assert.equal(Number((await itemOf(supplier, id)).costPrice), 1100);
    }
  });

  test("does not save a dealer cost when the supplier item changed external ID during the crawl", async () => {
    const id = "10238";
    const productUrl = dealerProductUrl(id);
    const listingUrl = `${dealerBase}changed-id-listing/`;
    let documentId;
    const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl],
      async (url) => ({ url, text: dealerPage(id) }),
      async () => strapi.documents(SUPPLIER_ITEM_UID).update({ documentId, data: { externalId: "10239" } })
    );
    guest.set(listingUrl, dealerListing([[productUrl, 1500]]));
    await run({ useDealer: false });
    const before = await itemOf(supplier, id);
    ({ documentId } = before);
    dealer.set(listingUrl, dealerListing([[productUrl, 1200]], { signedIn: true }));

    const result = await run({ crawlOnly: true });

    assert.deepEqual([...result.confirmedCosts], []);
    const renumbered = await itemOf(supplier, "10239");
    assert.equal(renumbered.costPrice, null);
    assert.equal(before.dealerEvidence.externalId, id);
    assert.deepEqual(renumbered.dealerEvidence, before.dealerEvidence);
  });

  test("holds both sale and cost when the item changes external ID before the work list read", async () => {
    const id = "10238";
    const productUrl = dealerProductUrl(id);
    const listingUrl = `${dealerBase}reread-id-listing/`;
    let retail = 1500;
    const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async (url) => ({ url, text: dealerPage(id, url, retail) }));
    guest.set(listingUrl, dealerListing([[productUrl, 1500]]));
    await run({ useDealer: false });
    const { documentId } = await itemOf(supplier, id);
    const product = await linkProduct(supplier, id);
    await fixtures.products().where("document_id", product.documentId).update({ purchase_price: 1000, price: 1500, number_of: 10 });
    retail = 2000;
    guest.set(listingUrl, dealerListing([[productUrl, retail]]));
    dealer.set(listingUrl, dealerListing([[productUrl, 1400]], { signedIn: true }));
    const result = await run({ crawlOnly: true });
    assert.equal(result.confirmedCosts.get(documentId)?.price, 1400);
    await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId, data: { externalId: "10239" } });

    const plan = await withSettings({ minMarginPercent: 20 }, async () => {
      const workList = await loadSupplierWorkList({
        strapi, supplier: supplier.documentId, runAt: result.startedAt, confirmedCosts: result.confirmedCosts, itemIdentities: result.itemIdentities,
      });
      return planChanges({ workList, watchDocumentIds: null });
    });

    assert.deepEqual(plan.changes, []);
    assert.ok(plan.warnings.some(({ code }) => code === "supplier-item-changed"));
  });

  for (const { timing, productChanged } of [
    { timing: "before the first write", productChanged: false },
    { timing: "before a stale product is retried", productChanged: true },
  ]) {
    test(`holds the whole plan when an item changes external ID ${timing}`, async (t) => {
      const id = "10238";
      const url = dealerProductUrl(id);
      const listingUrl = `${dealerBase}write-id-listing/`;
      let retail = 1500;
      const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async (url) => ({ url, text: dealerPage(id, url, retail) }));
      guest.set(listingUrl, dealerListing([[url, retail]]));
      await run({ useDealer: false });
      const { documentId } = await itemOf(supplier, id);
      const product = await linkProduct(supplier, id);
      const rows = () => fixtures.products().where("document_id", product.documentId);
      await rows().update({ purchase_price: 1000, price: 1500, number_of: 10, stock_base: 10 });
      retail = 2000;
      guest.set(listingUrl, dealerListing([[url, retail]]));
      dealer.set(listingUrl, dealerListing([[url, 1800]], { signedIn: true }));
      const crawl = await run({ crawlOnly: true });
      const workList = await loadSupplierWorkList({
        strapi, supplier: supplier.documentId, runAt: crawl.startedAt, confirmedCosts: crawl.confirmedCosts,
      });
      const plan = planChanges({ workList, watchDocumentIds: null });
      assert.deepEqual(plan.changes.map(({ field }) => field).sort(), ["price", "purchasePrice"]);

      const changeId = () => strapi.documents(SUPPLIER_ITEM_UID).update({ documentId, data: { externalId: "10239" } });
      if (productChanged) {
        await rows().update({ price: 1600 });
        const transaction = strapi.db.transaction.bind(strapi.db);
        t.mock.method(strapi.db, "transaction", async (...args) => {
          const outcome = await transaction(...args);
          if (outcome?.code === "product-changed") await changeId();
          return outcome;
        });
      } else await changeId();
      const applied = await applyChanges(strapi, plan);

      assert.ok((await rows().select("purchase_price", "price")).every(({ purchase_price, price }) =>
        Number(purchase_price) === 1000 && Number(price) === (productChanged ? 1600 : 1500)));
      assert.deepEqual(applied.warnings.map(({ code }) => code), ["supplier-item-changed"]);
    });
  }

  test("a refused write reaches the MCP result and the Telegram report without the words of the database", async () => {
    const id = "10238";
    const url = dealerProductUrl(id);
    const listingUrl = `${dealerBase}write-refused-listing/`;
    const { supplier, guest, dealer, run, depsOf } = await setupDealerRun([listingUrl], async (url) => ({ url, text: dealerPage(id) }));
    guest.set(listingUrl, dealerListing([[url, 1500]]));
    dealer.set(listingUrl, dealerListing([[url, 1100]], { signedIn: true }));
    assert.equal((await run()).status, "ok");
    const item = await itemOf(supplier, id);
    assert.deepEqual([item.dealerEvidence.checkedCostKop, item.dealerEvidence.runStatus], [110000, "ok"]);
    dealer.set(listingUrl, dealerListing([[url, 1234]], { signedIn: true }));

    // Every update of the card is refused with the row it would write in the message, as SQLite words its errors.
    const knex = strapi.db.connection;
    const { tableName } = strapi.db.metadata.get(SUPPLIER_ITEM_UID);
    const refusingTheCard = async (act) => {
      await knex.raw(`create function echo_refused_row() returns trigger language plpgsql as
        $$ begin raise exception 'refused %', row_to_json(new); end $$`);
      await knex.raw(`create trigger echo_refused_row before update on ?? for each row when (new.id = ${Number(item.id)}) execute function echo_refused_row()`, [tableName]);
      try {
        return await act();
      } finally {
        await knex.raw("drop trigger echo_refused_row on ??", [tableName]);
        await knex.raw("drop function echo_refused_row()");
      }
    };
    const READ = "plugin::content-manager.explorer.read";
    const callRunTool = async (readsCost) => {
      const reports = [];
      const owners = [];
      const deps = depsOf();
      const fetchText = async (...args) => {
        owners.push((await strapi.db.query(SUPPLIER_UID).findOne({ where: { id: supplier.id } })).runOwner);
        return deps.fetchText(...args);
      };
      const sendReport = async ({ result }) => {
        reports.push(formatRunReport(result).join("\n"));
        return { sent: true, reason: null, messages: 1 };
      };
      const context = { userAbility: { can: (action) => action !== READ || readsCost } };
      const handler = buildRunTool(null, { ...deps, fetchText, sendReport }).createHandler(strapi, context);
      const output = await refusingTheCard(() => handler({ args: { supplier: supplier.documentId } }));
      assert.equal(reports.length, 1);
      assert.match(owners[0], /^[0-9a-f-]{36}$/, "the run held the supplier under its own mark");
      return { output, shown: [output.content[0].text, JSON.stringify(output.structuredContent), reports[0]], runOwner: owners[0] };
    };
    const assertNothingPrivate = ({ shown, runOwner }) => {
      for (const text of shown) {
        for (const secret of [runOwner, "runOwner", "checkedCostKop", "dealer_evidence", "123400", "110000", "refused {", tableName]) {
          assert.equal(text.includes(secret), false, `${secret} is not shown: ${text.slice(0, 300)}`);
        }
      }
    };
    const refusedWrite = "the write to the database failed (P0001)";

    const refused = await callRunTool(true);
    const { status, reason, crawl } = refused.output.structuredContent;
    assert.deepEqual([status, reason, refused.output.isError], ["ok", null, undefined]);
    assert.deepEqual(crawl.watches[0].errors, [{ code: "write", url, externalId: id, itemState: "new", status: null, message: refusedWrite }]);
    const { created, updated, unchanged, missed, writeErrors } = crawl.watches[0].counts;
    assert.deepEqual({ created, updated, unchanged, missed, writeErrors }, { created: 0, updated: 0, unchanged: 0, missed: 0, writeErrors: 1 });
    assert.ok(refused.shown[0].includes(`${url} — ${refusedWrite}`), refused.shown[0]);
    assert.ok(refused.shown[2].includes(refusedWrite) && refused.shown[2].includes(url), refused.shown[2]);
    assertNothingPrivate(refused);
    const kept = await itemOf(supplier, id);
    assert.deepEqual([Number(kept.costPrice), kept.dealerEvidence], [1100, item.dealerEvidence], "the refused card stays as it was");

    await knex(tableName).where({ id: item.id }).update({ missed_runs: 1 });
    const failed = await callRunTool(false);
    const run2 = failed.output.structuredContent;
    assert.deepEqual([run2.status, failed.output.isError], ["failed", true]);
    assert.deepEqual(run2.reason, { code: "unexpected-error", status: null, message: refusedWrite });
    assert.deepEqual(run2.crawl.reason, run2.reason);
    assert.deepEqual(run2.crawl.watches[0].errors, [{ code: "write", url, externalId: id, itemState: "new", status: null, message: refusedWrite }]);
    assert.equal(run2.crawl.watches[0].counts.writeErrors, 1);
    assert.ok(failed.shown[0].includes(refusedWrite), failed.shown[0]);
    assertNothingPrivate(failed);
    assert.equal((await strapi.db.query(SUPPLIER_UID).findOne({ where: { id: supplier.id } })).lastRunStatus, "failed");
  });

  for (const useDealer of [false, true]) {
    test(`keeps stored retail when an unlinked card is invalid (dealer: ${useDealer})`, async () => {
      const id = "10238";
      const url = dealerProductUrl(id);
      const listingUrl = `${dealerBase}invalid-card-retail/`;
      let fail = false;
      const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async (url) => {
        if (fail) throw new HttpError("HTTP 500", { url, status: 500 });
        return { url, text: dealerPage(id) };
      });
      guest.set(listingUrl, dealerListing([[url, 1500]]));
      await run({ useDealer: false });
      const before = await itemOf(supplier, id);
      fail = true;
      guest.set(listingUrl, dealerListing([[url, useDealer ? "120 800" : 0]]));
      dealer.set(listingUrl, dealerListing([[url, 1200]], { signedIn: true }));

      await run({ useDealer });

      const after = await itemOf(supplier, id);
      assert.equal(Number(after.price), 1500);
      assert.ok(after.lastPageAt === null || +new Date(after.lastPageAt) === +new Date(before.lastPageAt));
    });
  }

  test("reports item write errors without counting misses or changing stock", async () => {
    const id = "10238";
    const url = dealerProductUrl(id);
    const listingUrl = `${dealerBase}write-error-listing/`;
    let longName = false;
    const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async (url) => ({
      url,
      text: longName ? dealerPage(id).replace(/(<h1[^>]*>)[^<]+/, `$1${"N".repeat(256)}`) : dealerPage(id),
    }));
    guest.set(listingUrl, dealerListing([[url, 1500]]));
    await run({ useDealer: false });
    const product = await linkProduct(supplier, id);
    const before = await itemOf(supplier, id);
    await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: before.documentId, data: { missedRuns: 1 } });
    const rows = () => fixtures.products().where("document_id", product.documentId);
    await rows().update({ number_of: 10, stock_base: 10 });
    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { mode: "apply" } });
    dealer.set(listingUrl, dealerListing([[url, 1100]], { signedIn: true }));
    longName = true;

    for (let i = 0; i < 2; i += 1) {
      const { crawl } = await run();
      assert.deepEqual(crawl.watches[0].errors.map(({ code }) => code), ["write"]);
      assert.equal(crawl.watches[0].counts.missed, 0);
    }
    const item = await itemOf(supplier, id);
    assert.equal(item.state, before.state);
    assert.equal(item.missedRuns, 0);
    assert.equal(+new Date(item.lastSeenAt), +new Date(before.lastSeenAt));
    assert.ok((await rows().select("number_of")).every(({ number_of }) => number_of === 10));
  });

  test("batches last-seen updates for unchanged guest-only items", async (t) => {
    const ids = ["10238", "10239"];
    const listingUrl = `${dealerBase}guest-only-listing/`;
    const cards = ids.map((id) => [dealerProductUrl(id), 1500]);
    const { supplier, guest, run } = await setupDealerRun([listingUrl], async (url) => ({
      url, text: dealerPage(ids.find((id) => dealerProductUrl(id) === url), url),
    }));
    guest.set(listingUrl, dealerListing(cards));
    await run({ useDealer: false });
    const items = await itemRows(supplier);
    const dbQuery = strapi.db.query.bind(strapi.db);
    const batches = [];
    t.mock.method(strapi.db, "query", (uid) => {
      const query = dbQuery(uid);
      if (uid !== SUPPLIER_ITEM_UID) return query;
      const updateMany = query.updateMany.bind(query);
      return {
        ...query,
        updateMany: (args) => {
          if (args.data.lastSeenAt) batches.push(args.where.id.$in);
          return updateMany(args);
        },
      };
    });

    const result = await run({ useDealer: false, crawlOnly: true });

    assert.equal(result.watches[0].counts.unchanged, 2);
    assert.deepEqual(batches, [items.map(({ id }) => id)]);
  });

  test("incomplete pagination cannot bypass the listing shrink guard", async () => {
    const ids = ["10238", "10239"];
    const listingUrl = `${dealerBase}shrunk-pagination/`;
    const next = `${listingUrl}?page=2`;
    let retail = 1500;
    const { supplier, guest, run } = await setupDealerRun([listingUrl], async (url) => {
      if (url === next) throw new HttpError("forbidden", { url, status: 403 });
      return { url, text: dealerPage(ids.find((id) => dealerProductUrl(id) === url), url, retail) };
    });
    const cards = () => ids.map((id) => [dealerProductUrl(id), retail]);
    guest.set(listingUrl, dealerListing(cards()));
    await run({ useDealer: false, crawlOnly: true });
    await strapi.db.query(SUPPLIER_WATCH_UID).update({
      where: { supplier: { documentId: supplier.documentId } },
      data: { lastListedCount: 21, shrinkCount: 2, shrinkStreak: 2 },
    });

    retail = 1650;
    guest.set(listingUrl, dealerListing(cards(), { next }));
    const result = watchResult(await run({ useDealer: false, crawlOnly: true }));
    assert.equal(result.status, "failed");
    assert.equal(result.reason.code, "listing-shrank");
    assert.equal(result.errors[0].status, 403);
    assert.deepEqual((await itemRows(supplier)).map(({ price }) => Number(price)), [1500, 1500]);
  });

  for (const [mode, useDealer, loginFailed] of [
    ["guest", false, false],
    ["dealer", true, false],
    ["failed dealer login", true, true],
  ]) {
    test(`a zero guest card price cannot block page-confirmed price and stock in ${mode} mode`, async () => {
      const id = "10238";
      const listingUrl = `${dealerBase}guest-card-without-price/`;
      const url = dealerProductUrl(id);
      let page = dealerPage(id);
      const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async () => ({ url, text: page }));
      guest.set(listingUrl, dealerListing([[url, 1500]]));
      await run({ useDealer: false, crawlOnly: true });
      const product = await linkProduct(supplier, id);
      const productRows = () => fixtures.products().where("document_id", product.documentId);
      await productRows().update({ price: 1500, number_of: 10, stock_base: 10 });
      await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { mode: "apply" } });

      guest.set(listingUrl, dealerListing([[url, 0]]));
      dealer.set(listingUrl, dealerListing([[url, 1200]], { signedIn: true }));
      page = dealerPage(id, url, 1650).replace("one-card__available", "one-card__not-available");

      const result = await run({ useDealer, loginFailed });

      assert.equal(result.status, "ok");
      const item = await itemOf(supplier, id);
      assert.equal(item.inStock, false);
      assert.equal(Number(item.price), 1650);
      assert.equal(item.costPrice, null);
      assert.ok((await productRows().select("price", "number_of")).every(({ price, number_of }) =>
        Number(price) === 1650 && Number(number_of) === 0));
      assert.deepEqual(result.apply.warnings, []);
      assert.doesNotMatch(formatMcpRunReport(result).join("\n"), /роздрібну ціну \(РРЦ\) не підтверджено/);
      const expectedWarnings = loginFailed ? ["dealer-login-failed"] : useDealer ? ["kalyanchik-dealer-listing-incomplete"] : [];
      assert.deepEqual(result.crawl.warnings.map(({ code }) => code), expectedWarnings);
    });
  }

  test("uses valid listing cards without counting missing cards when the page is incomplete", async () => {
    const ids = ["10238", "10239"];
    const [first, second] = ids.map(dealerProductUrl);
    const listingUrl = `${dealerBase}partial-listing/`;
    const { supplier, guest, run } = await setupDealerRun([listingUrl], async (url) => ({
      url, text: dealerPage(ids[url === first ? 0 : 1], url),
    }));
    const listing = dealerListing([[first, 1500], [second, 1500]], { next: "https://example.test/" });
    guest.set(listingUrl, listing.replace(">Купить</a>", ">Unknown</a>"));

    const result = await run({ useDealer: false, crawlOnly: true });

    assert.equal(result.watches[0].counts.listed, 1);
    assert.equal(result.watches[0].errors.length, 2);
    assert.equal(result.missesCounted, false);
    assert.ok(await itemOf(supplier, ids[1]));
  });

  test("reports unresolved priced aliases and skips extra reads for aliases without a dealer price", async () => {
    const ids = ["10238", "10239"];
    const first = `${dealerBase}priced-alias/`;
    const second = `${dealerBase}unpriced-alias/`;
    const listingUrl = `${dealerBase}alias-request-listing/`;
    const requests = [];
    let fail = false;
    const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async (url) => {
      requests.push(url);
      if (url === first && fail) throw new HttpError("HTTP 500", { url, status: 500 });
      return { url, text: dealerPage(ids[url === first ? 0 : 1], url) };
    }, async () => requests.push("dealer-listing"));
    guest.set(listingUrl, dealerListing([[first, 1500], [second, 1500]]));
    await run({ useDealer: false });
    requests.length = 0;
    fail = true;
    dealer.set(listingUrl, dealerListing([[first, 1100]], { signedIn: true }));

    const result = await run({ crawlOnly: true });

    assert.deepEqual(requests, ["dealer-listing", first]);
    assert.equal((await itemOf(supplier, ids[0])).costPrice, null);
    assert.ok(result.warnings.some(({ code, detail }) => code === "kalyanchik-dealer-listing-incomplete" && detail === listingUrl));
  });

  test("ambiguous retail keeps a stored supplier price out of the sale price calculation", async () => {
    const id = "10238";
    const productUrl = dealerProductUrl(id);
    const listingUrl = `${dealerBase}ambiguous-retail-listing/`;
    let retail = 4800;
    const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl],
      async (url) => ({ url, text: dealerPage(id, url, retail) })
    );
    guest.set(listingUrl, dealerListing([[productUrl, retail]]));
    await run({ useDealer: false });
    const product = await linkProduct(supplier, id);
    const productRows = () => fixtures.products().where("document_id", product.documentId);
    await productRows().update({ purchase_price: 1000, price: 4500, number_of: 10, stock_base: 10 });
    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { mode: "apply" } });
    retail = "120 800";
    guest.set(listingUrl, dealerListing([[productUrl, retail]]));
    dealer.set(listingUrl, dealerListing([[productUrl, 1200]], { signedIn: true }));

    const result = await run();

    assert.deepEqual(result.apply.changes, []);
    assert.ok((await productRows().select("price")).every(({ price }) => Number(price) === 4500));
    const item = await itemOf(supplier, id);
    assert.equal(Number(item.price), 4800);
    assert.equal(item.lastPageAt, null);
    const report = formatMcpRunReport(result).join("\n");
    assert.equal(report.match(/роздрібну ціну \(РРЦ\) не підтверджено/g)?.length, 1);
    assert.doesNotMatch(report, /картку постачальника не вдалося відкрити|дані постачальника цього разу не оновлено/);
  });

  test("dealer confirmations are identical across listing and card order permutations", async () => {
    const productIds = ["10238", "10239", "10240", "10241", "10242", "10243"];
    const [lowRetail, conflict, accepted, failed, ambiguous, variant] = productIds.map(dealerProductUrl);
    const urls = [`${dealerBase}mixed-one/`, `${dealerBase}mixed-two/`];
    const shared = `${dealerBase}mixed-canonical/`;
    const guestCards = [
      [[lowRetail, 1400], [conflict, 1500], [accepted, 1500], [failed, 1500]],
      [[lowRetail, 900], [conflict, 1500], [ambiguous, "120 800"], [variant, 1500]],
    ];
    const dealerCards = [
      [[lowRetail, 1800], [conflict, 1100], [accepted, 1200], [failed, 1500]],
      [[conflict, 1800], [shared, 1000], [ambiguous, 1200], [variant, 1300]],
    ];
    const outcomes = [];
    for (const [listingOrder, cardOrder] of [[[0, 1], false], [[1, 0], true], [[0, 1], true], [[1, 0], false]]) {
      const { supplier, guest, dealer, run } = await setupDealerRun(listingOrder.map((index) => urls[index]), async (url) => {
        if (url === failed) throw new HttpError("HTTP 500", { url, status: 500 });
        const id = productIds.find((candidate) => dealerProductUrl(candidate) === url);
        return { url, text: dealerPage(id, url === variant ? accepted : url === lowRetail || url === conflict ? shared : url) };
      });
      const ordered = (cards) => cardOrder ? [...cards].reverse() : cards;
      for (const [index, url] of urls.entries()) {
        guest.set(url, dealerListing(ordered(guestCards[index])));
        dealer.set(url, dealerListing(ordered(dealerCards[index]), { signedIn: true }));
      }
      const result = await run({ crawlOnly: true });
      assert.ok(result.watches.every((watch) => !Object.hasOwn(watch, "repeatedCards")));
      const items = await itemRows(supplier);
      outcomes.push(items.filter((item) => result.confirmedCosts.has(item.documentId)).map((item) => [
        item.externalId, result.confirmedCosts.get(item.documentId).price,
      ]).sort());
    }
    assert.deepEqual(outcomes, Array.from({ length: 4 }, () => [[productIds[2], 1200], [productIds[5], 1300]]));
  });

  for (const retail of [1500, null]) {
    test(`rejects both dealer keys of one product with ${retail === null ? "unconfirmed" : "lower"} retail`, async () => {
      const id = "10238";
      const alias = `${dealerBase}hornet-eco/`;
      const idUrl = dealerProductUrl(id);
      const urls = [`${dealerBase}alias-listing/`, `${dealerBase}id-listing/`];
      let pageAvailable = true;
      const { supplier, guest, dealer, run } = await setupDealerRun(urls, async (url) => {
        if (!pageAvailable) throw new HttpError("HTTP 500", { url, status: 500 });
        return { url, text: dealerPage(id, alias) };
      });
      guest.set(urls[0], dealerListing([[alias, 1500]]));
      guest.set(urls[1], dealerListing([[idUrl, 1500]]));
      await run({ useDealer: false });

      const product = await linkProduct(supplier, id);
      const productRows = () => fixtures.products().where("document_id", product.documentId);
      await productRows().update({ purchase_price: 1100, price: 1500, number_of: 10, stock_base: 10 });
      await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { mode: "apply" } });
      pageAvailable = retail !== null;
      for (const [index, url] of urls.entries()) {
        const cardUrl = index === 0 ? alias : idUrl;
        guest.set(url, dealerListing([[cardUrl, retail]]));
        dealer.set(url, dealerListing([[cardUrl, 4800]], { signedIn: true }));
      }

      const result = await withSettings({ minMarginPercent: 20 }, () => run());

      const rows = await productRows().select("purchase_price", "price");
      assert.deepEqual(rows.map((row) => [Number(row.purchase_price), Number(row.price)]), rows.map(() => [1100, 1500]));
      assert.equal((await itemOf(supplier, id)).costPrice, null);
      assert.deepEqual(result.crawl.watches.map((watch) => watch.counts.costPricesRead), [0, 0]);
    });
  }

  for (const [description, retailFirst, paginate] of [
    ["priced listing first", true, false],
    ["unpriced listing first", false, false],
    ["priced card on a later page", false, true],
  ]) {
    test(`reports each rejected product once with ${description}`, async () => {
      const ids = ["10238", "10239", "10240"];
      const productUrls = ids.map(dealerProductUrl);
      const urls = [`${dealerBase}listing-first/`, `${dealerBase}listing-second/`];
      const missing = paginate ? urls[0] : urls[retailFirst ? 1 : 0];
      const priced = paginate ? `${urls[0]}?page=2` : urls[retailFirst ? 0 : 1];
      let pageAvailable = true;
      const { supplier, guest, dealer, run } = await setupDealerRun(paginate ? [urls[0]] : urls, async (url) => {
        if (!pageAvailable && url === productUrls[0]) throw new HttpError("HTTP 500", { url, status: 500 });
        return { url, text: dealerPage(ids[productUrls.indexOf(url)]) };
      });
      const pricedCards = productUrls.map((url) => [url, 1500]);
      const next = paginate ? priced : "";
      guest.set(missing, dealerListing([[productUrls[0], 1500]], { next }));
      guest.set(priced, dealerListing(pricedCards));
      await run({ useDealer: false });
      const product = await linkProduct(supplier, ids[1]);
      const productRows = () => fixtures.products().where("document_id", product.documentId);
      await productRows().update({ purchase_price: 1100, price: 1500, number_of: 10, stock_base: 10 });
      await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { mode: "apply" } });
      pageAvailable = false;
      guest.set(missing, dealerListing([[productUrls[0], null]], { next }));
      dealer.set(missing, dealerListing([[productUrls[0], 1500]], { signedIn: true, next }));
      dealer.set(priced, dealerListing(pricedCards, { signedIn: true }));

      const result = await withSettings({ minMarginPercent: 20 }, () => run());

      const rows = await productRows().select("purchase_price", "price");
      assert.deepEqual(rows.map((row) => [Number(row.purchase_price), Number(row.price)]), rows.map(() => [1100, 1500]));
      assert.deepEqual(result.crawl.warnings.map(({ code, count }) => [code, count]), [
        ["kalyanchik-retail-price-rejected", 3],
      ]);
      assert.deepEqual((await itemRows(supplier)).map((item) => item.costPrice), [null, null, null]);
    });
  }

  test("does not use a lone dealer cost when the card has no retail price and the product page fails", async () => {
    const id = "10238";
    const itemUrl = dealerProductUrl(id);
    const listingUrl = `${dealerBase}missing-retail/`;
    let pageAvailable = true;
    const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async (url) => {
      if (!pageAvailable) throw new HttpError("HTTP 500", { url, status: 500 });
      return { url, text: dealerPage(id) };
    });
    guest.set(listingUrl, dealerListing([[itemUrl, 1500]]));
    await run({ useDealer: false });
    pageAvailable = false;
    guest.set(listingUrl, dealerListing([[itemUrl, null]]));
    dealer.set(listingUrl, dealerListing([[itemUrl, 1200]], { signedIn: true }));

    const result = await run();

    assert.equal(result.crawl.watches[0].counts.productPageErrors, 1);
    assert.equal(result.crawl.watches[0].counts.costPricesRead, 0);
    assert.equal((await itemOf(supplier, id)).costPrice, null);
  });

  test("resolves canonical and redirect target costs and rejects conflicting aliases", async () => {
    const id = "10238";
    const listed = dealerProductUrl(id);
    const canonical = `${dealerBase}hornet-eco-canonical/`;
    const target = `${dealerBase}hornet-eco-target/`;
    const listingUrl = `${dealerBase}alias-targets/`;
    const { supplier, guest, dealer, run } = await setupDealerRun([listingUrl], async () => ({
      url: target,
      text: dealerPage(id, canonical),
    }));
    guest.set(listingUrl, dealerListing([[listed, 1500]]));
    await run({ useDealer: false });
    await linkProduct(supplier, id);

    for (const [alias, cost] of [[canonical, 1100], [target, 1200]]) {
      dealer.set(listingUrl, dealerListing([[alias, cost]], { signedIn: true }));
      const result = await run();
      assert.equal(result.crawl.watches[0].counts.costPricesRead, 1);
      assert.equal(Number((await itemOf(supplier, id)).costPrice), cost);
    }

    dealer.set(listingUrl, dealerListing([[listed, 1000], [canonical, 1100], [target, 1200]], { signedIn: true }));
    const result = await run();
    assert.equal(result.crawl.watches[0].counts.costPricesRead, 0);
    assert.equal(Number((await itemOf(supplier, id)).costPrice), 1200);
  });

  test("does not use a dealer price from a listing card that redirects to a different product", async () => {
    const base = "https://opt.kalyanchik.ua/";
    const listingUrl = `${base}redirected-listing/`;
    const { supplier } = await setup({ watches: [{ listingUrl }] });
    const original = `${base}10239_kalyan_hornet_eco_01/`;
    const target = `${base}10238_kalyan_hornet_eco_01/`;
    const guest = `
      <main class="catalog-block__right"><div id="catalog-list">
        <div class="productions-slider__card">
          <a href="${original}"><span class="prod-name">Hornet ECO 01</span></a>
          <span class="prod-price__opt">1500 грн</span>
          <a class="btn-buy">Купить</a>
        </div>
      </div></main>`;
    const dealer = guest
      .replace('<span class="prod-price__opt">1500 грн</span>', listingPrice(1200, true))
      .replace("<main", '<a href="/logout/">Logout</a><main');
    const fetchText = async (url) => url === listingUrl
      ? { url, text: guest }
      : { url: target, text: fixture("product-no-options.html") };
    const env = { KALYANCHIK_DEALER_LOGIN: "example@example.test", KALYANCHIK_DEALER_PASSWORD: "test-password" };
    const sessionFetchText = async (url, options) => ({
      url,
      text: options?.form ? "Account" : url === `${base}login/` ? fixture("kalyanchik-dealer-login.html") : dealer,
    });

    nextDay();
    const result = await runSupplier({ strapi, supplier: supplier.documentId, now, deps: { fetchText, sessionFetchText, env } });

    assert.equal(result.status, "ok");
    assert.equal(result.crawl.watches[0].counts.costPricesRead, 0);
    assert.deepEqual(result.crawl.warnings.map((warning) => warning.code), ["kalyanchik-dealer-listing-incomplete"]);
    assert.equal((await itemOf(supplier, "10238")).costPrice, null);
  });

  const unlinkProduct = (product) => strapi.db.query(SUPPLIER_LINK_UID).deleteMany({ where: { product: product.documentId } });

  const withSettings = async (fields, task) => {
    const settings = await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).findFirst();
    const previous = Object.fromEntries(Object.keys(fields).map((key) => [key, settings[key] ?? null]));
    await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).update({ documentId: settings.documentId, data: fields });
    try {
      return await task();
    } finally {
      await strapi.documents(SUPPLIER_WATCH_SETTINGS_UID).update({ documentId: settings.documentId, data: previous });
    }
  };

  const setState = async (supplier, externalId, state, lastChange = null) => {
    const item = await itemOf(supplier, externalId);
    await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: item.documentId, data: { state, lastChange } });
  };

  test("a zero, negative or missing supplier price keeps the stored price and is not a change", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("1001", { price: 1500 });
    site.product("1002", { price: 0 });
    site.listing(path(), ["1001", "1002"]);
    await crawl(supplier, site);
    await linkProduct(supplier, "1001");
    assert.equal((await itemOf(supplier, "1002")).price, null, "a new item with a zero price is stored without a price");

    for (const price of [0, -10, null]) {
      site.product("1001", { price });
      const run = watchResult(await crawl(supplier, site));
      assert.deepEqual(run.changedItems, [], `price ${price}`);
      assert.equal(Number((await itemOf(supplier, "1001")).price), 1500, `price ${price}`);
    }

    site.product("1001", { price: 1600, inStock: false });
    site.product("1001", { price: 0 });
    const run = watchResult(await crawl(supplier, site));
    assert.deepEqual(run.changedItems.map((item) => item.changes), [{ inStock: { from: true, to: false } }]);
    assert.equal(Number((await itemOf(supplier, "1001")).price), 1500);
  });

  test("human decisions survive gone and return; rule-ignored and new items are re-evaluated", async () => {
    const { supplier, watches, path } = await setup({ watches: [{ excludeBrands: ["Tiaga"] }] });
    const site = createSite();
    site.product("1101");
    site.product("1102");
    site.product("1103", { name: "Чаша Tiaga", brand: "Tiaga" });
    site.product("1104");
    site.product("1105");
    site.listing(path(), ["1101", "1102", "1103", "1104", "1105"]);
    await crawl(supplier, site);
    await setState(supplier, "1101", "drafted");
    await setState(supplier, "1102", "ignored");
    await linkProduct(supplier, "1105");
    await crawl(supplier, site);
    assert.equal((await itemOf(supplier, "1103")).state, "ignored");
    assert.equal((await itemOf(supplier, "1105")).state, "linked");

    site.listing(path(), ["1999"]);
    site.product("1999");
    await crawlSupplier({ strapi, supplier: supplier.documentId, fetchText: site.fetchText, adapter: fakeAdapter, now, minListingShare: 0 });
    nextDay();
    const goneRun = watchResult(
      await crawlSupplier({ strapi, supplier: supplier.documentId, fetchText: site.fetchText, adapter: fakeAdapter, now, minListingShare: 0 })
    );
    assert.deepEqual(ids(goneRun.goneItems), ["1101", "1102", "1103", "1104", "1105"]);
    assert.deepEqual(
      goneRun.goneItems.map((item) => [item.externalId, item.previousState, item.state, item.watchDocumentId]),
      [
        ["1101", "drafted", "gone", watches[0].documentId],
        ["1102", "ignored", "gone", watches[0].documentId],
        ["1103", "ignored", "gone", watches[0].documentId],
        ["1104", "new", "gone", watches[0].documentId],
        ["1105", "linked", "gone", watches[0].documentId],
      ]
    );
    assert.deepEqual(
      (await itemRows(supplier)).filter((row) => row.externalId !== "1999").map((row) => [row.externalId, row.stateBeforeGone]),
      [
        ["1101", "drafted"],
        ["1102", "ignored"],
        ["1103", "new"],
        ["1104", "new"],
        ["1105", "linked"],
      ]
    );

    await strapi.documents(SUPPLIER_WATCH_UID).update({ documentId: watches[0].documentId, data: { excludeBrands: [] } });
    site.listing(path(), ["1101", "1102", "1103", "1104", "1105", "1999"]);
    const back = watchResult(await crawl(supplier, site));
    assert.deepEqual(
      back.returnedItems.map((item) => [item.externalId, item.previousState, item.state]),
      [
        ["1101", "gone", "drafted"],
        ["1102", "gone", "ignored"],
        ["1103", "gone", "new"],
        ["1104", "gone", "new"],
        ["1105", "gone", "linked"],
      ]
    );
    assert.deepEqual(back.newItems, [], "returned items are reported once, as returned");
    assert.deepEqual(back.ignoredItems, []);
    const rows = await itemRows(supplier);
    assert.deepEqual(
      rows.map((row) => [row.externalId, row.state, row.stateBeforeGone]),
      [
        ["1101", "drafted", null],
        ["1102", "ignored", null],
        ["1103", "new", null],
        ["1104", "new", null],
        ["1105", "linked", null],
        ["1999", "new", null],
      ]
    );
  });

  test("an item that returns changed to another watch gets every change in one update, and later only its new reasons", async () => {
    const { supplier, watches, path } = await setup({ watches: [{}, { excludeBrands: ["Hornet"] }] });
    const site = createSite();
    site.product("1151", { model: "Mini", options: [{ name: "Чорний", id: "1" }] });
    for (const id of ["1152", "1153"]) site.product(id);
    site.listing(path(0), ["1151", "1152"]);
    site.listing(path(1), ["1153"]);
    await crawl(supplier, site);
    site.listing(path(0), ["1152"]);
    await crawl(supplier, site);
    await crawl(supplier, site);
    const gone = await itemOf(supplier, "1151");
    assert.deepEqual([gone.state, gone.stateBeforeGone, gone.missedRuns], ["gone", "new", 2]);

    site.product("1151", { price: 1200, brand: null, model: null, inStock: false, options: [] });
    site.listing(path(1), ["1151", "1153"]);
    const result = await crawl(supplier, site);
    const returned = await itemOf(supplier, "1151");
    const changes = {
      price: { from: 1000, to: 1200 },
      inStock: { from: true, to: false },
      options: { from: [{ name: "Чорний", id: "1" }], to: [] },
    };
    const excluded = [{ code: "brand-excluded", value: "Hornet" }];
    assert.deepEqual(returned.lastChange, {
      at: now().toISOString(),
      fields: changes,
      state: { from: "gone", to: "ignored" },
      ignoredReasons: excluded,
    });
    assert.deepEqual(
      [returned.state, returned.ignoredBy, returned.stateBeforeGone, returned.missedRuns, returned.brand, returned.model, Number(returned.price)],
      ["ignored", "rule", null, 0, "Hornet", "Mini", 1200]
    );
    assert.equal(returned.watch.documentId, watches[1].documentId);
    assert.equal(returned.reportedNewAt, gone.reportedNewAt);
    const run = watchResult(result, 1);
    assert.deepEqual(run.returnedItems.map((item) => [item.externalId, item.previousState, item.state, item.reasons]), [
      ["1151", "gone", "ignored", excluded],
    ]);
    assert.deepEqual(run.changedItems.map((item) => [item.externalId, item.changes]), [["1151", changes]]);
    assert.deepEqual([run.newItems, run.ignoredItems], [[], []]);
    assert.equal(run.counts.updated, 1);

    await strapi.documents(SUPPLIER_WATCH_UID).update({ documentId: watches[1].documentId, data: { excludeBrands: [], requireInStock: true } });
    const again = watchResult(await crawl(supplier, site), 1);
    assert.deepEqual((await itemOf(supplier, "1151")).lastChange, {
      at: now().toISOString(),
      fields: {},
      ignoredReasons: [{ code: "out-of-stock", value: null }],
    });
    assert.deepEqual([again.changedItems, again.returnedItems, again.ignoredItems, ids(again.newItems)], [[], [], [], ["1153"]]);
    assert.equal(again.counts.updated, 2);

    const { updatedAt } = await itemOf(supplier, "1151");
    assert.equal(watchResult(await crawl(supplier, site), 1).counts.updated, 0);
    assert.equal((await itemOf(supplier, "1151")).updatedAt, updatedAt);
  });

  test("a linked item whose product link was removed is re-evaluated, a drafted one stays drafted", async () => {
    const { supplier, path } = await setup({ watches: [{ excludeBrands: ["Tiaga"] }] });
    const site = createSite();
    site.product("1151");
    site.product("1152", { name: "Чаша Tiaga", brand: "Tiaga" });
    site.product("1153");
    site.listing(path(), ["1151", "1152", "1153"]);
    await crawl(supplier, site);
    const first = await linkProduct(supplier, "1151");
    const second = await linkProduct(supplier, "1152");
    const third = await linkProduct(supplier, "1153");
    await setState(supplier, "1153", "drafted");
    await crawl(supplier, site);
    assert.equal((await itemOf(supplier, "1151")).state, "linked");
    assert.equal((await itemOf(supplier, "1152")).state, "linked");

    for (const product of [first, second, third]) await unlinkProduct(product);
    const run = watchResult(await crawl(supplier, site));
    assert.deepEqual(
      (await itemRows(supplier)).map((row) => [row.externalId, row.state]),
      [
        ["1151", "new"],
        ["1152", "ignored"],
        ["1153", "drafted"],
      ]
    );
    assert.deepEqual(run.newItems, [], "an item reported new once is not reported again");
    assert.deepEqual(run.ignoredItems.map((item) => [item.externalId, item.previousState, item.reasons]), [
      ["1152", "linked", [{ code: "brand-excluded", value: "Tiaga" }]],
    ]);
    assert.deepEqual(run.linkedItems, []);
  });

  test("an item is reported new once even when requireInStock flips it back and forth", async () => {
    const { supplier, path } = await setup({ watches: [{ requireInStock: true }] });
    const site = createSite();
    site.product("1201");
    site.listing(path(), ["1201"]);
    const first = watchResult(await crawl(supplier, site));
    assert.deepEqual(ids(first.newItems), ["1201"]);
    const reportedAt = (await itemOf(supplier, "1201")).reportedNewAt;
    assert.equal(new Date(reportedAt).getTime(), clock);

    site.product("1201", { inStock: false });
    const out = watchResult(await crawl(supplier, site));
    assert.deepEqual(ids(out.ignoredItems), ["1201"]);
    site.product("1201", { inStock: true });
    const back = watchResult(await crawl(supplier, site));
    assert.deepEqual(back.newItems, []);
    const stored = await itemOf(supplier, "1201");
    assert.equal(stored.state, "new", "the item stays new for the drafting agent");
    assert.equal(new Date(stored.reportedNewAt).getTime(), new Date(reportedAt).getTime());
  });

  test("a gone linked item whose product page fails stays gone until a page loads", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["1251", "1252"]) site.product(id);
    site.listing(path(), ["1251", "1252"]);
    await crawl(supplier, site);
    await linkProduct(supplier, "1252");
    site.listing(path(), ["1251"]);
    await crawl(supplier, site);
    await crawl(supplier, site);
    assert.equal((await itemOf(supplier, "1252")).state, "gone");

    site.listing(path(), ["1251", "1252"]);
    site.fail(`${BASE}1252_item/`);
    const failed = watchResult(await crawl(supplier, site));
    assert.deepEqual(failed.returnedItems, []);
    assert.deepEqual(failed.linkedItems, []);
    assert.deepEqual(
      failed.errors.map(({ code, externalId, itemState, status }) => [code, externalId, itemState, status]),
      [["product-page", "1252", "gone", 500]]
    );
    let stored = await itemOf(supplier, "1252");
    assert.equal(stored.state, "gone");
    assert.equal(stored.missedRuns, 2);
    assert.equal(stored.lastPageError.status, 500);

    site.heal(`${BASE}1252_item/`);
    const back = watchResult(await crawl(supplier, site));
    assert.deepEqual(back.returnedItems.map((item) => [item.externalId, item.state]), [["1252", "linked"]]);
    stored = await itemOf(supplier, "1252");
    assert.equal(stored.state, "linked");
    assert.equal(stored.lastPageError, null);
  });

  test("an item owned by a watch that stopped listing it is not missed while the watch listing it fails", async () => {
    const { supplier, watches, path } = await setup({ watches: [{}, { excludeBrands: ["Hornet"] }] });
    const site = createSite();
    for (const id of ["1301", "1302", "1303"]) site.product(id);
    site.listing(path(0), ["1301", "1302"]);
    site.listing(path(1), ["1302", "1303"]);
    await crawl(supplier, site);
    assert.equal((await itemOf(supplier, "1302")).watch.documentId, watches[0].documentId);

    site.listing(path(0), ["1301"]);
    site.fail(site.pageUrl(path(1), 1));
    for (let run = 0; run < 3; run += 1) {
      const result = await crawl(supplier, site);
      assert.equal(result.status, "partial");
      assert.equal(result.missesCounted, false);
      assert.ok(result.watches.every((watch) => watch.missedItems.length === 0 && watch.goneItems.length === 0));
    }
    let stored = await itemOf(supplier, "1302");
    assert.equal(stored.state, "new");
    assert.equal(stored.missedRuns, 0);
    assert.equal(stored.watch.documentId, watches[0].documentId, "ownership stays while the other watch fails");

    site.heal(site.pageUrl(path(1), 1));
    const healed = await crawl(supplier, site);
    assert.equal(healed.status, "ok");
    stored = await itemOf(supplier, "1302");
    assert.equal(stored.watch.documentId, watches[1].documentId, "ownership moves to the watch that lists the item");
    assert.equal(stored.state, "ignored", "eligibility follows the new owner");
    assert.deepEqual(stored.lastChange.ignoredReasons, [{ code: "brand-excluded", value: "Hornet" }]);
    assert.deepEqual(
      watchResult(healed, 1).ignoredItems.map((item) => [item.externalId, item.watchDocumentId]),
      [["1302", watches[1].documentId]]
    );
    assert.equal((await itemOf(supplier, "1303")).state, "ignored");
  });

  test("a partial run of selected watches counts no misses", async () => {
    const { supplier, watches, path } = await setup({ watches: [{}, {}] });
    const site = createSite();
    for (const id of ["1351", "1352", "1353"]) site.product(id);
    site.listing(path(0), ["1351", "1352"]);
    site.listing(path(1), ["1352", "1353"]);
    await crawl(supplier, site);

    site.listing(path(0), ["1351"]);
    site.listing(path(1), ["1353"]);
    for (let run = 0; run < 3; run += 1) {
      const result = await crawl(supplier, site, { watchDocumentIds: [watches[0].documentId] });
      assert.equal(result.partialRun, true);
      assert.equal(result.missesCounted, false);
      assert.equal(result.watches.length, 1);
      assert.deepEqual(watchResult(result).missedItems, []);
    }
    assert.equal((await itemOf(supplier, "1352")).missedRuns, 0);
    assert.equal((await itemOf(supplier, "1353")).missedRuns, 0);

    const full = await crawl(supplier, site);
    assert.equal(full.missesCounted, true);
    assert.deepEqual(ids(watchResult(full, 0).missedItems), ["1352"]);
  });

  test("the shrink check compares with what the watch itself listed last time", async () => {
    const { supplier, watches, path } = await setup({ watches: [{}, {}] });
    const site = createSite();
    const all = ["1401", "1402", "1403", "1404", "1405", "1406"];
    for (const id of [...all, "1407"]) site.product(id);
    site.listing(path(0), all);
    site.listing(path(1), ["1407"]);
    await crawl(supplier, site);
    const lastListed = async (index) =>
      (await strapi.db.query(SUPPLIER_WATCH_UID).findOne({ where: { documentId: watches[index].documentId } })).lastListedCount;
    assert.equal(await lastListed(0), 6);
    assert.equal(await lastListed(1), 1);

    site.listing(path(0), ["1401", "1402", "1403"]);
    site.listing(path(1), ["1404", "1405", "1406", "1407"]);
    const moved = await crawl(supplier, site);
    assert.equal(moved.status, "ok");
    assert.equal((await itemOf(supplier, "1404")).watch.documentId, watches[1].documentId);
    assert.equal(await lastListed(0), 3);

    site.listing(path(0), ["1401", "1402"]);
    const smaller = await crawl(supplier, site);
    assert.equal(watchResult(smaller, 0).status, "ok", "items that moved to another watch do not count for this one");

    site.listing(path(1), ["1404"]);
    const shrunk = await crawl(supplier, site);
    assert.equal(watchResult(shrunk, 1).status, "failed");
    assert.equal(watchResult(shrunk, 1).reason.code, "listing-shrank");
    assert.equal(await lastListed(1), 4, "a failed run keeps the baseline");
  });

  test("a write error is reported for its card and the run still completes", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("1451");
    site.product("1452", { name: `Кальян ${"x".repeat(300)}` });
    site.product("1453");
    site.listing(path(), ["1451", "1452", "1453"]);
    const result = await crawl(supplier, site);
    assert.equal(result.status, "ok");
    const run = watchResult(result);
    assert.equal(run.status, "ok");
    assert.deepEqual(ids(run.newItems), ["1451", "1453"]);
    assert.equal(run.counts.writeErrors, 1);
    assert.deepEqual(
      run.errors.map(({ code, externalId }) => [code, externalId]),
      [["write", "1452"]]
    );
    assert.deepEqual((await itemRows(supplier)).map((row) => row.externalId), ["1451", "1453"]);
  });

  test("writes the database refuses at COMMIT leave no trace in the run, and the next run repeats them", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    const first = ["1461", "1462", "1463", "1464", "1465", "1466", "1467", "1468"];
    for (const id of first) site.product(id, { costPrice: 700 });
    site.listing(path(), first);
    await crawl(supplier, site);
    for (const id of ["1461", "1462"]) await linkProduct(supplier, id);
    const change = async (externalId, data) =>
      strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: (await itemOf(supplier, externalId)).id }, data });
    const oldError = { url: BASE, status: 503 };
    await change("1465", { missedRuns: 1 });
    await change("1466", { missedRuns: 1 });
    await change("1467", { state: "gone", lastPageError: oldError });
    await change("1468", { state: "gone", lastPageError: oldError });

    for (const id of ["1461", "1462"]) site.product(id, { price: 1500, costPrice: 800 });
    const failingPage = site.product("1467");
    site.fail(failingPage);
    for (const id of ["1469", "1470"]) site.product(id, { costPrice: 700 });
    site.listing(path(), ["1461", "1462", "1467", "1469", "1470"]);

    const before = await itemRows(supplier);
    const refused = ["1461", "1463", "1465", "1467", "1468", "1469"];
    const accepted = ["1462", "1464", "1466", "1470"];
    // 1461 is refused only with its new price, so a later mark of its page would be accepted.
    const when = `new.external_id in ('1463', '1465', '1467', '1468', '1469') or (new.external_id = '1461' and new.price = 1500)`;
    const result = await refusingCommits(strapi, { table: "supplier_items", when }, () => crawl(supplier, site));

    assert.deepEqual([result.status, result.reason], ["ok", null]);
    const run = watchResult(result);
    const { created, updated, unchanged, missed, gone, writeErrors, costPricesRead } = run.counts;
    assert.deepEqual(
      { created, updated, unchanged, missed, gone, writeErrors, costPricesRead },
      { created: 1, updated: 1, unchanged: 0, missed: 1, gone: 1, writeErrors: 6, costPricesRead: 2 }
    );
    assert.deepEqual(
      Object.fromEntries(["newItems", "changedItems", "linkedItems", "missedItems", "goneItems", "returnedItems", "ignoredItems"].map((list) => [list, ids(run[list])])),
      { newItems: ["1470"], changedItems: ["1462"], linkedItems: ["1462"], missedItems: ["1464"], goneItems: ["1466"], returnedItems: [], ignoredItems: [] }
    );
    const refusedWrites = run.errors.filter(({ code }) => code === "write");
    assert.deepEqual(ids(refusedWrites), refused);
    assert.ok(refusedWrites.every(({ message }) => /refused at commit/.test(message)));

    const rows = await itemRows(supplier);
    const of = (list, externalIds) => list.filter((row) => externalIds.includes(row.externalId));
    assert.deepEqual(of(rows, refused), of(before, refused), "a refused item stays as it was, its page mark included");
    assert.deepEqual(of(rows, accepted).map((row) => [row.externalId, row.state, row.missedRuns, Number(row.price)]), [
      ["1462", "linked", 0, 1500],
      ["1464", "new", 1, 1000],
      ["1466", "gone", 2, 1000],
      ["1470", "new", 0, 1000],
    ]);
    const documentIds = new Map(rows.map((row) => [row.externalId, row.documentId]));
    assert.deepEqual([...result.confirmedCosts.keys()].sort(), ["1462", "1470"].map((id) => documentIds.get(id)).sort());
    assert.deepEqual([...result.itemIdentities.values()].map(({ externalId }) => externalId).sort(), rows.map((row) => row.externalId));

    const next = watchResult(await crawl(supplier, site));
    assert.equal(next.counts.writeErrors, 0);
    assert.deepEqual(
      [ids(next.newItems), ids(next.changedItems), ids(next.linkedItems), ids(next.missedItems), ids(next.goneItems)],
      [["1469"], ["1461"], ["1461", "1462"], ["1463"], ["1464", "1465"]]
    );
    assert.deepEqual(next.changedItems[0].changes.price, { from: 1000, to: 1500 });
    const saved = new Map((await itemRows(supplier)).map((row) => [row.externalId, row]));
    assert.equal(saved.get("1467").lastPageError.status, 500);
    assert.equal(saved.get("1468").lastPageError, null);
  });

  test("an item the database refuses at COMMIT is not counted among those that kept their cost", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["1471", "1472"]) site.product(id, { costPrice: 700 });
    site.listing(path(), ["1471", "1472"]);
    await crawl(supplier, site);
    for (const id of ["1471", "1472"]) await linkProduct(supplier, id);
    for (const id of ["1471", "1472"]) site.product(id, { price: 1500, costPrice: null });

    const adapter = { ...fakeAdapter, loadCosts: async () => ({ costs: new Map() }) };
    const run = () => crawl(supplier, site, { adapter, sessionFetchText: site.fetchText });
    const when = "new.external_id = '1471' and new.price = 1500";
    const result = await refusingCommits(strapi, { table: "supplier_items", when }, run);
    assert.equal(watchResult(result).counts.writeErrors, 1);
    assert.deepEqual(result.warnings.map(({ code, count }) => [code, count]), [["dealer-cost-missing", 1]]);
    assert.deepEqual((await run()).warnings.map(({ code, count }) => [code, count]), [["dealer-cost-missing", 2]]);
  });

  test("an unexpected error fails its watch, or the run, and a result is still returned", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("1471");
    site.listing(path(), ["1471"]);
    const broken = { ...fakeAdapter, parseListing: () => ({ items: null, nextUrl: null }) };
    const result = await crawl(supplier, site, { adapter: broken });
    assert.equal(result.status, "failed");
    assert.equal(watchResult(result).status, "failed");
    assert.equal(watchResult(result).reason.code, "unexpected-error");

    const database = {
      query: (uid) =>
        uid === SUPPLIER_ITEM_UID
          ? { findMany: async () => { throw new Error("database is down"); } }
          : strapi.db.query(uid),
    };
    const brokenStrapi = new Proxy(strapi, {
      get: (target, property) => {
        if (property === "db") return database;
        const value = Reflect.get(target, property);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    nextDay();
    const down = await crawlSupplier({ strapi: brokenStrapi, supplier: supplier.documentId, fetchText: site.fetchText, adapter: fakeAdapter, now });
    assert.equal(down.status, "failed");
    assert.deepEqual(down.reason, { code: "unexpected-error", status: null, message: "database is down" });
    const stored = await strapi.db.query(SUPPLIER_UID).findOne({ where: { documentId: supplier.documentId } });
    assert.equal(stored.lastRunStatus, "failed", "the run lock is released");
    assert.equal((await crawl(supplier, site)).status, "ok");
  });

  test("a listing that loops or has too many pages fails the watch", async () => {
    const { supplier, path } = await setup();
    const listing = (page, nextPage) => ({
      url: site.pageUrl(path(), page),
      status: 200,
      text: JSON.stringify({
        kind: "listing",
        items: [{ externalId: String(1500 + page), url: `${BASE}${1500 + page}_item/`, name: "x", price: 1, inStock: true }],
        nextUrl: nextPage ? site.pageUrl(path(), nextPage) : null,
      }),
    });
    const site = createSite();
    const pages = { 1: 2, 2: 3, 3: 1 };
    const fetchText = async (url) => {
      for (const [page, next] of Object.entries(pages)) if (url === site.pageUrl(path(), Number(page))) return listing(Number(page), next);
      throw new HttpError("HTTP 404", { url, status: 404 });
    };
    const loop = watchResult(await crawl(supplier, site, { fetchText }));
    assert.equal(loop.status, "failed");
    assert.equal(loop.reason.code, "pagination-loop");
    assert.equal(loop.reason.url, site.pageUrl(path(), 1));

    pages[3] = null;
    const tooMany = watchResult(await crawl(supplier, site, { fetchText, maxListingPages: 2 }));
    assert.equal(tooMany.status, "failed");
    assert.equal(tooMany.reason.code, "too-many-pages");
    assert.equal((await itemRows(supplier)).length, 0);
  });

  test("items listed in a banned sub-category of a broader watch are ignored", async () => {
    const { supplier, watches, path } = await setup({ watches: [{}, {}] });
    const banned = `${path(0)}banned/`;
    await withSettings({ bannedCategoryUrls: [`${BASE}${banned}`, `${BASE}elsewhere/`] }, async () => {
      const site = createSite();
      for (const id of ["1551", "1552", "1553", "1554"]) site.product(id);
      site.listing(path(0), ["1551", "1552", "1553"]);
      site.listing(path(1), ["1554"]);
      site.listing(banned, ["1552", "1553"]);
      await crawl(supplier, site);
      const first = await crawl(supplier, site);
      assert.deepEqual(
        site.listingRequests().filter((url) => url.includes("banned")).length,
        2,
        "the banned listing is read once per run"
      );
      assert.deepEqual(first.bannedListings, [
        { url: site.pageUrl(banned, 1), status: "ok", pages: 1, listed: 2, reason: null, watches: [watches[0].documentId] },
      ]);
      assert.deepEqual(
        (await itemRows(supplier)).map((row) => [row.externalId, row.state]),
        [
          ["1551", "new"],
          ["1552", "ignored"],
          ["1553", "ignored"],
          ["1554", "new"],
        ]
      );
      assert.deepEqual((await itemOf(supplier, "1552")).lastChange.ignoredReasons, [
        { code: "banned-category", value: `${BASE}${banned}` },
      ]);

      site.fail(site.pageUrl(banned, 1));
      site.product("1555");
      site.listing(path(0), ["1551", "1552", "1553", "1555"]);
      const failed = await crawl(supplier, site);
      assert.equal(failed.status, "partial");
      assert.equal(watchResult(failed, 0).status, "failed");
      assert.equal(watchResult(failed, 0).reason.code, "banned-listing-error");
      assert.equal(watchResult(failed, 1).status, "ok");
      assert.equal(await itemOf(supplier, "1555"), undefined, "nothing is recorded while the banned listing is unknown");
    });
  });

  test("reported URLs carry no credentials", async () => {
    const { supplier } = await setup({ watches: [{ listingUrl: "https://user:secret@supplier.test/listing-creds/" }] });
    const site = createSite();
    const result = await crawl(supplier, site);
    const run = watchResult(result);
    assert.equal(run.status, "failed");
    assert.doesNotMatch(JSON.stringify(result), /secret|user:/);
    assert.equal(run.watch.listingUrl, "https://supplier.test/listing-creds/");

    const real = await setup({ watches: [{ listingUrl: "https://user:secret@opt.kalyanchik.ua/kaljany/" }] });
    nextDay();
    const refused = await crawlSupplier({ strapi, supplier: real.supplier.documentId, fetchText: site.fetchText, now });
    assert.equal(watchResult(refused).reason.code, "invalid-listing-url");
    assert.doesNotMatch(JSON.stringify(refused), /secret/);
  });

  test("a disabled supplier, no matching watch and a running supplier are skipped", async () => {
    const { supplier, watches, path } = await setup();
    const site = createSite();
    site.product("1601");
    site.listing(path(), ["1601"]);

    const none = await crawl(supplier, site, { watchDocumentIds: ["missing"] });
    assert.equal(none.status, "skipped");
    assert.equal(none.reason.code, "no-watches");
    await strapi.documents(SUPPLIER_WATCH_UID).update({ documentId: watches[0].documentId, data: { enabled: false } });
    assert.equal((await crawl(supplier, site)).reason.code, "no-watches");
    await strapi.documents(SUPPLIER_WATCH_UID).update({ documentId: watches[0].documentId, data: { enabled: true } });

    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { enabled: false } });
    const disabled = await crawl(supplier, site);
    assert.equal(disabled.status, "skipped");
    assert.equal(disabled.reason.code, "supplier-disabled");
    assert.deepEqual(disabled.watches, []);
    await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: { enabled: true } });
    assert.equal(site.requests.length, 0);

    const missing = await crawlSupplier({ strapi, supplier: "no-such-supplier", fetchText: site.fetchText, adapter: fakeAdapter, now });
    assert.equal(missing.reason.code, "supplier-not-found");

    let release;
    const gate = new Promise((resolve) => {
      release = resolve;
    });
    const slow = { ...site, fetchText: async (url) => (await gate, site.fetchText(url)) };
    nextDay();
    const firstRun = crawlSupplier({ strapi, supplier: supplier.documentId, fetchText: slow.fetchText, adapter: fakeAdapter, now });
    await new Promise((resolve) => setTimeout(resolve, 50));
    const second = await crawl(supplier, site);
    assert.equal(second.status, "skipped");
    assert.equal(second.reason.code, "already-running");
    release();
    assert.equal((await firstRun).status, "ok");
    const stored = await strapi.db.query(SUPPLIER_UID).findOne({ where: { documentId: supplier.documentId } });
    assert.equal(stored.lastRunStatus, "ok");

    const markedAt = clock + 24 * 60 * 60 * 1000;
    await strapi.db.query(SUPPLIER_UID).update({ where: { id: stored.id }, data: { lastRunStatus: "running", lastRunAt: new Date(markedAt) } });
    const at = (offset) => () => new Date(markedAt + offset);
    const options = { strapi, supplier: supplier.documentId, fetchText: site.fetchText, adapter: fakeAdapter };
    const guarded = await crawlSupplier({ ...options, now: at(STALE_RUN_MS - 1000) });
    assert.equal(guarded.reason?.code, "already-running", "another process holds the run");
    const staleRun = await crawlSupplier({ ...options, now: at(STALE_RUN_MS + 1000) });
    assert.equal(staleRun.status, "ok", "a stale running mark is taken over");
    clock = markedAt + STALE_RUN_MS + 1000;
  });

  test("a dealer sample holds Kalyanchik crawls until release while Storm crawls run", async () => {
    const dealer = await setup();
    const dealerSite = createSite();
    dealerSite.product("1602");
    dealerSite.listing(dealer.path(), ["1602"]);

    const storm = await setup({ adapter: "stormhookah" });
    const stormSite = createSite();
    stormSite.product("1603");
    stormSite.listing(storm.path(), ["1603"]);

    const release = acquireDealerSampleLock(dealer.supplier);
    assert.equal(typeof release, "function");
    let dealerFinished = false;
    const dealerRun = crawl(dealer.supplier, dealerSite).finally(() => { dealerFinished = true; });
    let stormRun;
    try {
      stormRun = await crawl(storm.supplier, stormSite);
      assert.equal(dealerFinished, false);
      assert.deepEqual(dealerSite.requests, []);
    } finally {
      release();
      await dealerRun;
    }
    assert.equal(stormRun.status, "ok");
    const dealerResult = await dealerRun;
    assert.equal(dealerResult.status, "ok", JSON.stringify(dealerResult));
  });

  test("the work list holds linked, drafted and gone items with product rows, minus failed page loads", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["1701", "1702", "1703", "1704", "1705", "1706"]) site.product(id);
    site.listing(path(), ["1701", "1702", "1703", "1704", "1705", "1706"]);
    await crawl(supplier, site);
    const linked = await linkProduct(supplier, "1701");
    await linkProduct(supplier, "1702");
    await linkProduct(supplier, "1703");
    await linkProduct(supplier, "1704", { supplierOption: "Червоний" });
    await setState(supplier, "1704", "drafted");
    await crawl(supplier, site);
    site.listing(path(), ["1701", "1702", "1704", "1705", "1706"]);
    await crawl(supplier, site);
    await crawl(supplier, site);
    site.fail(`${BASE}1702_item/`);
    const last = await crawl(supplier, site);

    const workList = await loadSupplierWorkList({ strapi, supplier: supplier.documentId, runAt: last.startedAt });
    assert.deepEqual(
      workList.products.map(({ rows, links }) => [links.map((link) => [link.item.externalId, link.item.state, link.option]), rows.length]),
      [
        [[["1701", "linked", null]], 4],
        [[["1702", "linked", null]], 4],
        [[["1703", "gone", null]], 4],
        [[["1704", "drafted", "Червоний"]], 4],
      ]
    );
    assert.equal(workList.linkedProducts, 4);
    assert.deepEqual(workList.excluded.map((item) => [item.externalId, item.reason, item.lastPageError.status]), [["1702", "page-error", 500]]);
    const [first] = workList.products;
    assert.equal(first.links[0].item.price, 1000);
    assert.equal(first.links[0].supplier.documentId, supplier.documentId);
    assert.deepEqual(Object.keys(first.rows[0]).sort(), ["discount", "documentId", "id", "locale", "numberOf", "price", "publishedAt", "purchasePrice", "restockHeldUntil"]);
    assert.equal(first.documentId, linked.documentId);
    assert.ok(first.rows.every((row) => row.documentId === linked.documentId));
    assert.deepEqual(new Set(first.rows.map((row) => `${row.locale}:${row.publishedAt ? "published" : "draft"}`)), new Set(["uk:published", "uk:draft", "ru:published", "ru:draft"]));
  });
  const workListAfter = async (supplier, result) => {
    const workList = await loadSupplierWorkList({ strapi, supplier: supplier.documentId, runAt: result.startedAt });
    const excluded = new Set(workList.excluded.map((item) => item.documentId));
    return {
      items: workList.products
        .flatMap(({ links }) => links.map((link) => link.item))
        .filter((item) => !excluded.has(item.documentId))
        .map((item) => item.externalId)
        .sort(),
      excluded: workList.excluded.map((item) => [item.externalId, item.reason]).sort(),
    };
  };

  test("the work list leaves out linked items the current run did not see", async () => {
    const { supplier, watches, path } = await setup({ watches: [{}, {}, {}] });
    const site = createSite();
    for (const id of ["2001", "2002", "2003", "2011", "2021"]) site.product(id);
    site.listing(path(0), ["2001", "2002", "2003"]);
    site.listing(path(1), ["2011"]);
    site.listing(path(2), ["2021"]);
    await crawl(supplier, site);
    for (const id of ["2001", "2002", "2011", "2021"]) await linkProduct(supplier, id);
    const linked = await crawl(supplier, site);
    assert.deepEqual(await workListAfter(supplier, linked), { items: ["2001", "2002", "2011", "2021"], excluded: [] });

    site.listing(path(0), ["2001", "2003"]);
    const missedOnce = await crawl(supplier, site);
    assert.equal(missedOnce.missesCounted, true);
    assert.deepEqual(await workListAfter(supplier, missedOnce), {
      items: ["2001", "2011", "2021"],
      excluded: [["2002", "not-seen-this-run"]],
    });
    assert.equal((await itemOf(supplier, "2002")).state, "linked", "a single miss keeps the state, but not the data");

    site.listing(path(0), ["2001", "2002", "2003"]);
    site.fail(site.pageUrl(path(1), 1));
    const failing = await crawl(supplier, site);
    assert.equal(failing.status, "partial");
    assert.deepEqual(await workListAfter(supplier, failing), {
      items: ["2001", "2002", "2021"],
      excluded: [["2011", "not-seen-this-run"]],
    });

    site.heal(site.pageUrl(path(1), 1));
    await strapi.documents(SUPPLIER_WATCH_UID).update({ documentId: watches[2].documentId, data: { enabled: false } });
    const disabled = await crawl(supplier, site);
    assert.equal(disabled.status, "ok");
    assert.deepEqual(await workListAfter(supplier, disabled), {
      items: ["2001", "2002", "2011"],
      excluded: [["2021", "not-seen-this-run"]],
    });

    await strapi.documents(SUPPLIER_WATCH_UID).update({ documentId: watches[2].documentId, data: { enabled: true } });
    const selected = await crawl(supplier, site, { watchDocumentIds: [watches[0].documentId] });
    assert.equal(selected.partialRun, true);
    assert.deepEqual(await workListAfter(supplier, selected), {
      items: ["2001", "2002"],
      excluded: [
        ["2011", "not-seen-this-run"],
        ["2021", "not-seen-this-run"],
      ],
    });

    await strapi.documents(SUPPLIER_WATCH_UID).delete({ documentId: watches[2].documentId });
    const deleted = await crawl(supplier, site);
    assert.equal((await itemOf(supplier, "2021")).watch, null);
    assert.deepEqual(await workListAfter(supplier, deleted), {
      items: ["2001", "2002", "2011"],
      excluded: [["2021", "not-seen-this-run"]],
    });

    await assert.rejects(loadSupplierWorkList({ strapi, supplier: supplier.documentId }), /start time of the crawl/);
  });

  test("a gone item stays in the work list after a failed page load, and the error clears when it is missed again", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["2101", "2102", "2103"]) site.product(id);
    site.listing(path(), ["2101", "2102", "2103"]);
    await crawl(supplier, site);
    await linkProduct(supplier, "2103");
    site.listing(path(), ["2101", "2102"]);
    await crawl(supplier, site);
    await crawl(supplier, site);
    assert.equal((await itemOf(supplier, "2103")).state, "gone");

    site.listing(path(), ["2101", "2102", "2103"]);
    site.fail(`${BASE}2103_item/`);
    const failed = await crawl(supplier, site);
    assert.equal((await itemOf(supplier, "2103")).lastPageError.status, 500);
    assert.deepEqual(await workListAfter(supplier, failed), { items: ["2103"], excluded: [] });

    site.listing(path(), ["2101", "2102"]);
    const missed = await crawl(supplier, site);
    assert.equal(missed.missesCounted, true);
    const stored = await itemOf(supplier, "2103");
    assert.equal(stored.state, "gone");
    assert.equal(stored.lastPageError, null);
    assert.deepEqual(await workListAfter(supplier, missed), { items: ["2103"], excluded: [] });
  });

  const strictAdapter = {
    ...fakeAdapter,
    normalizeUrl: (raw, base = BASE) => {
      const url = new URL(raw, base);
      if (url.username || url.password) throw new Error("URLs with credentials are not accepted");
      if (url.hostname !== "supplier.test") throw new Error(`not a supplier.test URL: ${url.hostname}`);
      if (/^\/uk\//.test(url.pathname)) throw new Error("the Ukrainian version is not supported");
      return url.href;
    },
  };

  test("a banned category on the supplier's host that the adapter refuses fails the watches instead of being skipped", async () => {
    const { supplier, watches, path } = await setup({ watches: [{}, {}] });
    const site = createSite();
    for (const id of ["2201", "2202", "2203"]) site.product(id);
    site.listing(path(0), ["2201", "2202"]);
    site.listing(path(1), ["2203"]);
    const withAdapter = { adapter: strictAdapter };

    const unknownPlace = `${BASE}uk/${path(0)}banned/`;
    await withSettings({ bannedCategoryUrls: [unknownPlace, "https://other-supplier.test/kaljany/nakladki/"] }, async () => {
      const result = await crawl(supplier, site, withAdapter);
      assert.equal(result.status, "failed");
      assert.deepEqual(
        result.watches.map((watch) => [watch.status, watch.reason.code]),
        [
          ["failed", "banned-url-invalid"],
          ["failed", "banned-url-invalid"],
        ]
      );
      assert.equal(result.bannedListings.length, 1, "a URL of another supplier is skipped quietly");
      assert.deepEqual(
        [result.bannedListings[0].url, result.bannedListings[0].status, result.bannedListings[0].reason.code, result.bannedListings[0].watches],
        [unknownPlace, "failed", "banned-url-invalid", [watches[0].documentId, watches[1].documentId]]
      );
      assert.equal((await itemRows(supplier)).length, 0, "nothing is recorded while the ban cannot be applied");
      const report = formatMcpRunReport({ supplier: result.supplier, mode: "report", status: result.status, reason: result.reason, crawl: result, apply: { changes: [], warnings: [], excluded: [], heldBack: [] } });
      assert.ok(report.some((line) => line.includes(unknownPlace) && line.includes("не вдалося розібрати")));
    });

    const knownPlace = `https://user:secret@supplier.test/${path(0)}banned/`;
    await withSettings({ bannedCategoryUrls: [knownPlace] }, async () => {
      const result = await crawl(supplier, site, withAdapter);
      assert.equal(result.status, "partial");
      assert.deepEqual(result.watches.map((watch) => watch.status), ["failed", "ok"], "only the watch the URL lies under fails");
      assert.equal(result.bannedListings[0].url, `https://supplier.test/${path(0)}banned/`);
      assert.doesNotMatch(JSON.stringify(result), /secret/);
      assert.deepEqual((await itemRows(supplier)).map((row) => row.externalId), ["2203"]);
    });
  });

  test("a shrunk listing becomes the new baseline after two failed runs with the same count, or when a person clears it", async () => {
    const { supplier, watches, path } = await setup();
    const site = createSite();
    const all = ["2401", "2402", "2403", "2404", "2405", "2406"];
    for (const id of all) site.product(id);
    site.listing(path(), all);
    await crawl(supplier, site);
    const watchRow = () => strapi.db.query(SUPPLIER_WATCH_UID).findOne({ where: { documentId: watches[0].documentId } });

    site.listing(path(), ["2401", "2402"]);
    const first = watchResult(await crawl(supplier, site));
    assert.equal(first.reason.code, "listing-shrank");
    assert.deepEqual([first.reason.listed, first.reason.previous, first.reason.runsLeft], [2, 6, 2]);
    assert.deepEqual(
      await watchRow().then((row) => [row.lastListedCount, row.shrinkCount, row.shrinkStreak]),
      [6, 2, 1]
    );

    site.listing(path(), ["2401"]);
    assert.equal(watchResult(await crawl(supplier, site)).reason.code, "listing-shrank");
    assert.deepEqual(await watchRow().then((row) => [row.shrinkCount, row.shrinkStreak]), [1, 1], "another count starts again");

    site.listing(path(), ["2401", "2402"]);
    assert.equal(watchResult(await crawl(supplier, site)).reason.runsLeft, 2);
    const second = watchResult(await crawl(supplier, site));
    assert.equal(second.status, "failed");
    assert.equal(second.reason.runsLeft, 1);
    assert.deepEqual(await watchRow().then((row) => [row.shrinkCount, row.shrinkStreak]), [2, 2]);

    const accepted = await crawl(supplier, site);
    assert.equal(accepted.status, "ok");
    assert.deepEqual(watchResult(accepted).acceptedShrink, { from: 6, to: 2, runs: 2 });
    assert.equal(accepted.missesCounted, true, "gone detection works again");
    assert.deepEqual(ids(watchResult(accepted).missedItems), ["2403", "2404", "2405", "2406"]);
    assert.deepEqual(await watchRow().then((row) => [row.lastListedCount, row.shrinkCount, row.shrinkStreak]), [2, null, null]);
    const report = formatMcpRunReport({ supplier: accepted.supplier, mode: "report", status: "ok", crawl: accepted, apply: { changes: [], warnings: [], excluded: [], heldBack: [] } });
    assert.ok(report.some((line) => line.includes("прийнято як нову базу")));

    site.listing(path(), all);
    await crawl(supplier, site);
    site.listing(path(), ["2401"]);
    assert.equal(watchResult(await crawl(supplier, site)).reason.code, "listing-shrank");
    await strapi.documents(SUPPLIER_WATCH_UID).update({ documentId: watches[0].documentId, data: { lastListedCount: null } });
    const reset = await crawl(supplier, site);
    assert.equal(watchResult(reset).status, "ok", "a cleared baseline accepts the listing as it is");
    assert.deepEqual(await watchRow().then((row) => [row.lastListedCount, row.shrinkCount, row.shrinkStreak]), [1, null, null]);
  });

  test("an empty listing the adapter accepts is a shrink to zero and recovers the same way", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    for (const id of ["2451", "2452"]) site.product(id);
    site.listing(path(), ["2451", "2452"]);
    const emptyAllowed = {
      ...fakeAdapter,
      parseListing: (text) => {
        const page = JSON.parse(text);
        return { items: page.items, nextUrl: page.nextUrl, brands: [] };
      },
    };
    const options = { adapter: emptyAllowed };
    await crawl(supplier, site, options);

    site.listing(path(), []);
    for (const runsLeft of [2, 1]) {
      const run = watchResult(await crawl(supplier, site, options));
      assert.equal(run.status, "failed");
      assert.deepEqual([run.reason.code, run.reason.listed, run.reason.runsLeft], ["listing-shrank", 0, runsLeft]);
      const report = formatMcpRunReport({ supplier: { name: "S" }, mode: "report", status: "failed", crawl: { status: "failed", watches: [run] }, apply: {} });
      assert.ok(report.some((line) => line.includes("лістинг порожній")));
    }
    const accepted = await crawl(supplier, site, options);
    assert.equal(accepted.status, "ok");
    assert.deepEqual(ids(watchResult(accepted).missedItems), ["2451", "2452"]);
  });

  test("ignoredBy tells a person's decision from a rule", async () => {
    const { supplier, watches, path } = await setup({ watches: [{ excludeBrands: ["Tiaga"] }] });
    const site = createSite();
    for (const id of ["2301", "2303", "2304"]) site.product(id, { name: `Чаша Tiaga ${id}`, brand: "Tiaga" });
    site.product("2302");
    site.listing(path(), ["2301", "2302", "2303", "2304"]);
    await crawl(supplier, site);
    assert.deepEqual(
      (await itemRows(supplier)).map((row) => [row.externalId, row.state, row.ignoredBy]),
      [
        ["2301", "ignored", "rule"],
        ["2302", "new", null],
        ["2303", "ignored", "rule"],
        ["2304", "ignored", "rule"],
      ]
    );

    const item = async (id) => itemOf(supplier, id);
    await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: (await item("2301")).documentId, data: { state: "ignored", ignoredBy: "person" } });
    await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: (await item("2302")).documentId, data: { state: "ignored", ignoredBy: null } });
    assert.equal((await item("2302")).ignoredBy, "person", "an ignore without a source is a person's");
    assert.ok(Array.isArray((await item("2301")).lastChange.ignoredReasons), "the rule's reasons are still stored");

    await strapi.documents(SUPPLIER_WATCH_UID).update({ documentId: watches[0].documentId, data: { excludeBrands: [] } });
    await crawl(supplier, site);
    assert.deepEqual(
      (await itemRows(supplier)).map((row) => [row.externalId, row.state, row.ignoredBy]),
      [
        ["2301", "ignored", "person"],
        ["2302", "ignored", "person"],
        ["2303", "new", null],
        ["2304", "new", null],
      ]
    );

    await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: (await item("2301")).documentId, data: { state: "new", ignoredBy: "person" } });
    assert.equal((await item("2301")).ignoredBy, null, "a state other than ignored clears the source");
  });

  test("a linked item ignored by a person stays ignored, keeps its links and comes back ignored after it was gone", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("2351");
    site.product("2352");
    site.listing(path(), ["2351", "2352"]);
    await crawl(supplier, site);
    await linkProduct(supplier, "2351");
    await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId: (await itemOf(supplier, "2351")).documentId, data: { state: "ignored" } });

    site.product("2351", { price: 1700 });
    const run = watchResult(await crawl(supplier, site));
    assert.deepEqual(ids(run.linkedItems), ["2351"], "the crawl still reads the linked item");
    const stored = await itemOf(supplier, "2351");
    assert.deepEqual([stored.state, stored.ignoredBy, Number(stored.price)], ["ignored", "person", 1700]);

    site.listing(path(), ["2352"]);
    await crawl(supplier, site);
    await crawl(supplier, site);
    assert.deepEqual([(await itemOf(supplier, "2351")).state, (await itemOf(supplier, "2351")).stateBeforeGone], ["gone", "ignored"]);
    site.listing(path(), ["2351", "2352"]);
    await crawl(supplier, site);
    const back = await itemOf(supplier, "2351");
    assert.deepEqual([back.state, back.ignoredBy], ["ignored", "person"]);
  });

  test("the work list leaves a person-ignored linked item out of the decision until it is unignored", async () => {
    const { supplier, path } = await setup();
    const site = createSite();
    site.product("2361", { price: 900, inStock: false });
    site.listing(path(), ["2361"]);
    await crawl(supplier, site);
    const product = await linkProduct(supplier, "2361");
    const documentId = (await itemOf(supplier, "2361")).documentId;
    await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId, data: { state: "ignored", ignoredBy: "person" } });

    const decide = async (result) => {
      const workList = await loadSupplierWorkList({ strapi, supplier: supplier.documentId, runAt: result.startedAt });
      const plan = planChanges({ workList, watchDocumentIds: null });
      return {
        changes: plan.changes.filter((change) => change.productDocumentId === product.documentId).map((change) => [change.field, change.to]),
        unused: plan.unusedSuppliers.map((entry) => [entry.reason, entry.products]),
        excluded: workList.excluded.map((item) => item.externalId),
      };
    };
    assert.deepEqual(await decide(await crawl(supplier, site)), { changes: [], unused: [["item-ignored", 1]], excluded: [] });

    site.product("2399");
    site.listing(path(), ["2399"]);
    assert.deepEqual(await decide(await crawl(supplier, site)), { changes: [], unused: [["item-ignored", 1]], excluded: [] }, "an ignored item the run did not see is not a stale link either");

    await strapi.documents(SUPPLIER_ITEM_UID).update({ documentId, data: { state: "linked" } });
    site.listing(path(), ["2361", "2399"]);
    assert.deepEqual(await decide(await crawl(supplier, site)), {
      changes: [
        ["price", 900],
        ["numberOf", 0],
      ],
      unused: [],
      excluded: [],
    });
  });

  test("a rule-ignored item that gets linked becomes linked and drives its product", async () => {
    const { supplier, path } = await setup({ watches: [{ excludeBrands: ["Tiaga"] }] });
    const site = createSite();
    site.product("2371", { name: "Чаша Tiaga 2371", brand: "Tiaga", price: 700 });
    site.listing(path(), ["2371"]);
    await crawl(supplier, site);
    assert.deepEqual([(await itemOf(supplier, "2371")).state, (await itemOf(supplier, "2371")).ignoredBy], ["ignored", "rule"]);
    const product = await linkProduct(supplier, "2371");
    const result = await crawl(supplier, site);
    assert.deepEqual([(await itemOf(supplier, "2371")).state, (await itemOf(supplier, "2371")).ignoredBy], ["linked", null]);
    const workList = await loadSupplierWorkList({ strapi, supplier: supplier.documentId, runAt: result.startedAt });
    const plan = planChanges({ workList, watchDocumentIds: null });
    assert.deepEqual(plan.changes.filter((change) => change.productDocumentId === product.documentId).map((change) => [change.field, change.to]), [["price", 700]]);
    assert.deepEqual(plan.unusedSuppliers, []);
  });

  describe("a person's ignore or unignore made while the crawl runs", () => {
    const during = (site, url, action) => {
      let done = false;
      return async (requested) => {
        if (requested === url && !done) {
          done = true;
          await action();
        }
        return site.fetchText(requested);
      };
    };
    const setItem = (supplier, externalId, data) =>
      itemOf(supplier, externalId).then((row) => strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: row.id }, data }));
    const stateOf = async (supplier, externalId) => {
      const row = await itemOf(supplier, externalId);
      return [row.state, row.ignoredBy, row.stateBeforeGone];
    };

    test("an ignore of a gone item that returns in this run keeps it ignored", async () => {
      const { supplier, path } = await setup();
      const site = createSite();
      const url = site.product("2381");
      site.listing(path(), ["2381"]);
      await crawl(supplier, site);
      await setItem(supplier, "2381", { state: "gone", stateBeforeGone: "new", ignoredBy: null });
      const fetchText = during(site, url, () => setItem(supplier, "2381", { stateBeforeGone: "ignored" }));
      await crawl(supplier, site, { fetchText });
      assert.deepEqual(await stateOf(supplier, "2381"), ["ignored", "person", null]);
    });

    test("an unignore of a gone item that returns in this run brings it back new", async () => {
      const { supplier, path } = await setup();
      const site = createSite();
      const url = site.product("2382");
      site.listing(path(), ["2382"]);
      await crawl(supplier, site);
      await setItem(supplier, "2382", { state: "gone", stateBeforeGone: "ignored", ignoredBy: null });
      const fetchText = during(site, url, () => setItem(supplier, "2382", { stateBeforeGone: "new" }));
      await crawl(supplier, site, { fetchText });
      assert.deepEqual(await stateOf(supplier, "2382"), ["new", null, null]);
    });

    test("an ignore of an item this run marks gone survives its return", async () => {
      const { supplier, path } = await setup();
      const site = createSite();
      site.product("2383");
      site.product("2384");
      site.listing(path(), ["2383", "2384"]);
      await crawl(supplier, site);
      site.listing(path(), ["2384"]);
      await crawl(supplier, site);
      const fetchText = during(site, site.pageUrl(path(), 1), () => setItem(supplier, "2383", { state: "ignored", ignoredBy: "person" }));
      await crawl(supplier, site, { fetchText });
      assert.deepEqual(await stateOf(supplier, "2383"), ["gone", null, "ignored"]);
      site.listing(path(), ["2383", "2384"]);
      await crawl(supplier, site);
      assert.deepEqual(await stateOf(supplier, "2383"), ["ignored", "person", null]);
    });

    test("an ignore of a new item that a rule would ignore stays a person's", async () => {
      const { supplier, watches, path } = await setup();
      const site = createSite();
      const url = site.product("2385", { name: "Чаша Tiaga 2385", brand: "Tiaga" });
      site.listing(path(), ["2385"]);
      await crawl(supplier, site);
      await strapi.documents(SUPPLIER_WATCH_UID).update({ documentId: watches[0].documentId, data: { excludeBrands: ["Tiaga"] } });
      site.product("2385", { price: 1300 });
      const fetchText = during(site, url, () => setItem(supplier, "2385", { state: "ignored", ignoredBy: "person" }));
      await crawl(supplier, site, { fetchText });
      assert.deepEqual(await stateOf(supplier, "2385"), ["ignored", "person", null]);
    });
  });

  test("the run lock records the task's own status and only while this run still holds it", async () => {
    const { supplier } = await setup();
    const row = () => strapi.db.query(SUPPLIER_UID).findOne({ where: { documentId: supplier.documentId } });
    const startedAt = () => new Date(clock);
    const stored = await row();

    nextDay();
    let outcome = await withSupplierLock({ strapi, supplier: stored, startedAt: startedAt() }, async () => ({ status: "blocked" }));
    assert.equal(outcome.locked, true);
    assert.equal((await row()).lastRunStatus, "blocked");

    nextDay();
    outcome = await withSupplierLock({ strapi, supplier: stored, startedAt: startedAt() }, async () => ({ status: "something-else" }));
    assert.equal((await row()).lastRunStatus, null, "an unknown status is not reported as a failure");

    nextDay();
    await assert.rejects(withSupplierLock({ strapi, supplier: stored, startedAt: startedAt() }, async () => {
      throw new Error("task broke");
    }), /task broke/);
    assert.equal((await row()).lastRunStatus, "failed");

    nextDay();
    const takenOverAt = new Date(clock + STALE_RUN_MS);
    await withSupplierLock({ strapi, supplier: stored, startedAt: startedAt() }, async () => {
      await strapi.db.query(SUPPLIER_UID).update({ where: { id: stored.id }, data: { lastRunStatus: "running", lastRunAt: takenOverAt, runOwner: "another run" } });
      return { status: "ok" };
    });
    const after = await row();
    assert.equal(after.lastRunStatus, "running", "the run that took the lock over keeps it");
    assert.equal(new Date(after.lastRunAt).getTime(), takenOverAt.getTime());

    clock = takenOverAt.getTime();
  });

  describe("a run and other processes", () => {
    const rowOf = (supplier) => strapi.db.query(SUPPLIER_UID).findOne({ where: { documentId: supplier.documentId } });
    const setRun = (supplier, data) => strapi.db.query(SUPPLIER_UID).update({ where: { documentId: supplier.documentId }, data });
    const fromNow = (ms) => new Date(Date.now() + ms);
    const ok = async () => ({ status: "ok" });

    test("a run that goes on is neither reset nor started again by another process", async () => {
      const stored = await rowOf((await setup()).supplier);
      const other = otherProcess();
      const startedAt = fromNow(-60 * 60 * 1000);
      await withSupplierLock({ strapi, supplier: stored, startedAt }, async () => {
        await other.resetInterruptedRuns(strapi);
        assert.equal((await rowOf(stored)).lastRunStatus, "running");
        assert.equal((await other.withSupplierLock({ strapi, supplier: stored }, ok)).locked, false);
        return { status: "ok" };
      });
      const after = await rowOf(stored);
      assert.deepEqual([after.lastRunStatus, after.runLeaseUntil], ["ok", null]);
      assert.equal(new Date(after.lastRunAt).getTime(), startedAt.getTime());
    });

    test("the lock of a run that died is free when its lease ends", async () => {
      const stored = await rowOf((await setup()).supplier);
      await setRun(stored, { lastRunStatus: "running", lastRunAt: fromNow(-10 * 60 * 1000), runLeaseUntil: fromNow(60 * 1000) });
      assert.equal((await withSupplierLock({ strapi, supplier: stored }, ok)).locked, false);
      assert.equal(acquireDealerSampleLock(await rowOf(stored)), null);

      await setRun(stored, { runLeaseUntil: fromNow(-1000) });
      const finishSample = acquireDealerSampleLock(await rowOf(stored));
      assert.equal(typeof finishSample, "function");
      finishSample();
      assert.equal((await withSupplierLock({ strapi, supplier: stored }, ok)).locked, true);
      assert.equal((await rowOf(stored)).lastRunStatus, "ok");
    });

    test("a run older than six hours keeps its lock while its lease is renewed, and only without a lease its age decides", async () => {
      const stored = await rowOf((await setup()).supplier);
      await setRun(stored, { lastRunStatus: "running", lastRunAt: fromNow(-STALE_RUN_MS - 60 * 60 * 1000), runLeaseUntil: fromNow(60 * 1000) });
      assert.equal((await withSupplierLock({ strapi, supplier: stored }, ok)).locked, false);
      assert.equal(acquireDealerSampleLock(await rowOf(stored)), null);
      await resetInterruptedRuns(strapi);
      assert.equal((await rowOf(stored)).lastRunStatus, "running");

      await setRun(stored, { runLeaseUntil: null });
      assert.equal((await withSupplierLock({ strapi, supplier: stored }, ok)).locked, true);
    });

    test("a lease decides whatever status the row carries", async () => {
      const stored = await rowOf((await setup()).supplier);
      const finished = { lastRunStatus: "ok", lastRunAt: fromNow(-24 * 60 * 60 * 1000) };
      for (const status of ["ok", null]) {
        await setRun(stored, { ...finished, lastRunStatus: status, runLeaseUntil: fromNow(60 * 1000), runOwner: "another run" });
        const contender = await otherProcess().withSupplierLock({ strapi, supplier: stored }, ok);
        assert.deepEqual([contender.locked, contender.refusal], [false, "already-running"]);
        assert.equal(acquireDealerSampleLock(await rowOf(stored)), null);
        await otherProcess().resetInterruptedRuns(strapi);
        assert.equal((await rowOf(stored)).runOwner, "another run");
      }
      await setRun(stored, { runLeaseUntil: fromNow(-1000) });
      assert.equal((await otherProcess().withSupplierLock({ strapi, supplier: stored }, ok)).locked, true);

      await setRun(stored, { lastRunStatus: "running", lastRunAt: fromNow(-60 * 1000), runLeaseUntil: null, runOwner: null });
      assert.equal((await otherProcess().withSupplierLock({ strapi, supplier: stored }, ok)).locked, false, "without a lease the status and the age decide");
      await setRun(stored, { lastRunStatus: "ok" });
      assert.equal((await otherProcess().withSupplierLock({ strapi, supplier: stored }, ok)).locked, true);
    });

    /** Everything a crawl of this supplier can change. */
    const stateOf = async (supplier) => ({
      items: await itemRows(supplier),
      watches: await strapi.db.query(SUPPLIER_WATCH_UID).findMany({ where: { supplier: { documentId: supplier.documentId } }, orderBy: { id: "asc" } }),
    });

    /** A supplier with an item to change, one that stays, one that left the listing, a new one and a gone one with an old error. */
    const changedSupplier = async () => {
      const { supplier, path } = await setup();
      const site = createSite();
      const first = ["2501", "2502", "2503", "2505"];
      for (const id of first) site.product(id);
      site.listing(path(), first);
      await crawl(supplier, site);
      const gone = { state: "gone", lastPageError: { url: BASE, status: 500 } };
      await strapi.db.query(SUPPLIER_ITEM_UID).update({ where: { id: (await itemOf(supplier, "2505")).id }, data: gone });
      site.product("2501", { price: 1500 });
      site.product("2504");
      site.listing(path(), ["2501", "2502", "2504"]);
      return { supplier, site, path, stored: await rowOf(supplier) };
    };

    const assertLost = async (result, stored, end) => {
      assert.deepEqual([result.status, result.reason?.code], ["failed", "run-lost"]);
      assert.equal((await rowOf(stored)).lastRunStatus, "running", "the newer run keeps the lock");
      await end();
      assert.equal((await rowOf(stored)).lastRunStatus, "ok");
    };

    test("a run whose lock was taken over while it read the site writes nothing", async () => {
      const { supplier, site, stored } = await changedSupplier();
      const before = await stateOf(supplier);
      let end;
      const fetchText = async (url) => {
        const page = await site.fetchText(url);
        end ??= await takeOver(strapi, stored);
        return page;
      };
      const result = await crawl(supplier, site, { fetchText });
      assert.deepEqual(await stateOf(supplier), before);
      await assertLost(result, stored, end);
    });

    const itemsBy = async (supplier) => new Map((await itemRows(supplier)).map((row) => [row.externalId, row]));
    const POINTS = {
      "a changed item": (items) => Number(items.get("2501").price) === 1500,
      "a new item": (items) => items.has("2504"),
      "the items seen again": (items, start) => new Date(items.get("2502").lastSeenAt) > start,
      "the pages it read": (items, start) => new Date(items.get("2501").lastPageAt) > start,
      "a missing item": (items) => items.get("2503").missedRuns === 1,
      "a cleared page error": (items) => items.get("2505").lastPageError === null,
    };
    for (const [point, reached] of Object.entries(POINTS)) {
      test(`a run whose lock was taken over right after it saved ${point} writes nothing more`, async () => {
        const { supplier, site, stored } = await changedSupplier();
        const start = new Date((await itemOf(supplier, "2502")).lastSeenAt);
        let end;
        let atTakeOver;
        const result = await afterCommit(
          strapi,
          async () => reached(await itemsBy(supplier), start),
          async () => {
            end = await takeOver(strapi, stored);
            atTakeOver = await stateOf(supplier);
          },
          () => crawl(supplier, site)
        );
        assert.ok(end, "the point was reached");
        assert.deepEqual(await stateOf(supplier), atTakeOver);
        await assertLost(result, stored, end);
      });
    }

    test("the lock cannot be taken over in the middle of a write", async () => {
      const { supplier, site, stored } = await changedSupplier();
      const order = [];
      let taking;
      const stop = strapi.db.lifecycles.subscribe({
        models: [SUPPLIER_ITEM_UID],
        async beforeUpdate() {
          if (taking) return;
          taking = strapi.db.connection("suppliers").where({ id: stored.id }).update({ run_lease_until: fromNow(RUN_LEASE_MS) })
            .then(() => order.push("lock changed"));
          await new Promise((resolve) => setTimeout(resolve, 200));
          order.push("item written");
        },
      });
      try {
        assert.equal((await crawl(supplier, site)).status, "ok");
      } finally {
        stop();
      }
      await taking;
      assert.deepEqual(order, ["item written", "lock changed"]);
    });

    for (const [part, taking] of [["the listing", 1], ["the product pages", 3]]) {
      test(`a run that finds at a renewal, while it reads ${part}, that its lock was taken over asks the site for nothing more`, async () => {
        const { supplier, site, stored, path } = await changedSupplier();
        site.product("2506");
        site.listing(path(), ["2501", "2502", "2504", "2506"]);
        const setTimer = globalThis.setInterval;
        const renewals = [];
        globalThis.setInterval = (run, delay, ...rest) => {
          if (delay === 60_000) renewals.push(run);
          return setTimer(run, delay, ...rest);
        };
        let end;
        site.clearRequests();
        const fetchText = async (url) => {
          const page = await site.fetchText(url);
          if (site.requests.length === taking) {
            end = await takeOver(strapi, stored);
            renewals[0]();
            await new Promise((resolve) => setTimeout(resolve, 200));
          }
          return page;
        };
        let result;
        try {
          result = await crawl(supplier, site, { fetchText });
        } finally {
          globalThis.setInterval = setTimer;
        }
        assert.equal(site.requests.length, taking);
        assert.deepEqual(result.watches[0].errors, []);
        await assertLost(result, stored, end);
      });
    }

    test("saving the supplier in the admin panel during a run leaves the run its lock", async () => {
      const { supplier, site, stored } = await changedSupplier();
      const form = { lastRunStatus: "failed", lastRunAt: stored.lastRunAt, runLeaseUntil: null, runOwner: null, name: "Renamed" };
      let saved = null;
      const fetchText = async (url) => {
        if (!saved) {
          const lock = async () => Object.fromEntries(Object.entries(await rowOf(supplier)).filter(([field]) => ["runLeaseUntil", "runOwner"].includes(field)));
          const before = await lock();
          await strapi.documents(SUPPLIER_UID).update({ documentId: supplier.documentId, data: form });
          saved = { before, after: await lock() };
        }
        return site.fetchText(url);
      };
      const result = await crawl(supplier, site, { fetchText });
      assert.equal(result.status, "ok");
      assert.ok(saved.before.runOwner && saved.before.runLeaseUntil);
      assert.deepEqual(saved.after, saved.before);
      assert.equal(Number((await itemOf(supplier, "2501")).price), 1500);
      const after = await rowOf(supplier);
      assert.deepEqual([after.name, after.lastRunStatus, after.runLeaseUntil, after.runOwner], ["Renamed", "ok", null, null]);
    });

    test("only runs whose process is gone are marked failed", async () => {
      const cases = [
        ["running", { lastRunAt: fromNow(-1000), runLeaseUntil: fromNow(RUN_LEASE_MS) }],
        ["failed", { lastRunAt: fromNow(-1000), runLeaseUntil: fromNow(-1000) }],
        ["running", { lastRunAt: fromNow(60_000 - STALE_RUN_MS), runLeaseUntil: null }],
        ["failed", { lastRunAt: fromNow(-60_000 - STALE_RUN_MS), runLeaseUntil: null }],
        ["failed", { lastRunAt: null, runLeaseUntil: null }],
        ["ok", { lastRunStatus: "ok", lastRunAt: fromNow(-60_000 - STALE_RUN_MS), runLeaseUntil: null }],
      ];
      const suppliers = [];
      for (const [, data] of cases) {
        const { supplier } = await setup();
        await setRun(supplier, { lastRunStatus: "running", ...data });
        suppliers.push(supplier);
      }
      await resetInterruptedRuns(strapi);
      const statuses = [];
      for (const supplier of suppliers) statuses.push((await rowOf(supplier)).lastRunStatus);
      assert.deepEqual(statuses, cases.map(([expected]) => expected));
    });

    test("a run renews its lease while it goes on, and not after its lock was taken over", async () => {
      const stored = await rowOf((await setup()).supplier);
      const setTimer = globalThis.setInterval;
      const renewals = [];
      globalThis.setInterval = (run, delay, ...rest) => {
        if (delay === 60_000) renewals.push(run);
        return setTimer(run, delay, ...rest);
      };
      const leaseAfterRenewal = async () => {
        renewals[0]();
        await new Promise((resolve) => setTimeout(resolve, 200));
        return new Date((await rowOf(stored)).runLeaseUntil).getTime();
      };
      try {
        await withSupplierLock({ strapi, supplier: stored }, async () => {
          assert.equal(renewals.length, 1);
          await setRun(stored, { runLeaseUntil: fromNow(1000) });
          assert.ok((await leaseAfterRenewal()) > Date.now() + RUN_LEASE_MS - 60_000);

          const taken = { lastRunAt: fromNow(5000), runLeaseUntil: fromNow(1000), runOwner: "another run" };
          await setRun(stored, taken);
          assert.equal(await leaseAfterRenewal(), taken.runLeaseUntil.getTime());
          return { status: "ok" };
        });
      } finally {
        globalThis.setInterval = setTimer;
      }
      assert.equal((await rowOf(stored)).lastRunStatus, "running", "the run that has the lock keeps it");
    });
  });
});
