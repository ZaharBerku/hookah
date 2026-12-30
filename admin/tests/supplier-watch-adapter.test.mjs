import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { ADAPTER_NAMES, getAdapter } = require("../src/supplier-watch/adapters/index.js");
const adapter = require("../src/supplier-watch/adapters/kalyanchik-opt.js");
const { readVariantTable, resolveVariants } = require("../src/supplier-watch/adapters/kalyanchik-variants.js");
const { createHttpClient } = require("../src/supplier-watch/http.js");
const { collectRetail, groupDealerCards, verifyCosts } = require("../src/supplier-watch/kalyanchik-costs.js");
const { parseDOM } = require("htmlparser2");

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

    test(`dealer variants stay on their own card in ${name}`, () => {
      const { costs } = adapter.readDealerListing(fixture(name), liveListingUrl, liveListingUrl);

      assert.deepEqual(costs.map(({ price, rrp }) => [price, rrp]), [[15, 39], [130, 199], [171, 299]]);
      assert.equal(String(costs[1].externalId), "10253");
      assert.deepEqual(costs.map((c) => c.variants.rows.map((r) => r.colorSku)), [[], ["817"], []]);
      assert.deepEqual(costs[1].variants, {
        status: "read",
        rows: [{ optionId: null, name: "Синий", colorSku: "817" }],
        pricing: "card",
        choice: true,
      });
      for (const index of [0, 2]) {
        assert.deepEqual(costs[index].variants, { status: "absent", rows: [], pricing: "card", choice: false });
      }
    });
  }

  for (const name of ["kalyanchik-dealer-listing-live.html", "kalyanchik-dealer-listing-live-raw.html"]) {
    test(`dealer variants mark a card whose own closing tag was not read in ${name}`, () => {
      const lines = fixture(name).split("\n");
      const read = (html) => adapter.readDealerListing(html, liveListingUrl, liveListingUrl);
      const marks = ({ costs }) => costs.map((cost) => [cost.externalId, cost.truncated ?? null]);

      const whole = read(lines.join("\n"));
      assert.deepEqual(marks(whole), [["10252", null], ["10253", null], ["10254", null]]);
      assert.equal(whole.costs.some((cost) => "truncated" in cost), false, "a whole card carries no mark at all");

      const afterName = read(lines.slice(0, 24).join("\n"));
      assert.match(lines[23], /prod-name--wrap.*<\/div>$/, "the page ends with the closed name block of the second card");
      assert.deepEqual(marks(afterName), [["10252", null], ["10253", true]], "a closed block inside the card does not close the card");
      assert.deepEqual([afterName.costs[1].price, afterName.incomplete], [null, true]);

      // Lines 25 to 37 are the price block of the second card; line 38 is the closing tag of the card itself.
      for (let end = 25; end < 38; end += 1) {
        const cut = read(lines.slice(0, end).join("\n"));
        assert.deepEqual(marks(cut), [["10252", null], ["10253", true]], `cut after line ${end}`);
      }
      const afterPrice = read(lines.slice(0, 27).join("\n"));
      assert.deepEqual(
        [afterPrice.costs[1].price, afterPrice.costs[1].rrp, afterPrice.incomplete],
        [130, 199, false],
        "the price of a cut card is still read as before and the listing is not called incomplete for it"
      );
      assert.deepEqual(marks(read(lines.slice(0, 38).join("\n"))), [["10252", null], ["10253", null]], "the card is whole once its own closing tag is read");
      assert.deepEqual(marks(read(`${lines.slice(0, 37).join("\n")}\n      </div`)), [["10252", null], ["10253", true]], "a closing tag cut in the middle closes nothing");

      const unclosedBeforeNext = read([...lines.slice(0, 37), ...lines.slice(38)].join("\n"));
      assert.deepEqual(marks(unclosedBeforeNext), [["10252", null], ["10253", true], ["10254", null]], "a card left open before the next one marks itself only");
      const withoutPrice = read(lines.join("\n").replace('<span class="opt-price--close">Ваша цена: 171 грн</span>', ""));
      assert.deepEqual(marks(withoutPrice), [["10252", null], ["10253", null], ["10254", null]], "a whole card without a dealer price is whole");
      assert.deepEqual([withoutPrice.costs[2].price, withoutPrice.costs[2].variants.choice], [null, false]);
    });
  }

  test("dealer variants take a card for whole only when its own closing tag was read up to its bracket", () => {
    const lines = liveDealer.split("\n");
    const read = (html) => adapter.readDealerListing(html, liveListingUrl, liveListingUrl);
    const marks = ({ costs }) => costs.map((cost) => [cost.externalId, cost.truncated ?? null]);
    const cut = [["10252", null], ["10253", null], ["10254", true]];
    const whole = [["10252", null], ["10253", null], ["10254", null]];
    // Line 51 is the closing tag of the third card; the page below ends inside it.
    const before = `${lines.slice(0, 50).join("\n")}\n      `;
    assert.match(lines[50], /^\s*<\/div>$/);
    assert.deepEqual(marks(read(lines.slice(0, 50).join("\n"))), cut);

    for (const ending of ["</div", "</div ", "</div\n", "</div\t", "</div\f", "</div\r\n", "</div \n\t "]) {
      const listing = read(before + ending);
      assert.deepEqual(marks(listing), cut, `no bracket after ${JSON.stringify(ending)}`);
      assert.deepEqual([listing.costs[2].price, listing.costs[2].rrp, listing.incomplete], [171, 299, false], "the price of the cut card is read as before");
      assert.deepEqual(listing.costs.slice(0, 2), read(liveDealer).costs.slice(0, 2), "the cards before it are untouched");
    }
    for (const ending of ["</div>", "</div >", "</div\n>", "</div\t>", "</div\f>", "</div \r\n\t>", "</DIV >"]) {
      assert.deepEqual(marks(read(before + ending)), whole, `closed by ${JSON.stringify(ending)}`);
      assert.deepEqual(read(before + ending).costs, read(liveDealer).costs, JSON.stringify(ending));
    }
    const strangers = [
      '</div <a href="/next/">next</a>',
      "</div\n<span>next</span>",
      '</div\n<a title=">" href="/next/">next</a>',
      '</div title=">">',
      "</div/>",
      "</div x>",
      "</div x><i>next</i>",
    ];
    for (const ending of strangers) {
      assert.deepEqual(marks(read(before + ending)), cut, `the bracket of another tag or of a quoted value closes nothing: ${ending}`);
    }
    const quoted = `${lines.slice(0, 49).join("\n")}\n<a title="</div></div></div>" href="/next/">next</a>`;
    assert.deepEqual(marks(read(quoted)), cut, "a closing tag written inside a quoted value closes nothing");

    const spaced = liveDealer.replaceAll("</div>", "</div\n >").replaceAll("</span>", "</span >");
    assert.deepEqual(read(spaced).costs, read(liveDealer).costs, "closing tags with space before the bracket read as before, nested ones too");
    const openInside = read([...lines.slice(0, 37), "      </div ", ...lines.slice(38)].join("\n"));
    assert.deepEqual(marks(openInside), [["10252", null], ["10253", true], ["10254", null]], "a card whose closing tag has no bracket marks itself only");
    assert.deepEqual(openInside.costs[2], read(liveDealer).costs[2], "and the whole card after it is read as before");
  });

  test("dealer variants read a table row of a card cut short once a cell of each column was closed", () => {
    const lines = liveDealer.split("\n");
    const read = (html) => adapter.readDealerListing(html, liveListingUrl, liveListingUrl).costs[1];
    const head = `${lines.slice(0, 30).join("\n")}\n`;
    const row = lines[30];
    assert.match(lines[29], /<tr><th>Цвет<\/th><th>Артикул<\/th><\/tr>$/);
    assert.match(row, /^\s*<tr><td>Синий<\/td><td>817<\/td><\/tr>$/);
    const blue = { optionId: null, name: "Синий", colorSku: "817" };
    const red = { optionId: null, name: "Красный", colorSku: "900" };
    const turned = head.replace("<th>Цвет</th><th>Артикул</th>", "<th>Артикул</th><th>Цвет</th>");
    assert.notEqual(turned, head);

    // The row counts from the bracket that closes its last cell, whether the end of the row arrived or not.
    for (const [start, cut] of [[head, row], [turned, row.replace("<td>Синий</td><td>817</td>", "<td>817</td><td>Синий</td>")]]) {
      const closed = cut.indexOf("</tr>");
      assert.ok(closed > 0);
      for (let length = 0; length <= cut.length; length += 1) {
        const card = read(start + cut.slice(0, length));
        const rows = length >= closed ? [blue] : [];
        assert.deepEqual([card.truncated, card.price, card.rrp], [true, 130, 199]);
        assert.deepEqual(card.variants, { status: "read", rows, pricing: "card", choice: true }, `cut after ${JSON.stringify(cut.slice(0, length))}`);
      }
    }

    const rest = (cells) => read(`${head}<tr><td>Синий</td><td>817</td></tr>${cells}`).variants;
    assert.deepEqual(rest("<tr><td>Красный</td><td>90<b>").rows, [blue], "the rows that ended before the cut are read");
    assert.deepEqual(rest("<tr><td>Красный</td><td>90<b>0</b></td></tr>").rows, [blue, red]);
    for (const end of ["</td>", "</td >", "</td\n>", "</TD>", "</td> \n\t ", "</td></t", "</td></tr", "</td><td", "</td><!-- x", "</td>x"]) {
      assert.deepEqual(rest(`<tr><td>Красный</td><td>90<b>0</b>${end}`).rows, [blue, red], `both cells were closed: ${JSON.stringify(end)}`);
    }
    for (const end of ["", "</b>", "</td", "</td ", "</td\n", "</td x>", '</td title=">">', "</td <td>x</td>"]) {
      assert.deepEqual(rest(`<tr><td>Красный</td><td>90<b>0${end}`).rows, [blue], `the SKU cell was not closed by its own tag: ${JSON.stringify(end)}`);
    }
    const open = [
      "<tr><td>Красный</td>",
      '<tr><td>Красный</td><td title="900</td>',
      '<tr><td>Красный</td><td title="</td>">900',
      "<tr><td>Красный</td><td><table><tr><td>900</td></tr></table>",
      "<tr><td>Красный</td><td><table><tr><td>900</td></tr></table></td",
      "<tr><td>Красный<td>900</td>",
      "<tr><td>Красный</td ><td>900</td x>",
      "<tr><td><span>Красный</td><td>900",
      "<tr><td>Красный</td><td><span><tr><td>Белый</td><td>5</td></tr>",
      "<tr><td>Красный</td><td><table><tr><td>900</td><td>x</td>",
    ];
    for (const cells of open) assert.deepEqual([rest(cells).status, rest(cells).rows], ["read", [blue]], `no cell for each column yet: ${cells}`);
    assert.deepEqual(rest("<tr><td>Красный</td><td><table><tr><td>900</td></tr></table></td>").rows, [blue, red], "a cell is closed by its own tag, not by one inside it");
    assert.deepEqual(read(`${turned}<tr><td>817</td><td>Синий</td></tr><tr><td>900</td><td>Красный</td>`).variants.rows, [blue, red], "in either column order");
    assert.deepEqual(read(`${turned}<tr><td>817</td><td>Синий</td></tr><tr><td>900</td>`).variants.rows, [blue], "a SKU without its colour is no row");

    // Once a cell of each column was closed the row is a row of the table, with the rules of any other row.
    const further = rest("<tr><td>Красный</td><td>900</td><td>x");
    assert.deepEqual([further.status, further.rows], ["unreadable", []], "a cell beyond the columns leaves the table unreadable, as in a whole card");
    assert.deepEqual(rest('<tr><td>Красный</td><td colspan="2">900</td>').status, "unreadable");
    assert.deepEqual(rest("<tr><td></td><td>900</td>").status, "unreadable", "a SKU without a colour");
    assert.deepEqual(rest("<tr><td></td><td></td>").rows, [blue], "an empty row is skipped");
    assert.deepEqual(rest("<tr><td>Синий</td><td>818</td>").rows, [blue, { ...blue, colorSku: "818" }], "another SKU of a colour is read for the resolver to dispute");

    const charged = rest("<tr><td>Красный (+50 грн)</td><td>9");
    assert.deepEqual([charged.rows, charged.pricing, charged.choice], [[blue], "variant", true], "a price sign and a choice count as far as they arrived");
    const nested = read(`${head}<tr><td>Синий</td><td><table><tr><td>817</td></tr></table>`).variants;
    assert.deepEqual([nested.rows, nested.choice], [[], true], "a row is cut with everything inside it");
    assert.deepEqual(read(`${head}<tr><td>Синий</td><td><table><tr><td>8`).variants.rows, [], "from where the outer row began");
    const inner = '<table><tr><th>Цвет</th><th>Артикул</th></tr><tr><td>Белый</td><td>5</td></tr></table>';
    assert.deepEqual([rest(`<tr><td>Красный</td><td>${inner}`).status, rest(`<tr><td>Красный</td><td>${inner}`).rows], ["read", [blue]], "a table inside the open row is not read");
    const ended = `${head}<tr><td>Синий</td><td>817</td></tr></table></div></span></div></div></div <i>`;
    assert.deepEqual([read(ended).truncated, read(`${ended}<table><tr><td>818`).variants], [true, read(ended).variants], "a row left open behind the card is no row of the card");
    assert.deepEqual(read(ended).variants.rows, [blue]);
    const headCut = read(`${lines.slice(0, 29).join("\n")}\n<tr><th>Цвет</th><th>Артикул</th>`).variants;
    assert.deepEqual(headCut, { status: "absent", rows: [], pricing: "card", choice: true }, "a head row left open names no columns yet");
  });

  test("dealer variants take a number in a row left open for a SKU when it stands under the SKU column", () => {
    const lines = liveDealer.split("\n");
    const before = lines.slice(0, 29).join("\n");
    assert.match(lines[29], /<tr><th>Цвет<\/th><th>Артикул<\/th><\/tr>$/);
    const variants = (headers, cells) =>
      adapter.readDealerListing(`${before}\n<tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr>${cells}`, liveListingUrl, liveListingUrl).costs[1].variants;
    const pricing = (headers, cells) => variants(headers, cells).pricing;
    const skuFirst = ["Артикул", "Цвет"];

    for (const cells of ["<tr><td>817</td>", "<tr><td>81", "<tr><td>818</td>", "<tr><td>818</td><td>Син", "<tr><td>818</td><td>Синий</td>", "<tr><td>817</td> \n", "<tr><td>817</td><td"]) {
      assert.deepEqual([pricing(skuFirst, cells), variants(skuFirst, cells).rows.length], ["card", cells.includes("Синий</td>") ? 1 : 0], cells);
    }
    assert.equal(pricing(["Цвет", "Артикул", "Материал"], "<tr><td>Синий</td><td>817</td>"), "card", "a row short of a column that names no amount");
    assert.equal(pricing(["Цвет", "Артикул", "Материал"], "<tr><td>Синий</td><td>81"), "card");
    assert.equal(pricing(skuFirst, "<tr><td>817</td><td>Синий</td></tr><tr><td>900</td>"), "card", "after rows that ended");

    assert.equal(pricing(skuFirst, "<tr><td>817</td><td>Синий +20 грн"), "variant", "an amount that arrived is read as before");
    assert.equal(pricing(skuFirst, "<tr><td>817</td><td>Синий 150 грн"), "ambiguous");
    assert.equal(pricing(["Артикул", "Доплата", "Цвет"], "<tr><td>817</td><td>+20"), "variant");
    assert.equal(pricing(["", "Артикул", "Цвет"], "<tr><td>150</td>"), "ambiguous", "a number under a column without a name may be an amount");
    assert.equal(pricing(["Цвет", "", "Артикул"], "<tr><td>Синий</td><td>150</td>"), "ambiguous");
    assert.equal(pricing(skuFirst, '<tr><td colspan="2">817</td>'), "ambiguous", "a spanning cell stands under no one column");
    assert.equal(pricing(skuFirst, '<tr><td rowspan="2">817'), "ambiguous");
    assert.equal(pricing(['Артикул</th><th rowspan="2">Материал', "Цвет"], "<tr><td>817</td>"), "ambiguous", "nor does a cell of a table with a span elsewhere");
    assert.equal(pricing(skuFirst, '<tr><td rowspan="2">816</td><td>Красный</td></tr><tr><td>817</td>'), "ambiguous");
    assert.equal(pricing(skuFirst, "<tr><td>817</td><td>Синий</td><td>818"), "ambiguous", "a cell beyond the columns");
    assert.equal(pricing(skuFirst, "<tr><td>817</td></tr><tr><td>818</td>"), "ambiguous", "a row that ended short of a column is read as before");
    assert.equal(pricing(skuFirst, "<tr><td>817</td></tr>"), "ambiguous");
    assert.equal(skuTable(skuFirst, [["817"]]).pricing, "ambiguous", "and so is a short row of a whole card");
  });

  const variantTable = (headers, rows) => {
    const cells = (tag, values) => `<tr>${values.map((value) => `<${tag}>${value}</${tag}>`).join("")}</tr>`;
    return `<table>${cells("th", headers)}${rows.map((row) => cells("td", row)).join("")}</table>`;
  };
  const optionRadio = (group, id, name, checked = "") => `
    <div class="radio-inline"><label>
      <input onchange="updatePrice('category', '4966');" type="radio" name="option[${group}]" value="${id}" ${checked}/>
      <span title="${name}"><img src="/image/${id}.webp" width="27" height="27" alt="${name}" class="img-thumbnail" /></span>
    </label></div>`;
  const optionsBlock = (markup) => `
    <div class="options-category" id="product4966"><div class="form-group required"><div id="input-option2300" class="opt-row">
      ${markup}
    </div></div><input type="hidden" name="quantity" value="1" /><input type="hidden" name="product_id" value="4966" /></div>`;
  const sliderTable = (radios) => `
    <div class="slider_box_table"><table border="0" cellspacing="0" cellpadding="0" style="width: 100%;"><tr>
      <td style="width: 20px;"><a href="javascript:;"><img src="/image/l12_2.webp" alt="LEFT"/></a></td>
      <td style="width: auto;"><div class="slider_box_color"><div class="slider_box_width"><div class="slider_sizes">${radios}</div></div></div></td>
      <td style="width: 20px;"><a href="javascript:;"><img src="/image/r12_2.webp" alt="RIGHT"/></a></td>
    </tr></table></div>`;
  const dealerCard = (options, { path = "/10253_shlang_hornet_silikon/", marker = "opt-cat", buy = "btn-opt" } = {}) => `
    <div class="productions-slider__card">
      <div class="prod-opt--padding">
        <a href="${path}"><img alt="Hose"></a>
        <div class="prod-name--wrap"><span class="prod-name">Hose</span></div>
        <div class="prod-price--margin ${marker}">
          <span class="prod-price__opt">РРЦ: 199 грн <p></p>
            <span class="opt-price--close">ВАША ЦІНА: 130 грн</span>
            ${options}
            <a class="btn--wrap btn btn-buy ${buy}">Купить</a>
          </span>
        </div>
      </div>
    </div>`;
  const readTable = (options, card = {}) => readVariantTable(parseDOM(dealerCard(options, card).trim())[0]);
  const skuTable = (headers, rows, card) => readTable(`<div class="options-category">${variantTable(headers, rows)}</div>`, card);
  const dealerPage = (cards) => `
    <a href="/index.php?route=account/logout">Logout</a>
    <main class="catalog-block__right"><div id="catalog-list">${cards.join("")}</div></main>`;
  const blue = { name: "Синий", id: "8081" };
  const red = { name: "Красный", id: "8082" };
  const statuses = ({ colors }) => colors.map((color) => [color.colorSku, color.skuStatus]);
  const liveTable = liveDealer.slice(liveDealer.indexOf("<table>"), liveDealer.indexOf("</table>") + "</table>".length);
  const hoseCard = (markup) => {
    const { costs } = adapter.readDealerListing(liveDealer.replace(liveTable, markup), liveListingUrl, liveListingUrl);
    assert.deepEqual(costs.map(({ price, rrp }) => [price, rrp]), [[15, 39], [130, 199], [171, 299]], markup);
    assert.equal(String(costs[1].externalId), "10253");
    return costs[1].variants;
  };

  test("dealer variants resolve conflicts", () => {
    const options = [blue, red];
    const russian = skuTable(["Цвет", "Артикул"], [["Синий", "00817-B"], ["Красный", ""]]);
    const ukrainian = skuTable([" Артикул: ", "КОЛІР"], [["&nbsp;", " красный "], ["\n &#8203;00817-B&nbsp;&#8203; ", "СИНИЙ"]]);
    assert.deepEqual(russian.rows, [
      { optionId: null, name: "Синий", colorSku: "00817-B" },
      { optionId: null, name: "Красный", colorSku: null },
    ]);
    assert.deepEqual(ukrainian.rows.map(({ name, colorSku }) => [name, colorSku]), [["красный", null], ["СИНИЙ", "00817-B"]]);
    assert.deepEqual([russian.status, ukrainian.status], ["read", "read"]);

    const { colors, pricing, choice } = resolveVariants([russian, ukrainian, russian], options);
    assert.deepEqual(colors.map(c => [c.colorSku, c.skuStatus]), [["00817-B", "verified"], [null, "missing"]]);
    assert.deepEqual(colors.map(({ optionId, name }) => [optionId, name]), [["8081", "Синий"], ["8082", "Красный"]]);
    assert.deepEqual([pricing, choice], ["card", true]);
    assert.deepEqual(options, [{ name: "Синий", id: "8081" }, { name: "Красный", id: "8082" }]);

    const filled = skuTable(["Цвет", "Артикул"], [["Красный", "900"]]);
    assert.deepEqual(statuses(resolveVariants([russian, filled], options)), [["00817-B", "verified"], ["900", "verified"]]);
    assert.deepEqual(statuses(resolveVariants([russian], ["Синий", "Красный", "Зелёный"])), [
      ["00817-B", "verified"], [null, "missing"], [null, "missing"],
    ]);
    const extra = resolveVariants([skuTable(["Цвет", "Артикул"], [["Белый", "0A-1 b"]])], [blue]);
    assert.deepEqual(extra.colors, [
      { optionId: "8081", name: "Синий", colorSku: null, skuStatus: "missing" },
      { optionId: null, name: "Белый", colorSku: "0A-1 b", skuStatus: "verified" },
    ]);

    for (const second of ["817", "00817-b", "00817- B"]) {
      const twoSkus = skuTable(["Цвет", "Артикул"], [["Синий", "00817-B"], ["Красный", "900"], ["синий", second]]);
      const [conflict, other] = resolveVariants([twoSkus], options).colors;
      assert.deepEqual([conflict.colorSku, conflict.skuStatus], [null, "review"], second);
      assert.deepEqual([other.colorSku, other.skuStatus], ["900", "verified"], second);
    }
    const acrossCards = resolveVariants([russian, skuTable(["Цвет", "Артикул"], [["Синий", "817"]])], options);
    assert.deepEqual(statuses(acrossCards), [[null, "review"], [null, "missing"]]);
    const splitCell = skuTable(["Цвет", "Артикул"], [["Синий", "817<br>818"], ["Красный", "900"]]);
    assert.deepEqual(statuses(resolveVariants([splitCell], options)), [[null, "review"], ["900", "verified"]]);

    const radio = (id) => `<input type="radio" name="option[2300]" value="${id}">`;
    const byId = skuTable(["Вид", "Артикул"], [[`${radio("8082")} Красный`, "900"], [`${radio("8081")} Синий`, "00817-B"]]);
    assert.deepEqual(byId.rows[0], { optionId: "8082", name: "Красный", colorSku: "900" });
    assert.deepEqual(statuses(resolveVariants([byId], options)), [["00817-B", "verified"], ["900", "verified"]]);
    assert.deepEqual(statuses(resolveVariants([byId], [{ name: "Синий", id: null }, red])), [["00817-B", "verified"], ["900", "verified"]]);

    const swapped = skuTable(["Цвет", "Артикул"], [[`${radio("8082")} Синий`, "999"]]);
    assert.deepEqual(statuses(resolveVariants([swapped], options)), [[null, "review"], [null, "review"]]);
    const foreignId = skuTable(["Цвет", "Артикул"], [[`${radio("7000")} Синий`, "999"], ["Красный", "900"]]);
    assert.deepEqual(statuses(resolveVariants([foreignId], options)), [[null, "review"], ["900", "verified"]]);
    const sameName = [blue, { name: "синий ", id: "8090" }];
    assert.deepEqual(statuses(resolveVariants([russian], sameName)), [[null, "review"], [null, "review"], [null, "missing"]]);
    assert.deepEqual(statuses(resolveVariants([byId], sameName)), [["00817-B", "verified"], [null, "missing"], ["900", "verified"]]);

    const listing = adapter.readDealerListing(dealerPage([
      dealerCard(`<div class="options-category">${variantTable(["Цвет", "Артикул"], [["Синий", "817"]])}</div>`),
      dealerCard(`<div class="options-category">${variantTable(["Цвет", "Артикул"], [[`${radio("8082")} Синий`, "999"]])}</div>`, {
        path: "/10254_shlang_hornet_soft_touch/",
      }),
    ]), liveListingUrl, liveListingUrl);
    assert.deepEqual(listing.costs.map(({ price, rrp }) => [price, rrp]), [[130, 199], [130, 199]]);
    const cards = groupDealerCards(collectRetail([], adapter.externalIdFromUrl), listing.costs);
    const [own, contradicted] = ["10253", "10254"].map((id) => resolveVariants(cards.get(id).map((card) => card.variants), options));
    assert.deepEqual(statuses(own), [["817", "verified"], [null, "missing"]]);
    assert.deepEqual(statuses(contradicted), [[null, "review"], [null, "review"]]);

    const plain = resolveVariants([skuTable(["Цвет", "Артикул", "Материал"], [["Синий", "817", "силикон"]])], options);
    const surcharge = resolveVariants([skuTable(["Колір", "Артикул", "Доплата"], [["Синий", "817", "+50 грн"], ["Красный", "900", "0"]])], options);
    const unclear = resolveVariants([skuTable(["Цвет", "Артикул", ""], [["Синий", "817", "150"], ["Красный", "900", ""]])], options);
    assert.deepEqual([plain.pricing, surcharge.pricing, unclear.pricing], ["card", "variant", "ambiguous"]);
    for (const resolved of [plain, surcharge, unclear]) assert.equal(resolved.colors[0].colorSku, "817");

    const pricingOf = (headers, rows) => skuTable(headers, rows).pricing;
    assert.equal(pricingOf(["Цвет", "Цена"], [["Синий", "130 грн"], ["Красный", "150 грн"]]), "variant");
    assert.equal(pricingOf(["Цвет", "Ціна"], [["Синий", "130 грн"], ["Красный", ""]]), "ambiguous");
    assert.equal(pricingOf(["Цвет", "Артикул"], [["Синий (+50 грн)", "817"]]), "variant");
    assert.equal(pricingOf(["Цвет", "Артикул"], [["Синий 150 ₴", "817"]]), "ambiguous");
    assert.equal(pricingOf(["Цвет", "Артикул"], [["RAL 9005", "150"]]), "card");
    assert.equal(resolveVariants([skuTable(["Цвет"], [["Синий"]])], options).pricing, "card");
    assert.equal(resolveVariants([
      skuTable(["Цвет", "Артикул"], [["Синий", "817"]]),
      skuTable(["Цвет", "Доплата"], [["Синий", "+50 грн"]]),
    ], options).pricing, "variant");
    assert.deepEqual(resolveVariants([], options), {
      pricing: "ambiguous",
      colors: [
        { optionId: "8081", name: "Синий", colorSku: null, skuStatus: "review" },
        { optionId: "8082", name: "Красный", colorSku: null, skuStatus: "review" },
      ],
      choice: true,
    });
  });

  test("dealer variants let a card that was not read whole dispute a SKU or a price and add neither", () => {
    const options = [blue, red];
    const table = (rows, headers = ["Цвет", "Артикул"]) => skuTable(headers, rows);
    const radio = (id) => `<input type="radio" name="option[2300]" value="${id}">`;
    const whole = table([["Синий", "817"], ["Красный", ""]]);
    const base = resolveVariants([whole], options);
    const disputed = (parts, tables = [whole], listed = options) => resolveVariants(tables, listed, parts);
    assert.deepEqual([statuses(base), base.pricing, base.choice], [[["817", "verified"], [null, "missing"]], "card", true]);

    for (const parts of [undefined, null, [], [null], [table([["Синий", "817"]])], [whole, whole]]) {
      assert.deepEqual(disputed(parts), base, "a part that shows the same changes nothing");
    }
    assert.deepEqual(statuses(disputed([table([["Синий", "818"]])])), [[null, "review"], [null, "missing"]], "another SKU of a colour disputes that colour only");
    assert.deepEqual(statuses(disputed([table([["Красный", "900"]])])), [["817", "verified"], [null, "missing"]], "a part fills no missing SKU");
    assert.deepEqual(
      statuses(disputed([table([["Красный", "900"]]), table([["Красный", "901"]])])),
      [["817", "verified"], [null, "review"]],
      "two SKUs for a colour without one need a check"
    );
    assert.deepEqual(disputed([table([["Белый", "5"]])]), base, "a colour only a part shows is not added");
    assert.deepEqual(
      statuses(disputed([table([[`${radio("8081")} Красный`, "900"]])])),
      [[null, "review"], [null, "review"]],
      "an option ID a part gives to another colour disputes both"
    );
    assert.deepEqual(statuses(disputed([table([[`${radio("8082")} Красный`, "900"]])])), [["817", "verified"], [null, "missing"]]);
    assert.deepEqual(statuses(disputed([table([["Синий", "817", "x"]])])), [[null, "review"], [null, "review"]], "a part whose table cannot be read disputes them all");

    const charged = disputed([table([["Синий", "817", "+50 грн"]], ["Цвет", "Артикул", "Доплата"])]);
    assert.deepEqual([statuses(charged), charged.pricing], [statuses(base), "variant"], "a surcharge on a part takes the card price, not the SKU");
    const unclear = disputed([table([["Синий", "817", "150"]], ["Цвет", "Артикул", ""])]);
    assert.deepEqual([statuses(unclear), unclear.pricing], [statuses(base), "ambiguous"]);
    const both = disputed([table([["Синий", "818", "+50 грн"]], ["Цвет", "Артикул", "Доплата"])]);
    assert.deepEqual([statuses(both), both.pricing], [[[null, "review"], [null, "missing"]], "variant"]);
    const wholeCharged = table([["Синий", "817", "+50 грн"]], ["Цвет", "Артикул", "Доплата"]);
    assert.equal(disputed([whole], [wholeCharged]).pricing, "variant", "a part without a price sign does not take one off a whole card");

    const plain = readTable("", { marker: "plain" });
    assert.deepEqual(plain, { status: "absent", rows: [], pricing: "card", choice: false });
    assert.deepEqual(resolveVariants([plain], []), { pricing: "card", colors: [], choice: false });
    assert.deepEqual(resolveVariants([plain], [], [whole]), { pricing: "card", colors: [], choice: true }, "a choice on a part is a choice");
    assert.deepEqual(resolveVariants([plain], [], [plain]), { pricing: "card", colors: [], choice: false }, "a part without one shows nothing");

    assert.deepEqual(resolveVariants([], options, [whole]), resolveVariants([], options), "parts alone resolve nothing");
    assert.deepEqual(resolveVariants([], [], [whole]), { pricing: "ambiguous", colors: [], choice: true });

    const unlisted = table([["Белый", "0A"]]);
    const withWhite = resolveVariants([unlisted], [blue]);
    assert.deepEqual(statuses(withWhite), [[null, "missing"], ["0A", "verified"]]);
    assert.deepEqual(resolveVariants([unlisted], [blue], [table([["Белый", "0A"]])]), withWhite);
    assert.deepEqual(statuses(resolveVariants([unlisted], [blue], [table([["Белый", "0B"]])])), [[null, "missing"], [null, "review"]], "a colour of the whole table alone is disputed as well");
    assert.deepEqual(statuses(resolveVariants([unlisted], [blue], [table([["Синий", "817"]])])), statuses(withWhite));
    const unnamed = table([[radio("9000"), "5"]]);
    assert.deepEqual(statuses(resolveVariants([unnamed], [blue])), [[null, "missing"], ["5", "verified"]]);
    assert.deepEqual(
      statuses(resolveVariants([unnamed], [blue], [table([[`${radio("9000")} Белый`, "5"]])])),
      [[null, "missing"], [null, "review"]],
      "a colour that a part tells apart in another way needs a check"
    );
    const three = table([[radio("9000"), "5"], ["Красный", "900"], ["Белый", "0A"]]);
    assert.deepEqual(statuses(resolveVariants([three], [blue])), [[null, "missing"], ["5", "verified"], ["900", "verified"], ["0A", "verified"]]);
    assert.deepEqual(
      statuses(resolveVariants([three], [blue], [table([[`${radio("9000")} Красный`, "5"]])])),
      [[null, "missing"], [null, "review"], [null, "review"], ["0A", "verified"]],
      "and the colours it does not touch keep their SKU"
    );
  });

  test("dealer variants of a copy cut at any point add nothing to the whole card and dispute it only by what they show", () => {
    const lines = liveDealer.split("\n");
    const page = lines.slice(0, 38).join("\n");
    const copy = lines.slice(20, 37).join("\n");
    const options = [{ id: "7", name: "Синий" }];
    const cardsOf = (html) => adapter.readDealerListing(html, liveListingUrl, liveListingUrl).costs.filter((cost) => cost.externalId === "10253");
    // The whole card of `first` resolved with the card that `piece` leaves behind it, if any.
    const resolved = (piece, first = page) => {
      const [whole, ...parts] = cardsOf(`${first}\n${piece}`);
      assert.deepEqual([whole.truncated, parts.every((part) => part.truncated === true)], [undefined, true]);
      return resolveVariants([whole.variants], options, parts.map((part) => part.variants));
    };
    const cuts = (piece) => [...Array(piece.length + 1).keys()].map((length) => piece.slice(0, length));
    const base = resolveVariants([cardsOf(page)[0].variants], options);
    const review = { ...base, colors: [{ optionId: "7", name: "Синий", colorSku: null, skuStatus: "review" }] };
    assert.deepEqual(base, { pricing: "card", colors: [{ optionId: "7", name: "Синий", colorSku: "817", skuStatus: "verified" }], choice: true });

    for (const piece of cuts(copy)) assert.deepEqual(resolved(piece), base, `the same copy cut after ${JSON.stringify(piece.slice(-30))}`);

    // Another SKU of the colour counts from the bracket that closes the last cell of its row, before the row itself ends.
    const renumbered = copy.replace(">817<", ">818<");
    const closedAt = (piece, last) => piece.indexOf("</td>", piece.indexOf(last)) + "</td>".length;
    const pairEnd = closedAt(renumbered, "818");
    assert.equal(renumbered.slice(pairEnd, pairEnd + 5), "</tr>");
    for (const piece of cuts(renumbered)) {
      assert.deepEqual(resolved(piece), piece.length < pairEnd ? base : review, `another SKU counts once both cells were closed: ${JSON.stringify(piece.slice(-30))}`);
    }

    // With the SKU column first a SKU alone names no colour and is no amount: the card price stays at every cut.
    const turn = (html) =>
      html.replace("<th>Цвет</th><th>Артикул</th>", "<th>Артикул</th><th>Цвет</th>").replace(/<td>Синий<\/td><td>(\d*)<\/td>/, "<td>$1</td><td>Синий</td>");
    assert.match(turn(copy), /<th>Артикул<\/th><th>Цвет<\/th><\/tr>\s*<tr><td>817<\/td><td>Синий<\/td><\/tr>/);
    for (const first of [page, turn(page)]) {
      assert.deepEqual(resolveVariants([cardsOf(first)[0].variants], options), base);
      for (const piece of cuts(turn(copy))) assert.deepEqual(resolved(piece, first), base, `the same copy, SKU first, cut after ${JSON.stringify(piece.slice(-30))}`);
      const other = turn(renumbered);
      const end = closedAt(other, "Синий");
      for (const piece of cuts(other)) {
        assert.deepEqual(resolved(piece, first), piece.length < end ? base : review, `another SKU, SKU first, cut after ${JSON.stringify(piece.slice(-30))}`);
      }
    }
    const otherColour = turn(renumbered).replace("Синий", "Красный");
    for (const piece of cuts(otherColour)) assert.deepEqual(resolved(piece), base, "a SKU of another colour disputes nothing");

    const note = "<span>Доплата +20 грн</span>";
    const charged = copy.replace("<table>", `${note}<table>`);
    const noteStart = charged.indexOf(note) + "<span>".length;
    const signs = new Set();
    for (const piece of cuts(charged)) {
      const { pricing, colors, choice } = resolved(piece);
      assert.deepEqual([colors, choice], [base.colors, base.choice], "a price sign leaves the SKU and the choice");
      assert.ok(piece.length > noteStart || pricing === "card", `no sign before the note: ${JSON.stringify(piece.slice(-30))}`);
      if (piece.length >= noteStart + "Доплата".length) assert.equal(pricing, "variant", `the note counts as far as it arrived: ${JSON.stringify(piece.slice(-30))}`);
      signs.add(pricing);
    }
    assert.deepEqual([...signs].sort(), ["card", "variant"]);
    for (const [sign, level] of [[note, "variant"], ["<span>170 грн</span>", "ambiguous"]]) {
      const noted = turn(copy).replace("<table>", `${sign}<table>`);
      const levels = cuts(noted).map((piece) => {
        const { pricing, colors, choice } = resolved(piece);
        assert.deepEqual([colors, choice], [base.colors, base.choice], "a price sign leaves the SKU and the choice, SKU first too");
        return pricing;
      });
      assert.deepEqual([[...new Set(levels)].sort(), levels[levels.length - 1]], [["card", level].sort(), level], "the SKU of the row left open adds no sign of its own");
    }

    const unlabelled = page.replace("<td>817</td>", "<td></td>");
    const missing = resolveVariants([cardsOf(unlabelled)[0].variants], options);
    assert.deepEqual(missing.colors, [{ optionId: "7", name: "Синий", colorSku: null, skuStatus: "missing" }]);
    for (const piece of [...cuts(copy), ...cuts(turn(copy))]) assert.deepEqual(resolved(piece, unlabelled), missing, "no cut of the copy fills the missing SKU");
  });

  test("dealer variants distinguish layout tables", () => {
    const layouts = [
      optionsBlock(optionRadio(2300, 5128, "White", 'checked="checked"') + optionRadio(2300, 5129, "Yellow")),
      optionsBlock(sliderTable(optionRadio(2300, 5126, "Dark blue", 'checked="checked"'))),
    ];
    for (const layout of layouts) {
      for (const marker of ["opt-cat", ""]) {
        const table = readTable(layout, { marker });
        assert.equal(table.status, "absent");
        assert.deepEqual(table.rows, []);
        assert.deepEqual([table.pricing, table.choice], ["card", true]);
      }
      const resolved = resolveVariants([readTable(layout)], [{ name: "Dark blue", id: "5126" }]);
      assert.deepEqual(resolved, {
        pricing: "card",
        colors: [{ optionId: "5126", name: "Dark blue", colorSku: null, skuStatus: "review" }],
        choice: true,
      });
    }

    const empty = '<div class="options-category"><input type="hidden" name="quantity" value="1" /></div>';
    assert.deepEqual(readTable(empty, { marker: "" }), { status: "absent", rows: [], pricing: "card", choice: false });
    assert.deepEqual(readTable(empty), { status: "absent", rows: [], pricing: "card", choice: true });
    assert.deepEqual(resolveVariants([readTable(empty)], []), { pricing: "card", colors: [], choice: true });
    assert.deepEqual(resolveVariants([readTable(empty, { marker: "" })], []), { pricing: "card", colors: [], choice: false });
    assert.deepEqual(readTable("", { marker: "" }), { status: "absent", rows: [], pricing: "card", choice: false });

    const layoutTable = '<div class="options-category"><table><tr><td>Синий</td><td>817</td></tr></table></div>';
    assert.deepEqual(readTable(layoutTable, { marker: "" }), { status: "absent", rows: [], pricing: "card", choice: false });
    assert.equal(readTable(optionsBlock(sliderTable(`${optionRadio(2300, 5126, "Dark blue")} +50 грн`))).pricing, "variant");
    assert.equal(readTable(optionsBlock(`${optionRadio(2300, 5126, "Dark blue")} 150 грн`)).pricing, "ambiguous");
    assert.equal(readTable(optionsBlock('<select name="option[2300]"><option value="5126">Dark blue (+10%)</option></select>')).pricing, "variant");

    const withoutSku = skuTable(["Колір", "Матеріал"], [["Синий", "силикон"], ["Красный", "силикон"]], { marker: "" });
    assert.deepEqual(withoutSku, {
      status: "read",
      rows: [{ optionId: null, name: "Синий", colorSku: null }, { optionId: null, name: "Красный", colorSku: null }],
      pricing: "card",
      choice: true,
    });
    assert.deepEqual(statuses(resolveVariants([withoutSku], [blue, red])), [[null, "missing"], [null, "missing"]]);
    const swatch = '<span title="Dark blue"><img src="/image/5126.webp" alt="Dark blue" /></span>';
    assert.deepEqual(skuTable(["Вид", "Артикул"], [[swatch, "DB-01"]]).rows, [{ optionId: null, name: "Dark blue", colorSku: "DB-01" }]);
    assert.equal(resolveVariants([{ status: "read", rows: [], pricing: "per-colour", choice: true }], [blue]).pricing, "ambiguous");
    const numericId = skuTable(["Цвет", "Артикул"], [['<input type="radio" name="option[2300]" value="8081"> Синий', ""]]);
    assert.deepEqual(numericId.rows, [{ optionId: "8081", name: "Синий", colorSku: null }]);
    assert.deepEqual(statuses(resolveVariants([numericId], [blue])), [[null, "missing"]]);

    for (const [headers, rows] of [
      [["Цвет", "Артикул", "Артикул"], [["Синий", "817", "818"]]],
      [["Цвет", "Колір", "Артикул"], [["Синий", "Синій", "817"]]],
      [["Цвет", "Артикул"], [["Синий"]]],
      [["Цвет", "Артикул"], [["", "817"]]],
      [["Артикул"], [["817"]]],
      [["Цвет", "Артикул"], [['<input type="radio" value="1"><input type="radio" value="2"> Синий', "817"]]],
    ]) {
      const broken = skuTable(headers, rows);
      assert.deepEqual([broken.status, broken.rows], ["unreadable", []], JSON.stringify(headers));
      assert.deepEqual(statuses(resolveVariants([broken], [blue])), [[null, "review"]]);
      assert.deepEqual(statuses(resolveVariants([broken, skuTable(["Цвет", "Артикул"], [["Синий", "817"]])], [blue])), [[null, "review"]]);
    }
    const twoTables = `<div class="options-category">${variantTable(["Цвет", "Артикул"], [["Синий", "817"]]).repeat(2)}</div>`;
    assert.equal(readTable(twoTables).status, "unreadable");
    const brokenNode = { type: "tag", name: "div", attribs: {}, get children() { throw new Error("broken node"); } };
    assert.deepEqual(readVariantTable(brokenNode), { status: "unreadable", rows: [], pricing: "ambiguous", choice: true });
  });

  test("dealer variants keep card prices and legacy cost checks", () => {
    const live = fixture("kalyanchik-dealer-listing-live.html");
    const liveTable = live.slice(live.indexOf("<table>"), live.indexOf("</table>") + "</table>".length);
    const read = (markup) => adapter.readDealerListing(live.replace(liveTable, markup), liveListingUrl, liveListingUrl);
    for (const [markup, status, pricing] of [
      [sliderTable(optionRadio(2300, 5126, "Dark blue")), "absent", "card"],
      [optionRadio(2300, 5128, "White"), "absent", "card"],
      [variantTable(["Цвет", "Артикул", "Артикул"], [["Синий", "817", "818"]]), "unreadable", "card"],
      [variantTable(["Цвет", "Артикул", "Цена"], [["Синий", "817", "140 грн"]]), "read", "variant"],
      [variantTable(["Цвет", "Артикул"], [["Синий", "817"]]) + "140 грн", "read", "ambiguous"],
    ]) {
      const listing = read(markup);
      assert.deepEqual(listing.costs.map(({ price, rrp }) => [price, rrp]), [[15, 39], [130, 199], [171, 299]], markup);
      assert.equal(listing.incomplete, false, markup);
      assert.deepEqual([listing.costs[1].variants.status, listing.costs[1].variants.pricing], [status, pricing], markup);
      assert.deepEqual(listing.costs.map((cost) => Object.keys(cost).sort()), Array(3).fill(["externalId", "listingUrl", "price", "rrp", "url", "variants"]));
    }

    const guestView = adapter.readDealerListing(live.replace("btn-buy btn-opt", "btn-buy btn-opt modal-login").replace(
      '<div class="options-category"></div>',
      `<div class="options-category">${variantTable(["Цвет", "Артикул"], [["Синий", "111"]])}</div>`
    ), liveListingUrl, liveListingUrl);
    assert.deepEqual(guestView.costs.map((cost) => Object.hasOwn(cost, "variants")), [false, true, true]);

    const hose = `${SITE}/10253_shlang_hornet_silikon/`;
    const alias = `${SITE}/kalyan-hornet-flash/`;
    const moved = `${SITE}/10400_old_card/`;
    const shared = `${SITE}/shared-card/`;
    const page = (externalId, url, price) => ({ externalId, url, price, inStock: true, name: `Item ${externalId}` });
    const retailCard = (url, price) => ({ url, externalId: adapter.externalIdFromUrl(url), price, inStock: true, name: "Card" });
    const evidence = collectRetail([
      { card: retailCard(hose, 199), page: page("10253", hose, 199) },
      { card: retailCard(alias, 2100), page: page("10300", alias, 2100) },
      { card: retailCard(moved, 500), page: page("10401", `${SITE}/10401_new_card/`, 500) },
      { card: retailCard(shared, 700), page: page("10500", `${SITE}/10500_first/`, 700) },
      { card: retailCard(shared, 700), page: page("10501", `${SITE}/10501_second/`, 700) },
    ], adapter.externalIdFromUrl);
    const table = (sku) => skuTable(["Цвет", "Артикул"], [["Синий", sku]]);
    const dealerCost = (url, price, rrp, listing, variants) => ({
      externalId: adapter.externalIdFromUrl(url), url, price, rrp, listingUrl: `${SITE}/${listing}/`, ...(variants ? { variants } : {}),
    });
    const costs = [
      dealerCost(hose, 130, 199, "hoses", table("817")),
      dealerCost(hose, null, null, "sale", table("817")),
      dealerCost(hose, null, 199, "guest"),
      dealerCost(alias, 1200, 2100, "hookahs", table("FL-1")),
      dealerCost(moved, 300, 500, "moved", table("OLD")),
      dealerCost(shared, 400, 700, "shared", table("AMB")),
    ];

    const groups = groupDealerCards(evidence, costs);
    assert.deepEqual([...groups].map(([id, cards]) => [id, cards.map(({ listingUrl }) => listingUrl)]), [
      ["10253", [`${SITE}/hoses/`, `${SITE}/sale/`]],
      ["10300", [`${SITE}/hookahs/`]],
    ]);
    assert.deepEqual(statuses(resolveVariants(groups.get("10253").map((card) => card.variants), [blue])), [["817", "verified"]]);
    assert.deepEqual(statuses(resolveVariants(groups.get("10300").map((card) => card.variants), [blue])), [["FL-1", "verified"]]);

    const incomplete = new Set();
    const result = verifyCosts(evidence, costs, incomplete, () => "run");
    assert.deepEqual([...result.verified], [["10253", 130], ["10300", 1200]]);
    assert.deepEqual([...result.rejectedRetailCosts], []);
    assert.equal(result.dealerRrpRejected, false);
    assert.deepEqual([...incomplete].sort(), [`${SITE}/moved/`, `${SITE}/shared/`]);
  });

  const optionSwitch = (id) => `<input type="radio" name="option[2300]" value="${id}">`;
  const idTable = (rows) =>
    skuTable(["Цвет", "Артикул"], rows.map(([id, name, sku]) => [`${id ? optionSwitch(id) : ""} ${name}`, sku]));
  const byName = ({ colors }) =>
    colors.map(({ optionId, name, colorSku, skuStatus }) => [name, optionId, colorSku, skuStatus]).sort(([a], [b]) => a.localeCompare(b));

  test("dealer variants resolve identity conflicts in any row order", () => {
    const anyOrder = (rows, options, expected) => {
      const reversed = [...rows].reverse();
      for (const tables of [[idTable(rows)], [idTable(reversed)], rows.map((row) => idTable([row])), reversed.map((row) => idTable([row]))]) {
        assert.deepEqual(byName(resolveVariants(tables, options)), expected, JSON.stringify(tables.map((table) => table.rows)));
      }
    };
    const unlisted = { name: "Blue", id: null };

    anyOrder([["7", "Blue", "A"], ["7", "Red", "B"], ["9", "Green", "G"]], [unlisted], [
      ["Blue", null, null, "review"], ["Green", "9", "G", "verified"], ["Red", null, null, "review"],
    ]);
    anyOrder([["7", "Blue", "A"], ["8", "Blue", "A"], ["9", "Green", "G"]], [unlisted], [
      ["Blue", null, null, "review"], ["Green", "9", "G", "verified"],
    ]);
    anyOrder([["7", "Blue", "A"], ["8", "Blue", "A"]], [], [["Blue", null, null, "review"]]);
    anyOrder([["7", "Blue", "A"], ["", "Blue", "A"]], [], [["Blue", "7", "A", "verified"]]);
    anyOrder([["7", "", "A"], ["7", "Blue", "A"]], [], [["Blue", "7", "A", "verified"]]);
    anyOrder([["7", "", "A"], ["7", "Blue", "B"]], [unlisted], [["Blue", null, null, "review"]]);
    anyOrder([["7", "Blue", "A"], ["", "Red", "B"], ["7", "Red", "B"]], [{ name: "Blue", id: "7" }, { name: "Red", id: "8" }], [
      ["Blue", "7", null, "review"], ["Red", "8", null, "review"],
    ]);
    anyOrder([["8081", "Синий", "00817-B"], ["8082", "Красный", "900"]], [blue, { name: "синий ", id: "8090" }], [
      ["Красный", "8082", "900", "verified"], ["синий", "8090", null, "missing"], ["Синий", "8081", "00817-B", "verified"],
    ]);
  });

  test("dealer variants send ambiguous color labels to review", () => {
    const swatch = (title, alt) => `<span title="${title}"><img src="/image/swatch.webp" alt="${alt}"></span>`;
    const options = [{ name: "Blue", id: "7" }, { name: "Red", id: "8" }, { name: "Green", id: "9" }];

    const withIds = skuTable(["Вид", "Артикул"], [
      [`${optionSwitch("7")}${swatch("Red", "Blue")}`, "A"],
      [`${optionSwitch("9")}${swatch("Green", " green ")}`, "G"],
    ]);
    assert.deepEqual(withIds, {
      status: "read",
      rows: [
        { optionId: "7", name: "", colorSku: "A", ambiguousNames: ["Red", "Blue"] },
        { optionId: "9", name: "Green", colorSku: "G" },
      ],
      pricing: "card",
      choice: true,
    });
    assert.deepEqual(statuses(resolveVariants([withIds], options)), [[null, "review"], [null, "review"], ["G", "verified"]]);
    assert.deepEqual(statuses(resolveVariants([withIds], [{ name: "Blue", id: "7" }, { name: "Green", id: "9" }])), [[null, "review"], ["G", "verified"]]);

    const withoutIds = skuTable(["Вид", "Артикул"], [[swatch("Red", "Blue"), "A"], ["Green", "G"]]);
    assert.equal(withoutIds.status, "read");
    assert.deepEqual(statuses(resolveVariants([withoutIds], options)), [[null, "review"], [null, "review"], ["G", "verified"]]);
    assert.deepEqual(resolveVariants([withoutIds], [{ name: "Green", id: "9" }]).colors, [
      { optionId: "9", name: "Green", colorSku: "G", skuStatus: "verified" },
    ]);

    const unlabelled = skuTable(["Вид", "Артикул"], [[optionSwitch("7"), "A"]]);
    assert.deepEqual(unlabelled.rows, [{ optionId: "7", name: "", colorSku: "A" }]);
    assert.deepEqual(statuses(resolveVariants([unlabelled], options)), [["A", "verified"], [null, "missing"], [null, "missing"]]);
  });

  test("dealer variants notice price signals outside the SKU table", () => {
    const block = (markup, card) => readTable(`<div class="options-category">${markup}</div>`, card);
    const pricingOf = (markup) => block(markup).pricing;

    const shades = variantTable(["Відтінок", "Ціна, грн"], [["Blue", "150"], ["Red", "175"]]);
    assert.deepEqual(block(shades, { marker: "" }), { status: "absent", rows: [], pricing: "variant", choice: true });
    assert.equal(pricingOf(variantTable(["Відтінок", "Сума, грн"], [["Blue", "150"], ["Red", "175"]])), "ambiguous");
    assert.equal(pricingOf(variantTable(["Відтінок", "Доплата (грн)"], [["Blue", "50"], ["Red", ""]])), "ambiguous");
    assert.equal(pricingOf("<table><tr><td>Ціна</td><td>130 грн</td></tr></table>"), "ambiguous");

    assert.equal(pricingOf(`${optionRadio(2300, 5126, "Blue")} Blue (доплата +50)`), "variant");
    assert.equal(pricingOf(optionRadio(2300, 5126, "Blue (доплата +50)")), "variant");
    assert.equal(pricingOf(optionRadio(2300, 5126, "Blue (Наценка 50)")), "variant");
    assert.equal(pricingOf(optionRadio(2300, 5126, "Blue (+50 грн)")), "variant");
    assert.equal(pricingOf(`${optionRadio(2300, 5126, "Blue")} Blue (+50)`), "ambiguous");
    assert.equal(pricingOf(`${optionRadio(2300, 5126, "Blue")} Ціна: 150`), "ambiguous");
    assert.equal(pricingOf('<select name="option[2300]"><option value="5126">Blue (+50)</option></select>'), "ambiguous");

    const priced = skuTable(["Цвет", "Артикул", "Цена, грн"], [["Синий", "817", "150"], ["Красный", "900", "175"]]);
    assert.deepEqual([priced.status, priced.pricing], ["read", "variant"]);
    assert.deepEqual(statuses(resolveVariants([priced], [blue, red])), [["817", "verified"], ["900", "verified"]]);

    for (const name of ["RAL 9005", "Go+ 2", "X-5", "Blue 150"]) {
      assert.equal(pricingOf(optionRadio(2300, 5126, name)), "card", name);
      assert.equal(pricingOf(`${optionRadio(2300, 5126, "Blue")} ${name}`), "card", name);
    }
    assert.deepEqual(block("<table><tr><td>Blue</td><td>150</td></tr><tr><td>Red</td><td>175</td></tr></table>", { marker: "" }), {
      status: "absent", rows: [], pricing: "card", choice: false,
    });
    assert.equal(skuTable(["Цвет", "Артикул"], [["Синий", "150"], ["Красный", "+50"]]).pricing, "card");
  });

  test("dealer variants keep formatted SKUs whole", () => {
    const skusOf = (markup) => skuTable(["Цвет", "Артикул"], [["Синий", markup]]).rows.map((row) => row.colorSku);
    for (const [markup, expected] of [
      ["00<b>00</b>", ["0000"]],
      ["<b>00817</b>-B", ["00817-B"]],
      ["\n <span><i>00</i>817-<u>b</u>&nbsp;</span>\n", ["00817-b"]],
      ['<a href="/sku"><font color="red">0A</font></a>-1 b', ["0A-1 b"]],
      ["817<br>818", ["817", "818"]],
      ["<b>817</b><br/><b>818</b>", ["817", "818"]],
      ["<div>817</div><div>818</div>", ["817", "818"]],
      ["<p>00</p><p>00</p>", ["00"]],
      ["<b> </b><br>", [null]],
    ]) {
      assert.deepEqual(skusOf(markup), expected, markup);
    }

    const formatted = skuTable(["Цвет", "Артикул"], [["Синий", "00<b>00</b>"], ["Красный", "<b>00817</b>-B"]]);
    assert.deepEqual(statuses(resolveVariants([formatted], [blue, red])), [["0000", "verified"], ["00817-B", "verified"]]);
    const separated = skuTable(["Цвет", "Артикул"], [["Синий", "<b>817</b><br><b>818</b>"], ["Красный", "<b>900</b>"]]);
    assert.deepEqual(statuses(resolveVariants([separated], [blue, red])), [[null, "review"], ["900", "verified"]]);
  });

  test("dealer variants compare visible color names with swatch labels", () => {
    const swatch = (title, alt = title) => `<span title="${title}"><img src="/image/swatch.webp" alt="${alt}"></span>`;
    const options = [{ name: "Blue", id: "7" }, { name: "Red", id: "8" }, { name: "Green", id: "9" }];
    const review = [[null, "review"], [null, "review"], ["G", "verified"]];

    const withIds = skuTable(["Вид", "Артикул"], [
      [`${optionSwitch("7")}${swatch("Red")} Blue`, "007"],
      [`${optionSwitch("9")}${swatch("GREEN", " green ")} Green`, "G"],
    ]);
    assert.deepEqual(withIds.rows, [
      { optionId: "7", name: "", colorSku: "007", ambiguousNames: ["Blue", "Red"] },
      { optionId: "9", name: "Green", colorSku: "G" },
    ]);
    assert.deepEqual(statuses(resolveVariants([withIds], options)), review);
    assert.deepEqual(statuses(resolveVariants([withIds], options.map(({ name }) => name))), review);
    assert.deepEqual(statuses(resolveVariants([withIds], [options[0], options[2]])), [[null, "review"], ["G", "verified"]]);
    assert.deepEqual(statuses(resolveVariants([withIds], [options[1], options[2]])), [[null, "review"], ["G", "verified"]]);

    const ownRow = skuTable(["Вид", "Артикул"], [[`${swatch("Red")} Blue`, "A"], ["Red", "B"], ["Green", "G"]]);
    assert.deepEqual(statuses(resolveVariants([ownRow], options)), review);
    assert.deepEqual(statuses(resolveVariants([skuTable(["Вид", "Артикул"], [["Red", "B"], ["Green", "G"], [`${swatch("Red")} Blue`, "A"]])], options)), review);

    for (const cell of [
      '<span title="Red">Blue</span>',
      'Blue <img src="/image/swatch.webp" alt="Red">',
      '<img src="/image/swatch.webp" alt="Red"><b>Blue</b>',
      `${swatch("Blue", "Red")} Blue`,
      `${swatch("Blue")} Red`,
    ]) {
      const table = skuTable(["Вид", "Артикул"], [[cell, "A"], ["Green", "G"]]);
      assert.equal(table.status, "read", cell);
      assert.deepEqual(statuses(resolveVariants([table], options)), review, cell);
    }
    const ownTitle = readTable(
      '<div class="options-category"><table><tr><th>Вид</th><th>Артикул</th></tr><tr><td title="Red">Blue</td><td>A</td></tr><tr><td>Green</td><td>G</td></tr></table></div>'
    );
    assert.deepEqual(statuses(resolveVariants([ownTitle], options)), review);

    const agreeing = skuTable(["Вид", "Артикул"], [
      [`${optionSwitch("7")}${swatch("BLUE", " blue ")} Blue`, "007"],
      [`${swatch("Red")}<b>RED</b>`, "R"],
      [swatch("Green"), "G"],
    ]);
    assert.deepEqual(agreeing.rows, [
      { optionId: "7", name: "Blue", colorSku: "007" },
      { optionId: null, name: "RED", colorSku: "R" },
      { optionId: null, name: "Green", colorSku: "G" },
    ]);
    assert.deepEqual(statuses(resolveVariants([agreeing], options)), [["007", "verified"], ["R", "verified"], ["G", "verified"]]);
  });

  test("dealer variants read visible amounts apart from attribute hints", () => {
    const hryvnia = '<abbr title="Українська гривня">грн</abbr>';
    const info = '<img src="/image/info.webp" alt="довідка">';
    const note = (markup) => skuTable(["Цвет", "Артикул", "Примітка"], [["Синий", "817", markup], ["Красный", "900", ""]]);
    const loose = (markup) => readTable(`<div class="options-category">${optionRadio(2300, 5126, "Blue")} ${markup}</div>`);

    for (const [markup, pricing] of [
      [`150 ${hryvnia}`, "ambiguous"],
      [`+50 ${hryvnia}`, "variant"],
      [`150 ${info} грн`, "ambiguous"],
      [`<span title="ціна за штуку">150</span> ${hryvnia}`, "ambiguous"],
      ["1<b>50</b> гр<i>н</i>", "ambiguous"],
      ['<b>+</b><span>50</span>&nbsp;<abbr title="гривень">₴</abbr>', "variant"],
      [`<span title="${"+50 грн"}">Blue</span>`, "variant"],
      [`+<span title="50 грн">${info}</span>`, "ambiguous"],
      ['Blue<img src="/image/plus.webp" title="150 грн" alt="+50 грн">', "ambiguous"],
      ["<div>Blue</div><div>+50</div>", "ambiguous"],
      ["<span>Blue</span><span>+50</span>", "ambiguous"],
      ["<p>Ціна</p><p>150</p>", "ambiguous"],
      [hryvnia, "card"],
      [`силикон ${info}`, "card"],
      ["RAL <b>9005</b>", "card"],
      ['<span title="Blue 150">X-5</span>', "card"],
    ]) {
      const table = note(markup);
      assert.deepEqual([table.status, table.pricing], ["read", pricing], markup);
      assert.deepEqual(statuses(resolveVariants([table], [blue, red])), [["817", "verified"], ["900", "verified"]], markup);
      assert.deepEqual([loose(markup).status, loose(markup).pricing], ["absent", pricing], markup);
    }
    assert.equal(loose('150 <img src="/image/uah.svg" alt="грн">').pricing, "ambiguous");

    const plain = variantTable(["Цвет", "Артикул"], [["Синий", "150"]]);
    const beside = (markup) => readTable(`<div class="options-category">${plain}${markup}</div>`);
    assert.deepEqual([beside(` 150 ${hryvnia}`).status, beside(` 150 ${hryvnia}`).pricing], ["read", "ambiguous"]);
    assert.equal(beside(` +50 ${hryvnia}`).pricing, "variant");
    assert.equal(beside(hryvnia).pricing, "card");
    assert.equal(beside(`<b>грн</b> ${info}`).pricing, "card");
  });

  test("dealer variants split SKUs at block boundaries", () => {
    const skusOf = (markup) => skuTable(["Цвет", "Артикул"], [["Синий", markup]]).rows.map((row) => row.colorSku);
    const blocks = [
      "section", "article", "aside", "header", "footer", "nav", "main", "address", "figure", "figcaption", "details",
      "summary", "fieldset", "form", "center", "dd", "label", "button", "x-sku",
    ];
    for (const tag of blocks) {
      assert.deepEqual(skusOf(`<${tag}>817</${tag}><${tag}>818</${tag}>`), ["817", "818"], tag);
      assert.deepEqual(skusOf(`00<${tag}>817</${tag}>-B`), ["00", "817", "-B"], tag);
      assert.deepEqual(skusOf(`<${tag}>00</${tag}><${tag}>00</${tag}>`), ["00"], tag);
      assert.deepEqual(skusOf(`<${tag}><b>00</b>817-<i>B</i></${tag}>`), ["00817-B"], tag);
    }
    for (const [markup, expected] of [
      ['817<img src="/image/new.webp" alt="new">818', ["817", "818"]],
      ['<select><option value="1">817</option><option value="2">818</option></select>', ["817", "818"]],
      ["<del>817</del><ins>818</ins>", ["817", "818"]],
      ["817<sup>1</sup>", ["817", "1"]],
      ["<section><b>00</b>817</section><section>00<b>817</b></section>", ["00817"]],
      ["<section> </section><section></section>", [null]],
    ]) {
      assert.deepEqual(skusOf(markup), expected, markup);
    }
    for (const tag of ["b", "strong", "i", "em", "u", "span", "small", "big", "font", "mark", "code", "kbd", "samp", "var", "tt", "abbr", "cite", "dfn", "bdi", "nobr", "a"]) {
      assert.deepEqual(skusOf(`00<${tag}>817</${tag}>-B`), ["00817-B"], tag);
      assert.deepEqual(skusOf(`<${tag}>00</${tag}><${tag}>00</${tag}>`), ["0000"], tag);
    }
    assert.deepEqual(skusOf("00817<wbr>-B"), ["00817-B"]);

    const joined = skuTable(["Цвет", "Артикул"], [
      ["Синий", "<section>817</section><section>818</section>"],
      ["Красный", "<section>900</section><section>900</section>"],
    ]);
    assert.deepEqual(statuses(resolveVariants([joined], [blue, red])), [[null, "review"], ["900", "verified"]]);
  });

  test("dealer variants ignore non-rendered fragments inside SKUs", () => {
    const resolved = (sku, color = "Синий") => {
      const variants = hoseCard(variantTable(["Цвет", "Артикул"], [[color, sku]]));
      assert.deepEqual([variants.status, variants.pricing], ["read", "card"], sku);
      return statuses(resolveVariants([variants], [blue]));
    };

    for (const [sku, expected] of [
      ["1212", ["1212", "verified"]],
      ['12<input type="hidden" name="id" value="7">12', ["1212", "verified"]],
      ['12<input type="HIDDEN" value="7">34', ["1234", "verified"]],
      ['12<input type=" hidden " value="7"/>34', [null, "review"]],
      ['12<input type="hidden " value="7">34', [null, "review"]],
      ['12<input type="\thidden" value="7">34', [null, "review"]],
      ["12<span hidden>old</span>34", ["1234", "verified"]],
      ['12<span hidden="hidden"><b>old</b></span>34', ["1234", "verified"]],
      ["12<div hidden>old</div>34", ["1234", "verified"]],
      ["12<b hidden>old</b><i>3</i>4", ["1234", "verified"]],
      ['12<span style="display: none">old</span>34', ["1234", "verified"]],
      ['12<span style="color: red; DISPLAY:NONE !important;">old</span>34', ["1234", "verified"]],
      ['12<span style="visibility: hidden">old</span>34', ["1234", "verified"]],
      ["12<template>old</template>34", ["1234", "verified"]],
      ['<input type="hidden" value="999">00817-B<span hidden>818</span>', ["00817-B", "verified"]],
      ['<p>00</p><input type="hidden" value="1"><p>00</p>', ["00", "verified"]],
      ['<span hidden>817</span><input type="hidden" value="818">', [null, "missing"]],
      ['12<input type="text" value="7">34', [null, "review"]],
      ["12<div>old</div>34", [null, "review"]],
      ['12<span style="display: inline">5</span>34', ["12534", "verified"]],
      ['12<span data-hidden="true" class="hidden">5</span>34', ["12534", "verified"]],
      ['817<div hidden>x</div><div>818</div>', [null, "review"]],
    ]) {
      assert.deepEqual(resolved(sku), [expected], sku);
    }

    const switched = hoseCard(variantTable(["Цвет", "Артикул"], [
      ['<input type="radio" name="option[2300]" value="8081" hidden> Синий', '8<input type="hidden" name="option_id" value="999">17'],
      ['<input type="radio" name="option[2300]" value="8082" style="display:none"> Красный', '<input type="hidden" value="7">'],
    ]));
    assert.deepEqual(switched.rows, [
      { optionId: "8081", name: "Синий", colorSku: "817" },
      { optionId: "8082", name: "Красный", colorSku: null },
    ]);
    assert.deepEqual(statuses(resolveVariants([switched], [blue, red])), [["817", "verified"], [null, "missing"]]);

    const collapsed = hoseCard(`
      <div hidden style="display:none"><table hidden style="display:none">
        <tr hidden><th hidden>Цвет</th><th hidden>Артикул</th></tr>
        <tr hidden style="display:none"><td hidden>Синий</td><td hidden style="display:none">8<span hidden>0</span>17</td></tr>
      </table></div>`);
    assert.deepEqual(collapsed.rows, [{ optionId: null, name: "Синий", colorSku: "817" }]);
    assert.deepEqual(statuses(resolveVariants([collapsed], [blue])), [["817", "verified"]]);
  });

  test("dealer variants send SKUs with conflicting styles to review", () => {
    const table = (rows) => hoseCard(variantTable(["Цвет", "Артикул"], rows));
    const hidden = (style, inner = "5") => `12<span style="${style}">${inner}</span>34`;
    const shown = '<span style="visibility:visible">5</span>';
    const conflicts = [
      hidden("display:none;display:inline"),
      hidden("display:inline;display:none"),
      hidden("DISPLAY: none !important; color: red; display : inline-block"),
      hidden("display:none;display:"),
      hidden("visibility:hidden;visibility:visible"),
      hidden("visibility:collapse;VISIBILITY:visible !important"),
      hidden("visibility:hidden", shown),
      hidden("visibility:hidden", `<b><i>${shown}</i></b>`),
      hidden("visibility:hidden", '<span style="visibility:hidden;visibility:visible">5</span>'),
      hidden("visibility:hidden", '<span style="visibility:inherit">5</span>'),
      hidden("visibility:hidden", `<template></template>${shown}`),
      hidden("visibility:hidden", `<span style="display:none;display:inline">${shown}</span>`),
      hidden("visibility:hidden", `<span style="display:/**/none">${shown}</span>`),
      hidden("visibility:hidden", `<span hidden style="display:inline">${shown}</span>`),
      hidden("visibility:hidden", '<input type=" hidden " style="visibility:visible" value="5">'),
      hidden("visibility:hidden", '<input type="text" style="visibility:visible" value="5">'),
      hidden("visibility:hidden", `<span style="display:none">old</span><b><i>${shown}</i></b>`),
      '12<span hidden style="display:inline">5</span>34',
      '12<span hidden style="display:none;display:inline">5</span>34',
      hidden("display:/**/none"),
      hidden("d\\69splay:none"),
      `12<span style='font-family:"a;display:none;b"'>5</span>34`,
      hidden("background:url('a.webp');display:none"),
      hidden("width:calc((1px + 2px) * 2);display:none"),
      hidden("display:none(1);display:none"),
      `<div>817</div><div>${hidden("display:none;display:block")}</div>`,
    ];
    for (const sku of conflicts) {
      const variants = table([["Синий", sku], ["Красный", "900"]]);
      assert.deepEqual([variants.status, variants.pricing, variants.choice], ["read", "card", true], sku);
      assert.deepEqual(variants.rows, [
        { optionId: null, name: "Синий", colorSku: null, skuReview: true },
        { optionId: null, name: "Красный", colorSku: "900" },
      ], sku);
      assert.deepEqual(resolveVariants([variants], [blue, red]), {
        pricing: "card",
        colors: [
          { optionId: "8081", name: "Синий", colorSku: null, skuStatus: "review" },
          { optionId: "8082", name: "Красный", colorSku: "900", skuStatus: "verified" },
        ],
        choice: true,
      }, sku);
    }

    const repeated = table([["Синий", "817"], ["Красный", "900"], ["Синий", conflicts[0]]]);
    assert.deepEqual(repeated.rows.map((row) => [row.name, row.colorSku, row.skuReview ?? false]), [
      ["Синий", "817", false], ["Красный", "900", false], ["Синий", null, true],
    ]);
    assert.deepEqual(statuses(resolveVariants([repeated], [blue, red])), [[null, "review"], ["900", "verified"]]);
    assert.deepEqual(statuses(resolveVariants([table([["Синий", conflicts[0]]]), table([["Синий", "817"], ["Красный", "900"]])], [blue, red])), [
      [null, "review"], ["900", "verified"],
    ]);
    assert.deepEqual(statuses(resolveVariants([repeated], [])), [[null, "review"], ["900", "verified"]]);

    const switched = table([
      [`${optionSwitch("8081")} Синий`, conflicts[6]],
      [`${optionSwitch("8082")} Красный`, "900"],
    ]);
    assert.deepEqual(switched.rows, [
      { optionId: "8081", name: "Синий", colorSku: null, skuReview: true },
      { optionId: "8082", name: "Красный", colorSku: "900" },
    ]);
    assert.deepEqual(statuses(resolveVariants([switched], [blue, red])), [[null, "review"], ["900", "verified"]]);

    for (const [sku, expected] of [
      [hidden("display:none;display:none", "old"), "1234"],
      [hidden("display:none;visibility:visible", "old"), "1234"],
      [hidden("display:none", shown), "1234"],
      [`12<span hidden>${shown}</span>34`, "1234"],
      ['12<span hidden style="display:none">old</span>34', "1234"],
      ['12<span hidden style="color:red">old</span>34', "1234"],
      [hidden("visibility:hidden;visibility:collapse", "old"), "1234"],
      [hidden("visibility:hidden", '<b style="visibility:hidden">old</b><i style="color:red">er</i>'), "1234"],
      [hidden("color:rgb(255, 0, 0);display:none", "old"), "1234"],
      [hidden("background:url(/image/a.webp);visibility:hidden", "old"), "1234"],
      [hidden("background:url(a;display:none;b)"), "12534"],
      [hidden("display:none(1)"), "12534"],
      [hidden("visibility:visible"), "12534"],
      [hidden("display:inline;display:inline-block"), "12534"],
      [hidden("visibility:visible", shown), "12534"],
      [hidden("background:url(/image/a.webp);color:red"), "12534"],
      [`12<span style='font-family:"Open Sans"'>5</span>34`, "12534"],
      ['12<input type="hidden" style="display:inline" value="7">34', "1234"],
      ['12<template style="display:inline">5</template>34', "1234"],
      [hidden("visibility:hidden", '<template><b style="visibility:visible">5</b></template>'), "1234"],
      [hidden("visibility:hidden", '<template style="visibility:visible">5</template>'), "1234"],
      [hidden("visibility:hidden", `<span style="display:none">${shown}</span>`), "1234"],
      [hidden("visibility:hidden", '<span style="display:none;visibility:visible">5</span>'), "1234"],
      [hidden("visibility:hidden", `<span hidden>${shown}</span>`), "1234"],
      [hidden("visibility:hidden", '<span hidden style="visibility:visible">5</span>'), "1234"],
      [hidden("visibility:hidden", '<input type="hidden" style="visibility:visible" value="5">'), "1234"],
      [hidden("visibility:hidden", '<input type="HIDDEN" style="visibility:visible;display:inline" value="5">'), "1234"],
      [hidden("visibility:hidden", `<b>old<template><i>${shown}</i></template></b><span style="display:none"><u hidden>${shown}</u></span>`), "1234"],
      [hidden("visibility:hidden", `<span style="visibility:hidden"><template>${shown}</template></span>`), "1234"],
    ]) {
      assert.deepEqual(statuses(resolveVariants([table([["Синий", sku], ["Красный", "900"]])], [blue, red])), [
        [expected, "verified"], ["900", "verified"],
      ], sku);
    }
  });

  const columnOrders = [["Цвет", "Артикул"], ["Артикул", "Цвет"]];
  const orderedTable = (headers, rows) => hoseCard(variantTable(headers, rows.map(([name, sku]) => (headers[0] === "Цвет" ? [name, sku] : [sku, name]))));
  // A copy of the saved hose card cut inside its table, and what it does to the whole card that shows 817 for the colour.
  const cutHose = (headers, cells) => {
    const lines = liveDealer.split("\n");
    assert.match(lines[29], /<tr><th>Цвет<\/th><th>Артикул<\/th><\/tr>$/);
    const before = lines.slice(0, 29).join("\n");
    return adapter.readDealerListing(`${before}\n<tr>${headers.map((header) => `<th>${header}</th>`).join("")}</tr>${cells}`, liveListingUrl, liveListingUrl).costs[1].variants;
  };
  const againstWhole = (part) => {
    const { pricing, colors } = resolveVariants([hoseCard(liveTable)], [blue], [part]);
    return [pricing, ...colors.map((color) => [color.colorSku, color.skuStatus])];
  };

  test("dealer variants leave out a SKU that shares its cell with an amount and take the card price out", () => {
    const orders = columnOrders;
    const table = orderedTable;
    const mixed = [
      ["817 Доплата +20 грн", "variant"],
      ["<b>817</b><div>Доплата +20 грн</div>", "variant"],
      ["<div>Доплата +20 грн</div><b>817</b>", "variant"],
      ["817 +20 грн", "variant"],
      ["817 (+10 %)", "variant"],
      ["817 наценка", "variant"],
      ['<div>817</div><div><b>+</b><span>20</span>&nbsp;<abbr title="гривень">₴</abbr></div>', "variant"],
      ["817 170 грн", "ambiguous"],
      ["<b>817</b><div>170 грн</div>", "ambiguous"],
      ["817<br>170 ₴", "ambiguous"],
      ["<b>817</b> <span>1<b>70</b> гр<i>н</i></span>", "ambiguous"],
      ["<p>817</p><p>170</p><p>грн</p>", "ambiguous"],
      ["817 Цена: 170", "ambiguous"],
      ["170 грн", "ambiguous"],
    ];
    for (const headers of orders) {
      for (const [sku, pricing] of mixed) {
        const variants = table(headers, [["Синий", sku], ["Красный", "900"]]);
        assert.deepEqual([variants.status, variants.pricing, variants.choice], ["read", pricing, true], sku);
        assert.deepEqual(variants.rows, [
          { optionId: null, name: "Синий", colorSku: null, skuReview: true },
          { optionId: null, name: "Красный", colorSku: "900" },
        ], sku);
        assert.deepEqual(resolveVariants([variants], [blue, red]), {
          pricing,
          colors: [
            { optionId: "8081", name: "Синий", colorSku: null, skuStatus: "review" },
            { optionId: "8082", name: "Красный", colorSku: "900", skuStatus: "verified" },
          ],
          choice: true,
        }, sku);
      }
      // A number alone, signed or not, is a code: nothing beside it names an amount.
      for (const sku of ["817", "81", "00817-Z", "0A-1 b", "+50", "-817", "817-20", "817 +20", "A +5", "150", "1 200", "RAL 9005"]) {
        const variants = table(headers, [["Синий", sku], ["Красный", "900"]]);
        assert.deepEqual([variants.status, variants.pricing], ["read", "card"], sku);
        assert.deepEqual(statuses(resolveVariants([variants], [blue, red])), [[sku, "verified"], ["900", "verified"]], sku);
      }
    }

    const hiddenAmount = table(orders[0], [["Синий", "817<span hidden>Доплата +20 грн</span>"], ["Красный", "900"]]);
    assert.equal(hiddenAmount.pricing, "variant", "an amount in a fragment that is not rendered is a price sign as in any other cell");
    assert.deepEqual(statuses(resolveVariants([hiddenAmount], [blue, red])), [["817", "verified"], ["900", "verified"]], "and no part of the SKU, as before");
    const hinted = table(orders[0], [["Синий", '<span title="Доплата +20 грн">817</span>'], ["Красный", "900"]]);
    assert.deepEqual([hinted.pricing, statuses(resolveVariants([hinted], [blue, red]))], ["variant", [["817", "verified"], ["900", "verified"]]]);
    const joined = table(orders[0], [["Синий", "817 <span hidden>170</span> грн"], ["Красный", "900"]]);
    assert.deepEqual([joined.pricing, statuses(resolveVariants([joined], [blue, red]))], ["ambiguous", [[null, "review"], ["900", "verified"]]]);

    const repeated = table(orders[0], [["Синий", "817"], ["Красный", "900"], ["Синий", "817 Доплата +20 грн"]]);
    assert.deepEqual(statuses(resolveVariants([repeated], [blue, red])), [[null, "review"], ["900", "verified"]], "a clean row of the same colour does not bring the SKU back");

    const cut = cutHose;
    const against = againstWhole;
    const charge = "<b>817</b><div>Доплата +20 грн</div>";
    const amount = "<b>817</b><div>170 грн</div>";
    const [colorFirst, skuFirst] = orders;

    for (const [cells, pricing] of [
      ["<tr><td>817</td>", "card"],
      [`<tr><td>${charge}</td>`, "variant"],
      [`<tr><td>${amount}</td>`, "ambiguous"],
      [`<tr><td>${charge}`, "variant"],
      ["<tr><td>817 Доплата +20 грн", "variant"],
      ["<tr><td>817 170 грн</td><td>Син", "ambiguous"],
      ["<tr><td>817 Допла", "card"],
      ["<tr><td>817 +20", "card"],
      ["<tr><td>817 +20 гр", "card"],
      ["<tr><td>817 170", "card"],
    ]) {
      const part = cut(skuFirst, cells);
      assert.deepEqual([part.pricing, part.rows], [pricing, []], cells);
      assert.deepEqual(against(part), [pricing, ["817", "verified"]], `a cell without its colour leaves the SKU of the whole card: ${cells}`);
    }
    for (const [cells, pricing] of [
      ["<tr><td>Синий</td><td>817 Доплата +20 грн", "variant"],
      [`<tr><td>Синий</td><td>${charge}</td`, "variant"],
      [`<tr><td>Синий</td><td>${amount}`, "ambiguous"],
    ]) {
      const part = cut(colorFirst, cells);
      assert.deepEqual([part.pricing, part.rows], [pricing, []], cells);
      assert.deepEqual(against(part), [pricing, ["817", "verified"]], `a SKU cell that was not closed disputes no SKU: ${cells}`);
    }
    assert.equal(cut(["Цвет", "Артикул", "Материал"], "<tr><td>Синий</td><td>817 170 грн").pricing, "ambiguous");

    for (const [headers, cells, pricing] of [
      [colorFirst, `<tr><td>Синий</td><td>${charge}</td>`, "variant"],
      [colorFirst, "<tr><td>Синий</td><td>817 170 грн</td>", "ambiguous"],
      [skuFirst, `<tr><td>${charge}</td><td>Синий</td>`, "variant"],
      [skuFirst, `<tr><td>${amount}</td><td>Синий</td></tr>`, "ambiguous"],
    ]) {
      const part = cut(headers, cells);
      assert.deepEqual([part.pricing, part.rows], [pricing, [{ optionId: null, name: "Синий", colorSku: null, skuReview: true }]], cells);
      assert.deepEqual(against(part), [pricing, [null, "review"]], `beside its colour the cell takes the SKU out: ${cells}`);
    }
    const other = cut(skuFirst, `<tr><td>${charge}</td><td>Красный</td>`);
    assert.deepEqual(against(other), ["variant", ["817", "verified"]], "such a cell of another colour leaves the SKU and still takes the price out");
  });

  test("dealer variants read an amount in a SKU cell from the text the cell shows", () => {
    const gap = "<span hidden>old</span>";
    const unclear = '<span style="display:none;display:inline">old</span>';
    const rows = (variants) => variants.rows.map((row) => [row.name, row.colorSku, row.skuReview ?? false]);
    const shown = [
      [`817 <b>+20</b>${gap} грн`, "variant"],
      [`817 +20${gap}грн`, "variant"],
      [`817 +10${gap}%`, "variant"],
      [`817 Доп${gap}лата`, "variant"],
      ['817 +20<span style="display:none">old</span> грн', "variant"],
      ['817 +20<span style="visibility:hidden">old</span> грн', "variant"],
      ["817 +20<template>old</template> грн", "variant"],
      [`817 <b>+20</b>${unclear} грн`, "variant"],
      [`<span style="display:none;display:inline">817 +20</span>${gap} грн`, "variant"],
      [`817 170${gap}грн`, "ambiguous"],
      [`817 170${gap} ₴`, "ambiguous"],
      [`817 Цена:${gap} 170`, "ambiguous"],
      [`<b>817</b> <span>1<b>70</b>${gap}гр<i>н</i></span>`, "ambiguous"],
      ['817 170<span hidden style="display:inline">old</span>грн', "ambiguous"],
    ];
    for (const headers of columnOrders) {
      for (const [sku, pricing] of shown) {
        const variants = orderedTable(headers, [["Синий", sku], ["Красный", "900"]]);
        assert.deepEqual([variants.status, variants.pricing], ["read", pricing], sku);
        assert.deepEqual(rows(variants), [["Синий", null, true], ["Красный", "900", false]], sku);
        assert.deepEqual(statuses(resolveVariants([variants], [blue, red])), [[null, "review"], ["900", "verified"]], sku);
      }
      // What is not rendered joins nothing: the code reads without it and the card price stays.
      for (const [sku, code] of [[`817${gap}`, "817"], [`8${gap}17`, "817"], [`817 +20${gap}`, "817 +20"], [`00817${gap}-Z`, "00817-Z"]]) {
        const variants = orderedTable(headers, [["Синий", sku], ["Красный", "900"]]);
        assert.deepEqual([variants.pricing, statuses(resolveVariants([variants], [blue, red]))], ["card", [[code, "verified"], ["900", "verified"]]], sku);
      }
      // An amount only the markup holds is a price sign as before and no part of the SKU.
      for (const [sku, pricing] of [["817<span hidden> +20 грн</span>", "variant"], ["817<span hidden>170 грн</span>", "ambiguous"], ["817<template>170 грн</template>", "ambiguous"]]) {
        const variants = orderedTable(headers, [["Синий", sku], ["Красный", "900"]]);
        assert.deepEqual([variants.pricing, statuses(resolveVariants([variants], [blue, red]))], [pricing, [["817", "verified"], ["900", "verified"]]], sku);
      }
    }
    // Beside a surcharge the cell shows, an amount the markup alone holds still makes the price unclear.
    for (const sku of ["817 +20 грн<span hidden> 170 грн</span>", '<span title="170 грн">817 +20 грн</span>']) {
      const variants = orderedTable(columnOrders[0], [["Синий", sku], ["Красный", "900"]]);
      assert.deepEqual([variants.pricing, statuses(resolveVariants([variants], [blue, red]))], ["ambiguous", [[null, "review"], ["900", "verified"]]], sku);
    }

    const charge = `817 <b>+20</b>${gap} грн`;
    const amount = `817 170${gap}грн`;
    const [colorFirst, skuFirst] = columnOrders;
    for (const [cells, pricing] of [
      [`<tr><td>${charge}</td>`, "variant"],
      [`<tr><td>${charge}`, "variant"],
      [`<tr><td>${amount}</td>`, "ambiguous"],
      [`<tr><td>${amount}`, "ambiguous"],
      [`<tr><td>817 <b>+20</b>${gap} гр`, "card"],
      ["<tr><td>817 <b>+20</b><span hidden>old", "card"],
      [`<tr><td>817 170${gap}`, "card"],
    ]) {
      const part = cutHose(skuFirst, cells);
      assert.deepEqual([part.pricing, part.rows], [pricing, []], cells);
      assert.deepEqual(againstWhole(part), [pricing, ["817", "verified"]], `a cell without its colour leaves the SKU of the whole card: ${cells}`);
    }
    for (const [cells, pricing] of [[`<tr><td>Синий</td><td>${charge}`, "variant"], [`<tr><td>Синий</td><td>${amount}</td`, "ambiguous"]]) {
      const part = cutHose(colorFirst, cells);
      assert.deepEqual([part.pricing, part.rows], [pricing, []], cells);
      assert.deepEqual(againstWhole(part), [pricing, ["817", "verified"]], `a SKU cell that was not closed disputes no SKU: ${cells}`);
    }
    for (const [headers, cells, pricing] of [
      [colorFirst, `<tr><td>Синий</td><td>${charge}</td>`, "variant"],
      [skuFirst, `<tr><td>${charge}</td><td>Синий</td>`, "variant"],
      [skuFirst, `<tr><td>${amount}</td><td>Синий</td></tr>`, "ambiguous"],
    ]) {
      const part = cutHose(headers, cells);
      assert.deepEqual([part.pricing, rows(part)], [pricing, [["Синий", null, true]]], cells);
      assert.deepEqual(againstWhole(part), [pricing, [null, "review"]], `beside its colour the cell takes the SKU out: ${cells}`);
    }
    assert.deepEqual(againstWhole(cutHose(skuFirst, `<tr><td>${charge}</td><td>Красный</td>`)), ["variant", ["817", "verified"]]);
  });

  test("dealer variants take the letters of a currency inside a code for a part of the code", () => {
    const plain = (sku) => sku.replace(/<[^>]+>/g, "");
    const codes = [
      "AQUAH2O-817", "817UAHtest", "aquah2o-817", "AqUaH2o-817", "817uAhX", "0817UAHX-01", "АГРН2-817", "817грнХ", "817Грнх", "UAH-817", "X-UAH-817", "00817-B",
      "AQ<b>UAH</b>2O-817", "<b>AQUA</b>H2O-817", "<span>AQ</span><i>ua</i><b>h2</b>O-817", "817<i>UAH</i>test", "<b>817U</b>AH<span>t</span>",
    ];
    const amounts = [
      ["817 грн170", "ambiguous"], ["817 170грн", "ambiguous"], ["817 UAH170", "ambiguous"], ["817 170UAH", "ambiguous"], ["817 Uah170", "ambiguous"], ["817 170 uAh", "ambiguous"],
      ["170грн", "ambiguous"], ["грн170", "ambiguous"], ["UAH170", "ambiguous"], ["170UAH", "ambiguous"], ["UAH2O-817", "ambiguous"],
      ["817 170$", "ambiguous"], ["817 $170", "ambiguous"], ["817 ₴170", "ambiguous"], ["817 170€", "ambiguous"], ["817 170$x", "ambiguous"], ["817 x€170", "ambiguous"],
      ["817 +20грн", "variant"], ["817 +UAH20", "variant"], ["817 -20UAH", "variant"], ["817 +20$", "variant"],
      ["817 <b>170</b><i>грн</i>", "ambiguous"], ["817 <i>UAH</i><b>170</b>", "ambiguous"], ["817 +<b>20</b>гр<i>н</i>", "variant"],
      ["<div>AQUA</div><div>UAH2</div>", "ambiguous"], ['AQUA<span title="UAH2">-817</span>', "ambiguous"],
    ];
    for (const headers of columnOrders) {
      for (const sku of codes) {
        const variants = orderedTable(headers, [["Синий", sku], ["Красный", "900"]]);
        assert.deepEqual([variants.status, variants.pricing], ["read", "card"], sku);
        assert.deepEqual(statuses(resolveVariants([variants], [blue, red])), [[plain(sku), "verified"], ["900", "verified"]], sku);
      }
      for (const [sku, pricing] of amounts.slice(0, -1)) {
        const variants = orderedTable(headers, [["Синий", sku], ["Красный", "900"]]);
        assert.deepEqual([variants.status, variants.pricing], ["read", pricing], sku);
        assert.deepEqual(statuses(resolveVariants([variants], [blue, red])), [[null, "review"], ["900", "verified"]], sku);
      }
    }
    const hinted = orderedTable(columnOrders[0], [["Синий", amounts.at(-1)[0]], ["Красный", "900"]]);
    assert.deepEqual([hinted.pricing, statuses(resolveVariants([hinted], [blue, red]))], ["ambiguous", [["AQUA-817", "verified"], ["900", "verified"]]], "a hint is no part of the SKU");

    const iconed = orderedTable(columnOrders[0], [["Синий", '817 +20 <img alt="грн">'], ["Красный", "900"]]);
    assert.deepEqual([iconed.pricing, statuses(resolveVariants([iconed], [blue, red]))], ["variant", [[null, "review"], ["900", "verified"]]], "a hint counts where it stands");

    assert.equal(skuTable(["Цвет", "Артикул", "Материал"], [["Синий", "817", "AQUAH2O"]]).pricing, "ambiguous", "outside the SKU column the letters are read as before");
    assert.equal(skuTable(["Цвет", "Артикул"], [["Синий AQUAH2O", "817"]]).pricing, "ambiguous");

    const [, skuFirst] = columnOrders;
    for (const cells of ["<tr><td>AQUAH2O-817</td>", "<tr><td>AQUAH2O-8", "<tr><td>817UAHte", "<tr><td>817<b>UAH</b>test</td><td>Син"]) {
      const part = cutHose(skuFirst, cells);
      assert.deepEqual([part.pricing, part.rows, againstWhole(part)], ["card", [], ["card", ["817", "verified"]]], cells);
    }
    const paired = cutHose(skuFirst, "<tr><td>AQUAH2O-817</td><td>Синий</td>");
    assert.deepEqual([paired.pricing, paired.rows], ["card", [{ optionId: null, name: "Синий", colorSku: "AQUAH2O-817" }]]);
    assert.deepEqual(againstWhole(paired), ["card", [null, "review"]], "another code beside the colour is a dispute about the SKU, not about the price");
    assert.deepEqual(againstWhole(cutHose(skuFirst, "<tr><td>817 170грн</td>")), ["ambiguous", ["817", "verified"]]);
    assert.deepEqual(againstWhole(cutHose(skuFirst, "<tr><td>817 UAH170")), ["ambiguous", ["817", "verified"]]);
  });

  test("dealer variants keep an amount that is not rendered apart from the letters of the code beside it", () => {
    const read = (headers, sku) => {
      const variants = orderedTable(headers, [["Синий", sku], ["Красный", "900"]]);
      return [variants.status, variants.pricing, statuses(resolveVariants([variants], [blue, red]))];
    };
    const gone = [
      (text) => `<span hidden>${text}</span>`,
      (text) => `<span style="display:none">${text}</span>`,
      (text) => `<span style="visibility:hidden">${text}</span>`,
      (text) => `<b hidden><i>${text}</i></b>`,
    ];
    const apart = [
      [(hide) => `${hide("+20 грн")}AB-817`, "AB-817", "variant"],
      [(hide) => `817-AB${hide("UAH170")}`, "817-AB", "ambiguous"],
      [(hide) => `${hide("170 грн")}AB-817`, "AB-817", "ambiguous"],
      [(hide) => `817-AB${hide("грн170")}`, "817-AB", "ambiguous"],
      [(hide) => `AB${hide("+20 uah")}cd-817`, "ABcd-817", "variant"],
      [(hide) => `<b>${hide("+20 грн")}AB</b>-817`, "AB-817", "variant"],
      [(hide) => `${hide("+20 <u>гр</u>н")}<i>AB</i>-817`, "AB-817", "variant"],
    ];
    // A currency that is not rendered beside the digits the cell shows makes an amount with them: no part of it is a code.
    const mixed = [(hide) => `170${hide("грн")}AB`, (hide) => `AB${hide("UAH")}170`];
    const doubtful = [
      ['<span style="display:none;display:inline">+20 грн</span>AB-817', "variant"],
      ['817-AB<span hidden style="display:inline">UAH170</span>', "ambiguous"],
      ['817-AB<span style="visibility:hidden">UAH170<b style="visibility:visible">x</b></span>', "ambiguous"],
    ];
    // Text across the inline tags a cell shows stays one code, and a fragment that names no amount takes no price out.
    const codes = [
      ["AQ<b>UAH</b>2O-817", "AQUAH2O-817"],
      ["817UAH<span>test</span>", "817UAHtest"],
      ["<span>817</span>UAH<i>te</i>st", "817UAHtest"],
      ["AB-<span hidden>old</span>817", "AB-817"],
      ["<span hidden>UAH</span>AB-817", "AB-817"],
      ["817-AB<span hidden>грн</span>", "817-AB"],
      ["AB-817<span hidden>20</span>", "AB-817"],
      ['AB<span style="display:none">+20</span>-817', "AB-817"],
    ];
    for (const headers of columnOrders) {
      for (const [cell, code, pricing] of apart) {
        for (const hide of gone) {
          const sku = cell(hide);
          assert.deepEqual(read(headers, sku), ["read", pricing, [[code, "verified"], ["900", "verified"]]], sku);
        }
      }
      for (const cell of mixed) {
        for (const hide of gone) {
          const sku = cell(hide);
          assert.deepEqual(read(headers, sku), ["read", "ambiguous", [[null, "review"], ["900", "verified"]]], sku);
        }
      }
      for (const [sku, pricing] of doubtful) {
        assert.deepEqual(read(headers, sku), ["read", pricing, [[null, "review"], ["900", "verified"]]], sku);
      }
      for (const [sku, code] of codes) {
        assert.deepEqual(read(headers, sku), ["read", "card", [[code, "verified"], ["900", "verified"]]], sku);
      }
    }

    const [, skuFirst] = columnOrders;
    const charge = "<span hidden>+20 грн</span>AB-817";
    const amount = "817-AB<span hidden>UAH170</span>";
    for (const [cells, pricing] of [
      [`<tr><td>${charge}</td>`, "variant"],
      [`<tr><td>${charge}`, "variant"],
      ["<tr><td><span hidden>+20 грн</span>AB-8", "variant"],
      [`<tr><td>${amount}</td>`, "ambiguous"],
      [`<tr><td>${amount}`, "ambiguous"],
      ["<tr><td>817-AB<span hidden>UAH170", "ambiguous"],
      ["<tr><td>817-AB<span hidden>UAH", "card"],
      ["<tr><td><span hidden>+20 гр", "card"],
      ["<tr><td>AQ<b>UAH</b>2O-817</td>", "card"],
    ]) {
      const part = cutHose(skuFirst, cells);
      assert.deepEqual([part.pricing, part.rows], [pricing, []], cells);
      assert.deepEqual(againstWhole(part), [pricing, ["817", "verified"]], `a cell without its colour leaves the SKU of the whole card: ${cells}`);
    }
    for (const [cells, pricing, code] of [[`<tr><td>${charge}</td><td>Синий</td>`, "variant", "AB-817"], [`<tr><td>${amount}</td><td>Синий</td></tr>`, "ambiguous", "817-AB"]]) {
      const part = cutHose(skuFirst, cells);
      assert.deepEqual([part.pricing, part.rows], [pricing, [{ optionId: null, name: "Синий", colorSku: code }]], cells);
      assert.deepEqual(againstWhole(part), [pricing, [null, "review"]], `beside its colour the other code disputes the SKU and the amount takes the price out: ${cells}`);
    }
    const same = cutHose(skuFirst, "<tr><td>817<span hidden>UAH170</span></td><td>Синий</td>");
    assert.deepEqual(againstWhole(same), ["ambiguous", ["817", "verified"]], "the same code beside its colour stays and the price is out");
  });

  test("dealer variants read a fragment that is not rendered as one piece whatever tags it holds", () => {
    const read = (headers, sku) => {
      const variants = orderedTable(headers, [["Синий", sku], ["Красный", "900"]]);
      return [variants.status, variants.pricing, statuses(resolveVariants([variants], [blue, red]))];
    };
    const inner = [
      (text) => `<b hidden>${text}</b>`,
      (text) => `<i style="display:none">${text}</i>`,
      (text) => `<span style="visibility:hidden">${text}</span>`,
      (text) => `<b hidden><i hidden>${text}</i></b>`,
      (text) => `<span style="display:none;display:inline">${text}</span>`,
      (text) => `<u>${text}</u>`,
    ];
    const whole = [
      [(nest) => `<span hidden>+20 г${nest("р")}н</span>AB-817`, "AB-817", "variant"],
      [(nest) => `817-AB<span hidden>U${nest("A")}H170</span>`, "817-AB", "ambiguous"],
      [(nest) => `<span style="display:none">170 ${nest("гр")}н</span>AB-817`, "AB-817", "ambiguous"],
      [(nest) => `817-AB<span style="visibility:hidden">гр${nest("н")}170</span>`, "817-AB", "ambiguous"],
      [(nest) => `AB<span hidden>+20 u${nest("a")}h</span>cd-817`, "ABcd-817", "variant"],
      [(nest) => `AB<span hidden>Доп${nest("ла")}та</span>cd-817`, "ABcd-817", "variant"],
    ];
    // An amount held by fragments side by side, or by a fragment and the text written beside it, is an amount as well.
    const beside = [
      ["<span hidden>170</span><span hidden>грн</span>AB-817", "AB-817", "ambiguous"],
      ['817-AB<span hidden>UAH</span><span style="display:none">170</span>', "817-AB", "ambiguous"],
      ["<span hidden>+20 г</span><b hidden>р</b><span hidden>н</span>AB-817", "AB-817", "variant"],
      ["AQ<span hidden>170 грн</span>UAH2O-817", "AQUAH2O-817", "ambiguous"],
      ["AQ<span hidden>+20 г<b hidden>р</b>н</span>UAH2O-817", "AQUAH2O-817", "variant"],
      ["817UAH<span hidden>доплата +20 грн</span>test", "817UAHtest", "variant"],
    ];
    // A currency and a number of which only one is rendered make an amount together: no part of it is a code.
    const mixed = [
      ["170<span hidden>грн</span>AB<span hidden></span>UAH2O", "ambiguous"],
      ["AQ<span hidden>old</span>UAH2O<span hidden>UAH</span>170", "ambiguous"],
      ["<span hidden>+20 </span>грн<span hidden>old</span> AB-817", "variant"],
    ];
    for (const headers of columnOrders) {
      for (const [cell, code, pricing] of whole) {
        for (const nest of inner) {
          const sku = cell(nest);
          assert.deepEqual(read(headers, sku), ["read", pricing, [[code, "verified"], ["900", "verified"]]], sku);
        }
      }
      for (const [sku, code, pricing] of beside) {
        assert.deepEqual(read(headers, sku), ["read", pricing, [[code, "verified"], ["900", "verified"]]], sku);
      }
      for (const [sku, pricing] of mixed) {
        assert.deepEqual(read(headers, sku), ["read", pricing, [[null, "review"], ["900", "verified"]]], sku);
      }
    }

    const [, skuFirst] = columnOrders;
    const charge = "<span hidden>+20 г<b hidden>р</b>н</span>AB-817";
    const amount = "817-AB<span hidden>U<i hidden>A</i>H170</span>";
    for (const [cells, pricing] of [
      [`<tr><td>${charge}</td>`, "variant"],
      [`<tr><td>${charge}`, "variant"],
      ["<tr><td><span hidden>+20 г<b hidden>р</b>н</span>AB-8", "variant"],
      [`<tr><td>${amount}</td>`, "ambiguous"],
      [`<tr><td>${amount}`, "ambiguous"],
      ["<tr><td>817-AB<span hidden>U<i hidden>A</i>H170", "ambiguous"],
      ["<tr><td>817-AB<span hidden>U<i hidden>A</i>H", "card"],
      ["<tr><td><span hidden>+20 г<b hidden>р", "card"],
    ]) {
      const part = cutHose(skuFirst, cells);
      assert.deepEqual([part.pricing, part.rows], [pricing, []], cells);
      assert.deepEqual(againstWhole(part), [pricing, ["817", "verified"]], `a cell without its colour leaves the SKU of the whole card: ${cells}`);
    }
    for (const [cells, pricing, code] of [[`<tr><td>${charge}</td><td>Синий</td>`, "variant", "AB-817"], [`<tr><td>${amount}</td><td>Синий</td></tr>`, "ambiguous", "817-AB"]]) {
      const part = cutHose(skuFirst, cells);
      assert.deepEqual([part.pricing, part.rows], [pricing, [{ optionId: null, name: "Синий", colorSku: code }]], cells);
      assert.deepEqual(againstWhole(part), [pricing, [null, "review"]], `beside its colour the other code disputes the SKU and the amount takes the price out: ${cells}`);
    }
  });

  test("dealer variants keep the card price where a fragment that is not rendered names no amount inside a code", () => {
    const read = (headers, sku) => {
      const variants = orderedTable(headers, [["Синий", sku], ["Красный", "900"]]);
      return [variants.status, variants.pricing, statuses(resolveVariants([variants], [blue, red]))];
    };
    const gone = [
      (text) => `<span hidden>${text}</span>`,
      (text) => `<span style="display:none">${text}</span>`,
      (text) => `<span style="visibility:hidden">${text}</span>`,
      (text) => `<b hidden><i>${text}</i></b>`,
      (text) => `<span hidden>${text}</span><i hidden>${text}</i>`,
    ];
    const codes = [
      [(hide) => `AQ${hide("")}UAH2O-817`, "AQUAH2O-817"],
      [(hide) => `AQ${hide("old")}UAH2O-817`, "AQUAH2O-817"],
      [(hide) => `817UAH${hide("old")}test`, "817UAHtest"],
      [(hide) => `817UAH${hide("")}test`, "817UAHtest"],
      [(hide) => `А${hide("old")}ГРН2-817`, "АГРН2-817"],
      [(hide) => `817грн${hide("")}Х`, "817грнХ"],
      [(hide) => `AQ${hide("x")}UAH2O${hide("y")}UAH3-817`, "AQUAH2OUAH3-817"],
      [(hide) => `<b>AQ</b>${hide("old")}<i>UAH</i>2O-817`, "AQUAH2O-817"],
      [(hide) => `AB${hide("old")}НАЦЕНКА-817`, "ABНАЦЕНКА-817"],
      [(hide) => `AB${hide("")}Цена5-817`, "ABЦена5-817"],
    ];
    for (const headers of columnOrders) {
      for (const [cell, code] of codes) {
        for (const hide of gone) {
          const sku = cell(hide);
          assert.deepEqual(read(headers, sku), ["read", "card", [[code, "verified"], ["900", "verified"]]], sku);
        }
      }
      // Fragments whose styles conflict name no amount either: the SKU alone asks for a check.
      for (const sku of ['AQ<span style="display:none;display:inline"></span>UAH2O-817', '817UAH<span hidden style="display:inline"></span>test']) {
        assert.deepEqual(read(headers, sku), ["read", "card", [[null, "review"], ["900", "verified"]]], sku);
      }
    }

    const [, skuFirst] = columnOrders;
    for (const cells of [
      "<tr><td>AQ<span hidden></span>UAH2O-817</td>",
      "<tr><td>AQ<span hidden>old</span>UAH2O-817",
      "<tr><td>AQ<span hidden>old</span>UAH2",
      '<tr><td>817UAH<span style="display:none">old</span>test</td><td>Син',
      "<tr><td>817UAH<span hidden>old</span>te",
    ]) {
      const part = cutHose(skuFirst, cells);
      assert.deepEqual([part.pricing, part.rows, againstWhole(part)], ["card", [], ["card", ["817", "verified"]]], cells);
    }
    const paired = cutHose(skuFirst, "<tr><td>AQ<span hidden>old</span>UAH2O-817</td><td>Синий</td>");
    assert.deepEqual([paired.pricing, paired.rows], ["card", [{ optionId: null, name: "Синий", colorSku: "AQUAH2O-817" }]]);
    assert.deepEqual(againstWhole(paired), ["card", [null, "review"]], "another code beside the colour is a dispute about the SKU, not about the price");
  });

  test("dealer variants keep an amount of a fragment that is not rendered apart from the letters of a fragment beside it", () => {
    const read = (headers, sku) => {
      const variants = orderedTable(headers, [["Синий", sku], ["Красный", "900"]]);
      return [variants.status, variants.pricing, statuses(resolveVariants([variants], [blue, red]))];
    };
    const gone = [
      (text) => `<span hidden>${text}</span>`,
      (text) => `<span style="display:none">${text}</span>`,
      (text) => `<span style="visibility:hidden">${text}</span>`,
      (text) => `<b hidden><i>${text}</i></b>`,
    ];
    const others = [
      (text) => `<i hidden>${text}</i>`,
      (text) => `<i style="display:none">${text}</i>`,
      (text) => `<u style="visibility:hidden"><b>${text}</b></u>`,
    ];
    const beside = [
      [(hide, other) => `${hide("+20 грн")}${other("old")}AB-817`, "AB-817", "variant"],
      [(hide, other) => `817-AB${other("old")}${hide("UAH170")}`, "817-AB", "ambiguous"],
      [(hide) => `${hide("+20 грн")}${hide("UAH170")}AB-817`, "AB-817", "ambiguous"],
      [(hide, other) => `${other("old")}${hide("UAH170")}AB-817`, "AB-817", "ambiguous"],
      [(hide, other) => `817-AB${hide("+20 грн")}${other("old")}`, "817-AB", "variant"],
      [(hide, other) => `${other("old")}${hide("+20 грн")}${other("more")}AB-817`, "AB-817", "variant"],
      [(hide, other) => `${hide("+20 <b>гр</b>н")}${other("old")}AB-817`, "AB-817", "variant"],
      [(hide, other) => `${hide("Доплата")}${other("old")}AB-817`, "AB-817", "variant"],
      [(hide, other) => `${other("old")}${hide("цена 5")}AB-817`, "AB-817", "ambiguous"],
      [(hide, other) => `AQ${other("old")}${hide("170 грн")}UAH2O-817`, "AQUAH2O-817", "ambiguous"],
    ];
    // A currency that is not rendered beside the digits the cell shows makes an amount with them: no part of it is a code.
    const joined = [(hide, other) => `170${hide("грн")}${other("old")}AB`, (hide, other) => `AB${other("old")}${hide("UAH")}170`];
    // Fragments side by side that name no amount leave the code and the card price as they are.
    const codes = [
      [(hide, other) => `AQ${hide("old")}${other("more")}UAH2O-817`, "AQUAH2O-817"],
      [(hide, other) => `817UAH${hide("old")}${other("more")}test`, "817UAHtest"],
      [(hide, other) => `AB${hide("old")}${other("more")}НАЦЕНКА-817`, "ABНАЦЕНКА-817"],
      [(hide, other) => `${hide("UAH")}${other("old")}AB-817`, "AB-817"],
      [(hide, other) => `817-AB${other("old")}${hide("грн")}`, "817-AB"],
      [(hide, other) => `AB-817${other("x")}${hide("20")}`, "AB-817"],
    ];
    for (const headers of columnOrders) {
      for (const hide of gone) {
        for (const other of others) {
          for (const [cell, code, pricing] of beside) {
            const sku = cell(hide, other);
            assert.deepEqual(read(headers, sku), ["read", pricing, [[code, "verified"], ["900", "verified"]]], sku);
          }
          for (const [cell, code] of codes) {
            const sku = cell(hide, other);
            assert.deepEqual(read(headers, sku), ["read", "card", [[code, "verified"], ["900", "verified"]]], sku);
          }
          for (const cell of joined) {
            const sku = cell(hide, other);
            assert.deepEqual(read(headers, sku), ["read", "ambiguous", [[null, "review"], ["900", "verified"]]], sku);
          }
        }
      }
      // A currency split between fragments side by side is still read as written.
      const split = "<span hidden>+20 г</span><b hidden>р</b><span hidden>н</span>AB-817";
      assert.deepEqual(read(headers, split), ["read", "variant", [["AB-817", "verified"], ["900", "verified"]]], split);
      // A code the cell shows mixed with an amount still asks for a check.
      const mixed = "<span hidden>+20 грн</span><i hidden>old</i>817 +20 грн";
      assert.deepEqual(read(headers, mixed), ["read", "variant", [[null, "review"], ["900", "verified"]]], mixed);
    }

    const [, skuFirst] = columnOrders;
    const charge = "<span hidden>+20 грн</span><i hidden>old</i>AB-817";
    const amount = "817-AB<i hidden>old</i><span hidden>UAH170</span>";
    const both = "<span hidden>+20 грн</span><span hidden>UAH170</span>AB-817";
    for (const [cells, pricing] of [
      [`<tr><td>${charge}</td>`, "variant"],
      [`<tr><td>${charge}`, "variant"],
      ["<tr><td><span hidden>+20 грн</span><i hidden>old</i>AB-8", "variant"],
      [`<tr><td>${amount}</td>`, "ambiguous"],
      [`<tr><td>${amount}`, "ambiguous"],
      ["<tr><td>817-AB<i hidden>old</i><span hidden>UAH170", "ambiguous"],
      [`<tr><td>${both}</td>`, "ambiguous"],
      [`<tr><td>${both}`, "ambiguous"],
      ["<tr><td>817-AB<i hidden>old</i><span hidden>UAH", "card"],
      ["<tr><td>AQ<span hidden>old</span><i hidden>more</i>UAH2O-817</td>", "card"],
    ]) {
      const part = cutHose(skuFirst, cells);
      assert.deepEqual([part.pricing, part.rows], [pricing, []], cells);
      assert.deepEqual(againstWhole(part), [pricing, ["817", "verified"]], `a cell without its colour leaves the SKU of the whole card: ${cells}`);
    }
    for (const [cells, pricing, code] of [
      [`<tr><td>${charge}</td><td>Синий</td>`, "variant", "AB-817"],
      [`<tr><td>${amount}</td><td>Синий</td></tr>`, "ambiguous", "817-AB"],
      [`<tr><td>${both}</td><td>Синий</td>`, "ambiguous", "AB-817"],
    ]) {
      const part = cutHose(skuFirst, cells);
      assert.deepEqual([part.pricing, part.rows], [pricing, [{ optionId: null, name: "Синий", colorSku: code }]], cells);
      assert.deepEqual(againstWhole(part), [pricing, [null, "review"]], `beside its colour the other code disputes the SKU and the amount takes the price out: ${cells}`);
    }
  });

  const readSku = (headers, sku) => {
    const variants = orderedTable(headers, [["Синий", sku], ["Красный", "900"]]);
    return [variants.status, variants.pricing, statuses(resolveVariants([variants], [blue, red]))];
  };
  const cutSku = (cells, headers = columnOrders[1]) => {
    const part = cutHose(headers, cells);
    return [part.pricing, part.rows.map((row) => row.colorSku), againstWhole(part)];
  };

  test("dealer variants keep an amount of a fragment that is not rendered apart from a fragment beside it inside another one", () => {
    const around = [
      (text) => `<span hidden>${text}</span>`,
      (text) => `<b style="display:none"><i>${text}</i></b>`,
      (text) => `<span style="visibility:hidden">${text}</span>`,
      (text) => `<span hidden><u hidden>${text}</u></span>`,
    ];
    const inside = [
      ["<span hidden>+20 грн</span><i hidden>old</i>", "variant"],
      ["<i hidden>old</i><span hidden>UAH170</span>", "ambiguous"],
      ['<i hidden>old</i><span style="display:none">+20 грн</span><i hidden>more</i>', "variant"],
      ["<span hidden>+20 грн</span><span hidden>UAH170</span>", "ambiguous"],
      ["<span hidden>Доплата</span><i hidden>old</i>", "variant"],
      ["<i hidden>old</i><span hidden>цена 5</span>", "ambiguous"],
    ];
    const plain = ["<span hidden>old</span><i hidden>more</i>", "<span hidden>UAH</span><i hidden>old</i>"];
    for (const headers of columnOrders) {
      for (const wrap of around) {
        for (const [fragments, pricing] of inside) {
          for (const [sku, code] of [[`${wrap(fragments)}AB-817`, "AB-817"], [`817-AB${wrap(fragments)}`, "817-AB"]]) {
            assert.deepEqual(readSku(headers, sku), ["read", pricing, [[code, "verified"], ["900", "verified"]]], sku);
          }
        }
        for (const fragments of plain) {
          for (const [sku, code] of [[`AQ${wrap(fragments)}UAH2O-817`, "AQUAH2O-817"], [`817UAH${wrap(fragments)}test`, "817UAHtest"]]) {
            assert.deepEqual(readSku(headers, sku), ["read", "card", [[code, "verified"], ["900", "verified"]]], sku);
          }
        }
      }
      const mixed = "<span hidden><span hidden>+20 грн</span><i hidden>old</i></span>817 +20 грн";
      assert.deepEqual(readSku(headers, mixed), ["read", "variant", [[null, "review"], ["900", "verified"]]], mixed);
    }

    const charge = "<span hidden><span hidden>+20 грн</span><i hidden>old</i></span>AB-817";
    const amount = "817-AB<span hidden><i hidden>old</i><span hidden>UAH170</span></span>";
    for (const [cells, pricing] of [
      [`<tr><td>${charge}</td>`, "variant"],
      [`<tr><td>${charge}`, "variant"],
      ["<tr><td><span hidden><span hidden>+20 грн</span><i hidden>ol", "variant"],
      [`<tr><td>${amount}</td>`, "ambiguous"],
      ["<tr><td>817-AB<span hidden><i hidden>old</i><span hidden>UAH170", "ambiguous"],
      ["<tr><td>817-AB<span hidden><i hidden>old</i><span hidden>UAH", "card"],
      ["<tr><td>AQ<span hidden><span hidden>old</span><i hidden>more</i></span>UAH2O-817</td>", "card"],
    ]) {
      assert.deepEqual(cutSku(cells), [pricing, [], [pricing, ["817", "verified"]]], cells);
    }
    assert.deepEqual(cutSku(`<tr><td>${charge}</td><td>Синий</td>`), ["variant", ["AB-817"], ["variant", [null, "review"]]]);
  });

  test("dealer variants read a currency, a surcharge or a price word split between fragments that are not rendered beside another word", () => {
    const split = [
      ["<span hidden>+20 г</span><i hidden>р</i><i hidden>н</i><i hidden>old</i>AB-817", "AB-817", "variant"],
      ['<i hidden>old</i><span hidden>+20 гр</span><b style="display:none">н</b>AB-817', "AB-817", "variant"],
      ["<span hidden><span hidden>+20 г</span><i hidden>рн</i><i hidden>old</i></span>AB-817", "AB-817", "variant"],
      ["<span hidden>+2</span><i hidden>0 грн</i><i hidden>old</i>AB-817", "AB-817", "variant"],
      ['817-AB<i hidden>old</i><span hidden>U</span><span style="visibility:hidden">AH170</span><i hidden>more</i>', "817-AB", "ambiguous"],
      ["817-AB<span hidden>170 u</span><i hidden>a</i><i hidden>h</i><i hidden>old</i>", "817-AB", "ambiguous"],
      ["<i hidden>old</i><span hidden>Доп</span><b hidden>ла</b><span hidden>та</span><i hidden>more</i>AB-817", "AB-817", "variant"],
      ["817-AB<i hidden>old</i><span hidden>на</span><span hidden>ценка</span>", "817-AB", "variant"],
      ["<span hidden>це</span><i hidden>на: 5</i><i hidden>old</i>AB-817", "AB-817", "ambiguous"],
    ];
    // A currency that is not rendered beside the digits the cell shows makes an amount with them: no part of it is a code.
    const mixed = "170<span hidden>г</span><i hidden>рн</i><i hidden>old</i>AB";
    // Letters that run on inside one fragment are one word, and no boundary makes an amount of a code the cell shows.
    const codes = [
      ["<span hidden>+20 г</span><i hidden>р</i><i hidden>нold</i>AB-817", "AB-817"],
      ["<span hidden>+20 грн<i hidden></i>old</span>AB-817", "AB-817"],
      ["<span hidden>до</span><i hidden>плат</i>AB-817", "AB-817"],
      ["AB<span hidden>г</span><i hidden>рн</i>-817", "AB-817"],
      ["<span hidden>UAH</span><i hidden>AH</i>170", "170"],
      ["AB<span hidden>old</span><i hidden>uah</i>-817", "AB-817"],
      ["AQ<span hidden>U</span><i hidden>AH</i>UAH2O-817", "AQUAH2O-817"],
      ["817UAH<span hidden>на</span><i hidden>ценк</i>test", "817UAHtest"],
      ["<i hidden>old</i>+50", "+50"],
      ["-817<span hidden>old</span><i hidden>more</i>", "-817"],
    ];
    for (const headers of columnOrders) {
      for (const [sku, code, pricing] of split) {
        assert.deepEqual(readSku(headers, sku), ["read", pricing, [[code, "verified"], ["900", "verified"]]], sku);
      }
      for (const [sku, code] of codes) {
        assert.deepEqual(readSku(headers, sku), ["read", "card", [[code, "verified"], ["900", "verified"]]], sku);
      }
      assert.deepEqual(readSku(headers, mixed), ["read", "ambiguous", firstUnchecked], mixed);
    }

    const charge = split[0][0];
    for (const [cells, pricing] of [
      [`<tr><td>${charge}</td>`, "variant"],
      [`<tr><td>${charge}`, "variant"],
      ["<tr><td><span hidden>+20 г</span><i hidden>р</i><i hidden>н</i><i hidden>ol", "variant"],
      [`<tr><td>${split[4][0]}</td>`, "ambiguous"],
      [`<tr><td>${split[6][0]}`, "variant"],
      ["<tr><td><span hidden>+20 г</span><i hidden>р</i><i hidden>old", "card"],
    ]) {
      assert.deepEqual(cutSku(cells), [pricing, [], [pricing, ["817", "verified"]]], cells);
    }
    assert.deepEqual(cutSku(`<tr><td>${charge}</td><td>Синий</td>`), ["variant", ["AB-817"], ["variant", [null, "review"]]]);
  });

  test("dealer variants read a signed amount whose fraction is split between fragments that are not rendered as one surcharge", () => {
    const charge = "<span hidden>+20,5</span><i hidden>0 грн</i>AB-817";
    const single = [
      [charge, "AB-817"],
      ["<span hidden>+20.5</span><i hidden>0 грн</i>AB-817", "AB-817"],
      ['817-AB<span hidden>\u221220,5</span><b style="display:none">0</b><i hidden>0 UAH</i>', "817-AB"],
      ["<span hidden><span hidden>+20,</span><i hidden>5</i><i hidden>0 ₴</i></span>AB-817", "AB-817"],
      ["<span hidden>+20,5</span><i hidden>0</i><i hidden>0 %</i>AB-817", "AB-817"],
    ];
    // A second amount beside it still leaves the price unclear, and digits that name no amount stay a part of no amount.
    const second = [
      ["<span hidden>+20,5</span><i hidden>0 грн</i><span hidden>170 грн</span>AB-817", "AB-817"],
      ["817-AB<span hidden>UAH170</span><i hidden>old</i><span hidden>+20,5</span><i hidden>0 грн</i>", "817-AB"],
    ];
    const codes = [
      ["<span hidden>20,5</span><i hidden>0</i>AB-817", "AB-817"],
      ["<span hidden>+20,5</span><i hidden>0 гр</i>AB-817", "AB-817"],
      ["<span hidden>+20,5</span><i hidden>0 грнold</i>AB-817", "AB-817"],
    ];
    for (const headers of columnOrders) {
      for (const [cells, pricing] of [[single, "variant"], [second, "ambiguous"], [codes, "card"]]) {
        for (const [sku, code] of cells) {
          assert.deepEqual(readSku(headers, sku), ["read", pricing, [[code, "verified"], ["900", "verified"]]], sku);
        }
      }
      const mixed = "<span hidden>+20,5</span><i hidden>0 грн</i>817 +20 грн";
      assert.deepEqual(readSku(headers, mixed), ["read", "variant", [[null, "review"], ["900", "verified"]]], mixed);
    }

    for (const [cells, pricing] of [
      [`<tr><td>${charge}</td>`, "variant"],
      [`<tr><td>${charge}`, "variant"],
      ["<tr><td><span hidden>+20,5</span><i hidden>0 грн", "variant"],
      [`<tr><td>${second[0][0]}`, "ambiguous"],
      ["<tr><td><span hidden>+20,5</span><i hidden>0 гр", "card"],
      ["<tr><td><span hidden>+20,5</span><i hidden>0", "card"],
    ]) {
      assert.deepEqual(cutSku(cells), [pricing, [], [pricing, ["817", "verified"]]], cells);
    }
    assert.deepEqual(cutSku(`<tr><td>${charge}</td><td>Синий</td>`), ["variant", ["AB-817"], ["variant", [null, "review"]]]);
  });

  test("dealer variants keep an amount a hint completes beside a surcharge of a fragment that is not rendered", () => {
    const beside = "<span hidden>+20 грн</span><i hidden>old</i>";
    const second = (hint) => `<span hidden>170 <img ${hint}="грн"></span>`;
    for (const headers of columnOrders) {
      for (const hint of ["alt", "title"]) {
        for (const [sku, code] of [
          [`${beside}${second(hint)}AB-817`, "AB-817"],
          [`817-AB${second(hint)}${beside}`, "817-AB"],
          [`<span hidden>${beside}${second(hint)}</span>AB-817`, "AB-817"],
        ]) {
          assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", [[code, "verified"], ["900", "verified"]]], sku);
        }
        // One surcharge that a fragment and a hint hold between them is no second amount.
        for (const sku of [`<span hidden>+20 <img ${hint}="грн"></span><i hidden>old</i>AB-817`, `${beside}<span hidden>old <img ${hint}="more"></span>AB-817`]) {
          assert.deepEqual(readSku(headers, sku), ["read", "variant", [["AB-817", "verified"], ["900", "verified"]]], sku);
        }
        // A hint inside a surcharge the cell shows splits no amount off it.
        const shown = `${beside}817 +<b ${hint}="more">20 грн</b>`;
        assert.deepEqual(readSku(headers, shown), ["read", "variant", [[null, "review"], ["900", "verified"]]], shown);
      }
    }

    const cell = `${beside}${second("alt")}AB-817`;
    for (const cells of [`<tr><td>${cell}</td>`, `<tr><td>${cell}`, `<tr><td>${beside}<span hidden>170 <img title="грн">`]) {
      assert.deepEqual(cutSku(cells), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], cells);
    }
    assert.deepEqual(cutSku(`<tr><td>${beside}<span hidden>170 `), ["variant", [], ["variant", ["817", "verified"]]]);
    assert.deepEqual(cutSku(`<tr><td>${cell}</td><td>Синий</td>`), ["ambiguous", ["AB-817"], ["ambiguous", [null, "review"]]]);
  });

  test("dealer variants keep a signed amount whole across a hint that names no part of it and read an amount a hint completes beside any surcharge", () => {
    const code = '<b title="SKU">AB-817</b>';
    const hidden = "<span hidden>+20 грн</span>";
    for (const headers of columnOrders) {
      for (const hint of ["alt", "title"]) {
        const charge = `<span hidden>+<b ${hint}="x">20 грн</b></span>`;
        const second = `<span hidden>170 <img ${hint}="грн"></span>`;
        for (const sku of [
          `${charge}${code}`,
          `<span hidden>+20<b ${hint}="Dark-blue">,50 грн</b></span>${code}`,
          `<span hidden>+20,5</span><i hidden><b ${hint}="x">0 грн</b></i>${code}`,
          `<span hidden>+<b ${hint}="x">20 <img ${hint}="грн"></b></span>${code}`,
        ]) {
          assert.deepEqual(readSku(headers, sku), ["read", "variant", [["AB-817", "verified"], ["900", "verified"]]], sku);
        }
        // Another amount, also one a hint completes or names, leaves the price unclear whatever stands between the two.
        for (const [sku, plain] of [
          [`${hidden}${second}AB-817`, "AB-817"],
          [`817-AB${second}<i hidden>old</i>${hidden}`, "817-AB"],
          [`${charge}${second}${code}`, "AB-817"],
          [`${charge}<i hidden>old</i><span hidden>UAH170</span>${code}`, "AB-817"],
          [`<span hidden>+<b ${hint}="Цена">20 грн</b></span>${code}`, "AB-817"],
        ]) {
          assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", [[plain, "verified"], ["900", "verified"]]], sku);
        }
        const shown = `817 +20 грн${second}`;
        assert.deepEqual(readSku(headers, shown), ["read", "ambiguous", [[null, "review"], ["900", "verified"]]], shown);
        // A hint that names no part of an amount makes none: the code and the card price stay.
        for (const [sku, plain] of [[code, "AB-817"], [`AB<i ${hint}="x">-817</i>`, "AB-817"], [`+50<img ${hint}="x">`, "+50"], [`<span hidden>+20 <img ${hint}="гр"></span>AB-817`, "AB-817"]]) {
          assert.deepEqual(readSku(headers, sku), ["read", "card", [[plain, "verified"], ["900", "verified"]]], sku);
        }
      }
    }

    const charge = '<span hidden>+<b title="x">20 грн</b></span>';
    const second = '<span hidden>170 <img alt="грн"></span>';
    for (const [cells, pricing] of [
      [`<tr><td>${charge}${code}</td>`, "variant"],
      [`<tr><td>${charge}${code}`, "variant"],
      [`<tr><td>${charge}<b title="SKU">AB-8`, "variant"],
      [`<tr><td>${charge}${second}${code}</td>`, "ambiguous"],
      [`<tr><td>${hidden}${second}AB-817`, "ambiguous"],
      [`<tr><td>${hidden}<span hidden>170 <img alt="грн">`, "ambiguous"],
      [`<tr><td>${hidden}<span hidden>170 `, "variant"],
      ['<tr><td><span hidden>+<b title="x">20 гр', "card"],
    ]) {
      assert.deepEqual(cutSku(cells), [pricing, [], [pricing, ["817", "verified"]]], cells);
    }
    assert.deepEqual(cutSku(`<tr><td>${charge}${code}</td><td>Синий</td>`), ["variant", ["AB-817"], ["variant", [null, "review"]]]);
    assert.deepEqual(cutSku(`<tr><td>${hidden}${second}AB-817</td><td>Синий</td>`), ["ambiguous", ["AB-817"], ["ambiguous", [null, "review"]]]);
  });

  test("dealer variants take a number in a name a hint gives for a part of the name and keep the signed amount around it one surcharge", () => {
    const code = '<b title="SKU">AB-817</b>';
    const names = ["Blue 150", "RAL 9005", "X-5", "Go+ 2", "150 Blue", "RAL9005", "Aquah 150", "Blue 50%"];
    for (const headers of columnOrders) {
      for (const hint of ["alt", "title"]) {
        for (const name of names) {
          const charge = `<span hidden>+<b ${hint}="${name}">20 грн</b></span>`;
          for (const [sku, plain] of [
            [`817${charge}`, "817"],
            [`<span hidden>+2<b ${hint}="${name}">0,50 грн</b></span>${code}`, "AB-817"],
            [`<span hidden>\u221220,<b ${hint}="${name}">50 UAH</b></span>${code}`, "AB-817"],
            [`<span hidden>+20 <b ${hint}="${name}">₴</b></span>${code}`, "AB-817"],
          ]) {
            assert.deepEqual(readSku(headers, sku), ["read", "variant", [[plain, "verified"], ["900", "verified"]]], sku);
          }
          // Another amount beside the name still leaves the price unclear.
          for (const [sku, plain] of [
            [`817${charge}<span hidden>UAH170</span>`, "817"],
            [`<span hidden>+<b ${hint}="${name}">20 грн</b> 170 <img ${hint}="грн"></span>${code}`, "AB-817"],
          ]) {
            assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", [[plain, "verified"], ["900", "verified"]]], sku);
          }
          const shown = `817 +<b ${hint}="${name}">20 грн</b>`;
          assert.deepEqual(readSku(headers, shown), ["read", "variant", [[null, "review"], ["900", "verified"]]], shown);
          const named = `<b ${hint}="${name}">AB-817</b>`;
          assert.deepEqual(readSku(headers, named), ["read", "card", [["AB-817", "verified"], ["900", "verified"]]], named);
        }
        // A hint that holds an amount, or a number or a currency with no name around it, still gives a second amount.
        for (const sku of [
          `817<span hidden>+<b ${hint}="170 грн">20 грн</b></span>`,
          `817<span hidden>+<b ${hint}="Blue 170 грн">20 грн</b></span>`,
          `817<span hidden>+20 грн</span><span hidden><img ${hint}="170"> грн</span>`,
          `817<span hidden>+20 грн</span><span hidden>170 <img ${hint}="грн"></span>`,
        ]) {
          assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", [["817", "verified"], ["900", "verified"]]], sku);
        }
      }
    }

    const charge = '<span hidden>+<b title="Blue 150">20 грн</b></span>';
    for (const [cells, pricing] of [
      [`<tr><td>${charge}${code}</td>`, "variant"],
      [`<tr><td>${charge}${code}`, "variant"],
      [`<tr><td>817${charge}`, "variant"],
      ['<tr><td><span hidden>+<b alt="RAL 9005">20 грн', "variant"],
      [`<tr><td>${charge}<span hidden>UAH170</span>${code}</td>`, "ambiguous"],
      ['<tr><td><span hidden>+<b title="Blue 150">20 гр', "card"],
    ]) {
      assert.deepEqual(cutSku(cells), [pricing, [], [pricing, ["817", "verified"]]], cells);
    }
    assert.deepEqual(cutSku(`<tr><td>${charge}${code}</td><td>Синий</td>`), ["variant", ["AB-817"], ["variant", [null, "review"]]]);
  });

  const recommendedLabels = ["РРЦ: 170", "РРЦ 170", "ррц:170", "Р Р Ц 170", "р р ц : 170", "Р\u200bР\u200bЦ:170", "Ррц:\u200b 170"];

  test("dealer variants take the recommended price label in a hint for a price term so its number is an amount", () => {
    const labels = recommendedLabels;
    const extra = "<span hidden>+20 грн</span>";
    for (const hint of ["alt", "title"]) {
      for (const label of labels) {
        const cell = `817<span hidden>(<img ${hint}="${label}"> грн)</span>`;
        for (const headers of columnOrders) {
          for (const sku of [cell, `${cell}${extra}`, `${extra}${cell}`, `817<span hidden><b ${hint}="${label}"></b>грн</span>`]) {
            assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", [["817", "verified"], ["900", "verified"]]], sku);
          }
        }
        for (const cells of [`<tr><td>${cell}</td>`, `<tr><td>${cell}`, `<tr><td>${cell}${extra}</td>`, `<tr><td>${cell}${extra}`]) {
          assert.deepEqual(cutSku(cells), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], cells);
        }
      }
      // A name with a number and a code with nothing beside it stay what they were.
      for (const headers of columnOrders) {
        const named = `817<span hidden>(<img ${hint}="Blue 150">)</span>`;
        assert.deepEqual(readSku(headers, named), ["read", "card", [["817", "verified"], ["900", "verified"]]], named);
        assert.deepEqual(readSku(headers, `${named}${extra}`), ["read", "variant", [["817", "verified"], ["900", "verified"]]], named);
        assert.deepEqual(readSku(headers, "817"), ["read", "card", [["817", "verified"], ["900", "verified"]]]);
      }
      assert.deepEqual(cutSku(`<tr><td>817<span hidden>(<img ${hint}="Blue 150">)</span></td>`), ["card", [], ["card", ["817", "verified"]]]);
    }
  });

  test("dealer variants take the recommended price label for a price term on a cut copy whose colour comes first", () => {
    const [colorFirst] = columnOrders;
    const extra = "<span hidden>+20 грн</span>";
    for (const hint of ["alt", "title"]) {
      for (const label of recommendedLabels) {
        const cell = `817<span hidden>(<img ${hint}="${label}"> грн)</span>`;
        for (const sku of [cell, `${cell}${extra}`, `${extra}${cell}`, `817<span hidden><b ${hint}="${label}"></b>грн</span>`]) {
          // A SKU cell that was not closed gives no row, a closed one gives the row with its SKU.
          for (const [end, codes] of [["", []], ["</td>", ["817"]], ["</td></tr>", ["817"]]]) {
            const cells = `<tr><td>Синий</td><td>${sku}${end}`;
            assert.deepEqual(cutSku(cells, colorFirst), ["ambiguous", codes, ["ambiguous", ["817", "verified"]]], cells);
          }
        }
      }
      const named = `<tr><td>Синий</td><td>817<span hidden>(<img ${hint}="Blue 150">)</span>`;
      assert.deepEqual(cutSku(named, colorFirst), ["card", [], ["card", ["817", "verified"]]], named);
      assert.deepEqual(cutSku(`${named}</td>`, colorFirst), ["card", ["817"], ["card", ["817", "verified"]]], named);
      assert.deepEqual(cutSku(`${named}<span hidden>+20 грн</span></td>`, colorFirst), ["variant", ["817"], ["variant", ["817", "verified"]]], named);
    }
    assert.deepEqual(cutSku("<tr><td>Синий</td><td>817</td>", colorFirst), ["card", ["817"], ["card", ["817", "verified"]]]);
  });

  test("dealer variants name a colour by what its cell shows and send the name of another colour it does not show to review", () => {
    const [plain, metallic, green] = [{ name: "Blue", id: "7" }, { name: "Blue Metallic", id: "8" }, { name: "Green", id: "9" }];
    const options = [plain, metallic, green];
    const read = (cell, rest = [["Green", "G"]]) => {
      const table = skuTable(["Вид", "Артикул"], [[cell, "0817"], ...rest]);
      assert.equal(table.status, "read", cell);
      return table;
    };
    const resolved = (cell, listed = options, rest) => byName(resolveVariants([read(cell, rest)], listed));
    const disputed = [["Blue", "7", null, "review"], ["Blue Metallic", "8", null, "review"], ["Green", "9", "G", "verified"]];
    const shownBlue = [["Blue", "7", "0817", "verified"], ["Blue Metallic", "8", null, "missing"], ["Green", "9", "G", "verified"]];
    const shownMetallic = [["Blue", "7", null, "missing"], ["Blue Metallic", "8", "0817", "verified"], ["Green", "9", "G", "verified"]];

    const notRendered = [
      "Blue<span hidden> Metallic</span>",
      'Blue<span style="display:none"> Metallic</span>',
      "Blue<template> Metallic</template>",
      'Blue<span style="visibility:hidden"> Metallic</span>',
      "<b>Blue</b><div hidden><i> Metallic</i></div>",
      "Blue<span hidden><b> Meta</b></span><template>llic</template>",
    ];
    for (const cell of notRendered) {
      assert.deepEqual(read(cell).rows[0], { optionId: null, name: "Blue", colorSku: "0817", inertNames: ["Blue Metallic"] }, cell);
      assert.deepEqual(resolved(cell), disputed, cell);
      assert.deepEqual(resolved(`${optionSwitch("7")} ${cell}`), disputed, `with the ID of the option: ${cell}`);
      assert.deepEqual(resolved(`${optionSwitch("8")} ${cell}`), disputed, `with the ID of the other option: ${cell}`);
      assert.deepEqual(
        resolved(cell, [plain, green], [["Blue Metallic", "M-1"], ["Green", "G"]]),
        [["Blue", "7", null, "review"], ["Blue Metallic", null, null, "review"], ["Green", "9", "G", "verified"]],
        `the other colour is known by its own row: ${cell}`
      );
      assert.deepEqual(
        resolved(cell, [plain, green]),
        [["Blue", "7", "0817", "verified"], ["Green", "9", "G", "verified"]],
        `text that is not rendered names no colour of its own: ${cell}`
      );
    }

    const doubtful = [
      'Blue<span style="display:none;display:inline"> Metallic</span>',
      'Blue<span hidden style="display:inline"> Metallic</span>',
      'Blue<span style="visibility:hidden;visibility:visible"> Metallic</span>',
    ];
    for (const cell of doubtful) {
      assert.deepEqual(read(cell).rows[0], { optionId: null, name: "", colorSku: "0817", ambiguousNames: ["Blue", "Blue Metallic"] }, cell);
      assert.deepEqual(resolved(cell), disputed, cell);
      assert.deepEqual(resolved(cell, [plain, green]), [["Blue", "7", null, "review"], ["Green", "9", "G", "verified"]], cell);
    }

    for (const cell of ['<span title="Blue Metallic">Blue</span>', 'Blue<img src="/image/swatch.webp" alt="Blue Metallic">', 'Blue<img hidden alt="Blue Metallic">']) {
      assert.deepEqual(resolved(cell), disputed, cell);
    }

    const unrelated = [
      "Blue<span hidden>new</span>",
      "Blue<template><b>x</b></template>",
      '<span style="display:none">old </span>Blue',
      'Blue<span style="display:none"> (уточнюйте)</span><input type="hidden" name="row" value="3">',
      "Bl<span hidden>ack</span>ue",
    ];
    for (const cell of unrelated) {
      assert.equal(read(cell).rows[0].name, "Blue", cell);
      assert.deepEqual(resolved(cell), shownBlue, cell);
      assert.deepEqual(resolved(`${optionSwitch("7")} ${cell}`), shownBlue, `with the ID of the option: ${cell}`);
    }

    for (const cell of ["Blue Metallic", "<b>Blue</b> <i>Metallic</i>", "Blue <span hidden>Dark </span>Metallic", '<img src="/image/swatch.webp" alt="Blue Metallic">']) {
      assert.deepEqual(resolved(cell), shownMetallic, cell);
    }
    assert.deepEqual(resolved('<span title="Blue"><img src="/image/swatch.webp" alt="blue"></span><span hidden>Blue</span>'), shownBlue);
    assert.deepEqual(read("Blue").rows[0], { optionId: null, name: "Blue", colorSku: "0817" }, "a cell that shows all it holds carries no other name");

    const emptyRow = skuTable(["Вид", "Артикул"], [["Blue", "0817"], ["<span hidden>Blue Metallic</span>", "<template>818</template>"], ["Green", "G"]]);
    assert.deepEqual(emptyRow.rows.map((row) => row.name), ["Blue", "Green"], "a row that shows nothing is no row");
    assert.deepEqual(byName(resolveVariants([emptyRow], options)), shownBlue);
    const unnamed = skuTable(["Вид", "Артикул"], [["Blue", "0817"], ["<span hidden>Blue Metallic</span>", "818"]]);
    assert.equal(unnamed.status, "unreadable", "a SKU beside a name that is not shown belongs to no colour");
  });

  test("dealer variants take a number after the recommended price label for an amount wherever the cell shows it", () => {
    const visible = ["817 РРЦ: 170", "РРЦ 170", "817 <b>Р</b>РЦ: <i>170</i>", "817 Р Р Ц : 170", "<div>817</div><div>ррц:170</div>", "817 РРЦ: 170 грн", "817 (РРЦ 1 170,50)"];
    for (const headers of columnOrders) {
      for (const sku of visible) {
        assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", [[null, "review"], ["900", "verified"]]], sku);
        assert.deepEqual(readSku(headers, `${sku} +20 грн`), ["read", "ambiguous", [[null, "review"], ["900", "verified"]]], `a surcharge beside another amount: ${sku}`);
      }
      assert.deepEqual(readSku(headers, "817 +20 грн РРЦ: 170"), ["read", "ambiguous", [[null, "review"], ["900", "verified"]]]);
      assert.deepEqual(readSku(headers, "817 +20 грн"), ["read", "variant", [[null, "review"], ["900", "verified"]]], "one signed amount stays a surcharge");
      for (const sku of ["817<span hidden>РРЦ: 170</span>", "817<template> ррц 170</template>", '<span style="display:none">Р<b>Р</b>Ц:170</span>817']) {
        assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", [["817", "verified"], ["900", "verified"]]], `an amount that is not rendered leaves the code it stands beside: ${sku}`);
      }
      for (const sku of ["817", "0817", "RRC-170", "AB-817", "PPC 170", "817 РРЦ", "АРРЦ 170", "817-РРЦА 5", '<span title="Blue 150">817</span>']) {
        const expected = sku.includes("title") ? "817" : sku;
        assert.deepEqual(readSku(headers, sku), ["read", "card", [[expected, "verified"], ["900", "verified"]]], sku);
      }
    }
    for (const sku of visible) {
      assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>${sku}`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}</td>`, columnOrders[0]), ["ambiguous", [null], ["ambiguous", [null, "review"]]], sku);
    }

    const note = (markup) => skuTable(["Цвет", "Артикул", "Примітка"], [["Синий", "817", markup], ["Красный", "900", ""]]);
    const loose = (markup) => readTable(`<div class="options-category">${optionRadio(2300, 5126, "Blue")} ${markup}</div>`);
    for (const markup of ["РРЦ: 170", "<b>Р</b>РЦ <i>170</i>", "ррц:170", "+20 грн, РРЦ: 170"]) {
      assert.deepEqual([note(markup).status, note(markup).pricing], ["read", "ambiguous"], markup);
      assert.deepEqual(statuses(resolveVariants([note(markup)], [blue, red])), [["817", "verified"], ["900", "verified"]], markup);
      assert.equal(loose(markup).pricing, "ambiguous", markup);
    }
    for (const markup of ["РРЦ", "RRC 170", "без РРЦ", "RAL 9005"]) {
      assert.equal(note(markup).pricing, "card", markup);
      assert.equal(loose(markup).pricing, "card", markup);
    }
  });

  test("dealer variants read an amount outside the SKU column as it shows across fragments that are not rendered", () => {
    const note = (markup) => skuTable(["Цвет", "Артикул", "Примітка"], [["Синий", "817", markup], ["Красный", "900", ""]]);
    const loose = (markup) => readTable(`<div class="options-category">${optionRadio(2300, 5126, "Blue")} ${markup}</div>`);
    for (const [markup, pricing] of [
      ["170 грн", "ambiguous"],
      ["170<span hidden>x</span> грн", "ambiguous"],
      ['170<span style="display:none">x</span> грн', "ambiguous"],
      ["170<template>x</template> грн", "ambiguous"],
      ['170<span style="visibility:hidden">x</span>&nbsp;₴', "ambiguous"],
      ["1<span hidden>9</span>70 <template>y</template>грн", "ambiguous"],
      ['170<span style="display:none;display:inline">x</span> грн', "ambiguous"],
      ["грн<span hidden>x</span> 170", "ambiguous"],
      ["+20<span hidden>x</span> грн", "variant"],
      ['+<template>x</template>20 <span style="display:none">y</span>₴', "variant"],
      ["<span hidden>170 грн</span>", "ambiguous"],
      ["RAL<span hidden>x</span> 9005", "card"],
      ["Blue<span hidden> 150</span>", "card"],
      ["X-5<template>y</template>", "card"],
      ["<span hidden>x</span>грн", "card"],
      ["силикон<span hidden>170</span>", "card"],
    ]) {
      const table = note(markup);
      assert.deepEqual([table.status, table.pricing], ["read", pricing], markup);
      assert.deepEqual(statuses(resolveVariants([table], [blue, red])), [["817", "verified"], ["900", "verified"]], markup);
      assert.deepEqual([loose(markup).status, loose(markup).pricing], ["absent", pricing], markup);
    }
    assert.equal(note("170<span hidden>x</span>").pricing, "ambiguous", "a number that shows alone under no known column is an amount");
    assert.equal(note("170x").pricing, "card");

    const plain = variantTable(["Цвет", "Артикул"], [["Синий", "150"]]);
    const beside = (markup) => readTable(`<div class="options-category">${plain}${markup}</div>`);
    assert.deepEqual([beside("<span hidden>x</span> грн").status, beside("<span hidden>x</span> грн").pricing], ["read", "card"], "the SKU of a table read apart is no amount beside the block");
    assert.equal(beside(" 150<span hidden>x</span> грн").pricing, "ambiguous");
    assert.equal(skuTable(["Цвет", "Артикул"], [["Синий", "150<span hidden>x</span>"], ["Красный", "+50"]]).pricing, "card");
    assert.deepEqual(readSku(columnOrders[0], "150<span hidden>x</span>"), ["read", "card", [["150", "verified"], ["900", "verified"]]]);
  });

  const unseen = (inner) => `<span style="visibility:hidden">${inner}</span>`;
  const seenAgain = (inner) => `<span style="visibility:visible">${inner}</span>`;

  test("dealer variants name a colour by the part of a hidden fragment that a descendant shows again", () => {
    const [plain, metallic, green] = [{ name: "Blue", id: "7" }, { name: "Blue Metallic", id: "8" }, { name: "Green", id: "9" }];
    const options = [plain, metallic, green];
    const read = (cell) => {
      const table = skuTable(["Вид", "Артикул"], [[cell, "0817"], ["Green", "G"]]);
      assert.equal(table.status, "read", cell);
      return table;
    };
    const resolved = (cell, listed = options) => byName(resolveVariants([read(cell)], listed));
    const disputed = [["Blue", "7", null, "review"], ["Blue Metallic", "8", null, "review"], ["Green", "9", "G", "verified"]];

    const showsBlue = [
      unseen(`${seenAgain("Blue")} Metallic`),
      unseen(`<b>${seenAgain("Blue")}</b><i> Metallic</i>`),
      unseen(`<span style="color:red">${seenAgain("Bl")}${seenAgain("ue")}</span> Metallic`),
      `${seenAgain("Blue")}${unseen(` Meta${unseen("llic")}`)}`,
      // Nothing under a fragment that never renders is shown again.
      `Blue${unseen(`<template>${seenAgain(" Metallic")}</template>`)}`,
      `Blue${unseen(`<span style="display:none">${seenAgain(" Metallic")}</span>`)}`,
      `Blue${unseen(`<span hidden><b>${seenAgain(" Metallic")}</b></span>`)}`,
    ];
    for (const cell of showsBlue) {
      assert.deepEqual(read(cell).rows[0], { optionId: null, name: "Blue", colorSku: "0817", inertNames: ["Blue Metallic"] }, cell);
      assert.deepEqual(resolved(cell), disputed, cell);
      assert.deepEqual(resolved(`${optionSwitch("8")} ${cell}`), disputed, `with the ID of the other option: ${cell}`);
      assert.deepEqual(resolved(cell, [plain, green]), [["Blue", "7", "0817", "verified"], ["Green", "9", "G", "verified"]], cell);
    }

    const showsMetallic = unseen(`Blue ${seenAgain("Metallic")}`);
    assert.deepEqual(read(showsMetallic).rows[0], { optionId: null, name: "Metallic", colorSku: "0817", inertNames: ["Blue Metallic"] });
    assert.deepEqual(resolved(showsMetallic), [["Blue", "7", null, "missing"], ["Blue Metallic", "8", null, "review"], ["Green", "9", "G", "verified"]]);

    // A style that may or may not show the rest again leaves both names in doubt.
    for (const cell of [`Blue${unseen('<span style="visibility:hidden;visibility:visible"> Metallic</span>')}`, `Blue${unseen('<span style="visibility:inherit"> Metallic</span>')}`]) {
      assert.deepEqual(read(cell).rows[0], { optionId: null, name: "", colorSku: "0817", ambiguousNames: ["Blue", "Blue Metallic"] }, cell);
      assert.deepEqual(resolved(cell), disputed, cell);
    }

    const whole = [["Blue", "7", null, "missing"], ["Blue Metallic", "8", "0817", "verified"], ["Green", "9", "G", "verified"]];
    for (const cell of [unseen(seenAgain("Blue Metallic")), unseen(`${seenAgain("Blue ")}<b>${seenAgain("Metallic")}</b>`), seenAgain(`Blue ${seenAgain("Metallic")}`)]) {
      assert.deepEqual(read(cell).rows[0], { optionId: null, name: "Blue Metallic", colorSku: "0817" }, cell);
      assert.deepEqual(resolved(cell), whole, cell);
    }
    assert.deepEqual(resolved(unseen(seenAgain("Blue"))), [["Blue", "7", "0817", "verified"], ["Blue Metallic", "8", null, "missing"], ["Green", "9", "G", "verified"]]);
  });

  test("dealer variants read two words in a colour name whose parts stand in blocks of their own", () => {
    const options = [{ name: "Blue Metallic", id: "7" }, { name: "BlueMetallic", id: "8" }];
    const read = (cell) => {
      const table = skuTable(["Вид", "Артикул"], [[cell, "0817"]]);
      assert.equal(table.status, "read", cell);
      return table;
    };
    const resolved = (cell) => byName(resolveVariants([read(cell)], options));

    for (const cell of ["Blue Metallic", "Blue<br>Metallic", "Blue<br/>Metallic", "<div>Blue</div><div>Metallic</div>", "<p>Blue</p>Metallic", "Blue <b>Metallic</b>", "Blue<br>Metallic<span hidden>x</span>"]) {
      assert.equal(read(cell).rows[0].name, "Blue Metallic", cell);
      assert.deepEqual(resolved(cell), [["Blue Metallic", "7", "0817", "verified"], ["BlueMetallic", "8", null, "missing"]], cell);
    }
    for (const cell of ["BlueMetallic", "Blue<span>Metallic</span>", "<b>Blue</b><i>Metallic</i>", "Blue<wbr>Metallic", "Blue<span hidden>x</span>Metallic"]) {
      assert.equal(read(cell).rows[0].name, "BlueMetallic", cell);
      assert.deepEqual(resolved(cell), [["Blue Metallic", "7", null, "missing"], ["BlueMetallic", "8", "0817", "verified"]], cell);
    }
    for (const cell of ["Blue<br>Metallic", "<div>Blue</div><div>Metallic</div>", "Blue<span>Metallic</span>"]) {
      assert.equal("inertNames" in read(cell).rows[0], false, `a cell that shows all it holds carries no other name: ${cell}`);
    }
    // Two real names in one row still dispute both colours.
    for (const cell of ['<span title="BlueMetallic">Blue<br>Metallic</span>', 'Blue<span>Metallic</span><img src="/image/swatch.webp" alt="Blue Metallic">']) {
      assert.deepEqual(resolved(cell), [["Blue Metallic", "7", null, "review"], ["BlueMetallic", "8", null, "review"]], cell);
    }
  });

  test("dealer variants keep the SKU of a row whose option ID is named again only by a name the row does not show", () => {
    const table = (cell) => skuTable(["Вид", "Артикул"], [[cell, "00817-B"], ["Красный", "950"]]);
    const switched = (name, id = "8081") => `${optionSwitch(id)}${name}`;
    const sameName = ["<span hidden>Синий</span>", "<template>Синий</template>", '<span style="display:none">Синий</span>', '<span style="visibility:hidden"> синий </span>'];

    assert.deepEqual(statuses(resolveVariants([table(switched(""))], [blue, red])), [["00817-B", "verified"], ["950", "verified"]]);
    for (const name of sameName) {
      const read = table(switched(name));
      assert.deepEqual(read.rows[0], { optionId: "8081", name: "", colorSku: "00817-B", inertNames: [name.includes("синий") ? "синий" : "Синий"] }, name);
      assert.deepEqual(statuses(resolveVariants([read], [blue, red])), [["00817-B", "verified"], ["950", "verified"]], name);
      // The name of another colour the card knows still disputes the row, with or without the ID of that colour.
      assert.deepEqual(statuses(resolveVariants([table(switched(name, "8082"))], [blue, red])), [[null, "review"], [null, "review"]], name);
      // A name the row does not show stands in for no ID the options share: alone it gives no colour a code.
      assert.deepEqual(statuses(resolveVariants([read], ["Синий", "Красный"])), [[null, "review"], ["950", "verified"]], name);
      assert.equal(table(name).status, "unreadable", name);
    }
    for (const name of ["<span hidden>Красный</span>", "<template>красный</template>"]) {
      assert.deepEqual(statuses(resolveVariants([table(switched(name))], [blue, red])), [[null, "review"], [null, "review"]], name);
    }
    assert.deepEqual(statuses(resolveVariants([table(switched("<span hidden>інший</span>"))], [blue, red])), [["00817-B", "verified"], ["950", "verified"]]);
    assert.deepEqual(statuses(resolveVariants([table(switched("Синий<span hidden>Синий</span>"))], [blue, red])), [["00817-B", "verified"], ["950", "verified"]]);
  });

  test("dealer variants take a number after the recommended price label for an amount whatever spaces and signs part them", () => {
    const visible = [
      "817 РРЦ: ≈ 170",
      "817 РРЦ : (170)",
      "817 РРЦ: <em>≈</em> 170",
      "817 РРЦ:&nbsp;~&nbsp;170",
      "817 Р Р Ц  :  ≈  170",
      "<div>817</div><div>РРЦ : ≈ 170</div>",
      "817 РРЦ:<span hidden>old</span> ≈ 170",
      "817 <b>Р</b>РЦ : <i>(</i><i>170</i>)",
      `817 РРЦ: ${unseen(`x${seenAgain("170")}`)}`,
      `817 ${unseen(`old ${seenAgain("РРЦ")}`)}: ≈ 170`,
    ];
    for (const headers of columnOrders) {
      for (const sku of visible) {
        assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", [[null, "review"], ["900", "verified"]]], sku);
        assert.deepEqual(readSku(headers, `${sku} +20 грн`), ["read", "ambiguous", [[null, "review"], ["900", "verified"]]], `a surcharge beside another amount: ${sku}`);
        assert.deepEqual(readSku(headers, `817 +20 грн ${sku}`), ["read", "ambiguous", [[null, "review"], ["900", "verified"]]], `another amount beside a surcharge: ${sku}`);
      }
      for (const sku of ["817", "0817", "00817-B", "RRC : (170)", "PPC: ≈ 170", "817 РРЦ: ≈", "817 РРЦ : (сто)", "АРРЦ: ≈ 170", "817-РРЦА : 5", "817 : (170)"]) {
        assert.deepEqual(readSku(headers, sku), ["read", "card", [[sku, "verified"], ["900", "verified"]]], sku);
      }
    }
    for (const sku of visible.slice(0, 8)) {
      assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>${sku}`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}</td>`, columnOrders[0]), ["ambiguous", [null], ["ambiguous", [null, "review"]]], sku);
    }

    const note = (markup) => skuTable(["Цвет", "Артикул", "Примітка"], [["Синий", "817", markup], ["Красный", "900", ""]]);
    const loose = (markup) => readTable(`<div class="options-category">${optionRadio(2300, 5126, "Blue")} ${markup}</div>`);
    for (const markup of ["РРЦ: ≈ 170", "РРЦ : (170)", "РРЦ:&nbsp;<em>≈</em>&nbsp;170", `РРЦ: ${unseen(`x${seenAgain("170")}`)}`]) {
      assert.deepEqual([note(markup).status, note(markup).pricing], ["read", "ambiguous"], markup);
      assert.deepEqual(statuses(resolveVariants([note(markup)], [blue, red])), [["817", "verified"], ["900", "verified"]], markup);
      assert.equal(loose(markup).pricing, "ambiguous", markup);
    }
    for (const markup of ["РРЦ: ≈", "RRC : (170)", "без РРЦ"]) {
      assert.equal(note(markup).pricing, "card", markup);
      assert.equal(loose(markup).pricing, "card", markup);
    }
  });

  test("dealer variants read one signed amount outside the SKU column for a surcharge across what is not rendered and names no amount", () => {
    const note = (markup) => skuTable(["Цвет", "Артикул", "Примітка"], [["Синий", "817", markup], ["Красный", "900", ""]]);
    const loose = (markup) => readTable(`<div class="options-category">${optionRadio(2300, 5126, "Blue")} ${markup}</div>`);
    for (const [markup, pricing] of [
      ["+20 грн", "variant"],
      ["+20<span hidden>x</span> грн", "variant"],
      ["+20<template>x</template> грн", "variant"],
      ['+20<span style="display:none">x</span> грн', "variant"],
      ['+20<span style="visibility:hidden">old</span> грн', "variant"],
      ["+20,50 грн", "variant"],
      ["+20<span hidden>x</span>,50 грн", "variant"],
      ["+<span hidden>new</span>20<template>x</template>,5<span hidden>y</span>0 <span hidden>z</span>₴", "variant"],
      [`+20${unseen(`x${seenAgain(" грн")}`)}`, "variant"],
      ["<span hidden>+20,5</span><i hidden>0 грн</i>", "variant"],
      ["+<span hidden>20 грн</span>", "variant"],
      // An amount of its own in what is not rendered is a second amount beside the surcharge the cell shows.
      ["+20<span hidden>170 грн</span> грн", "ambiguous"],
      ["+20<template>170 ₴</template> грн", "ambiguous"],
      ['+20<span style="display:none">РРЦ: 170</span> грн', "ambiguous"],
      ["+20<span hidden>x</span><span hidden>170 грн</span> грн", "ambiguous"],
      [`+20${unseen("170 грн")} грн`, "ambiguous"],
      ["+20<span hidden>x</span> грн, РРЦ: 170", "ambiguous"],
      ["+20 грн, 170 грн", "ambiguous"],
      ["+20<span hidden>x</span> грн<span hidden>170 грн</span>", "ambiguous"],
      // What the cell shows again under a hidden fragment is an amount like any other it shows.
      [`за 170${unseen(`x${seenAgain(" грн")}`)}`, "ambiguous"],
      [`за ${unseen(`x${seenAgain("170")}`)} грн`, "ambiguous"],
      [unseen(`old ${seenAgain("170 грн")}`), "ambiguous"],
      // A word split by what is not rendered and a number with no currency stay what they were.
      ["170 гр<span hidden>н</span>", "ambiguous"],
      ["це<span hidden>на</span>: 170", "ambiguous"],
      ["+20<span hidden>170</span> грн", "variant"],
      ["RAL<span hidden>x</span> 9005", "card"],
      [`Blue 170${unseen(`x<template>${seenAgain(" грн")}</template>`)}`, "card"],
    ]) {
      const table = note(markup);
      assert.deepEqual([table.status, table.pricing], ["read", pricing], markup);
      assert.deepEqual(statuses(resolveVariants([table], [blue, red])), [["817", "verified"], ["900", "verified"]], markup);
      assert.deepEqual([loose(markup).status, loose(markup).pricing], ["absent", pricing], markup);
    }

    // Beside a code the same amounts take the code out, and the second one still leaves the price unclear.
    for (const headers of columnOrders) {
      for (const [sku, pricing] of [
        ["817 +20<span hidden>x</span> грн", "variant"],
        ["817 +20<span hidden>170 грн</span> грн", "ambiguous"],
        ["817 +20<template>170 ₴</template> грн", "ambiguous"],
        ['817 +20<span style="display:none">РРЦ: 170</span> грн', "ambiguous"],
      ]) {
        assert.deepEqual(readSku(headers, sku), ["read", pricing, [[null, "review"], ["900", "verified"]]], sku);
      }
      for (const [sku, pricing] of [["817<span hidden>+20 грн</span>", "variant"], ["817<span hidden>+20,5</span><i hidden>0 грн</i>", "variant"], ["817<span hidden>170 грн</span>", "ambiguous"]]) {
        assert.deepEqual(readSku(headers, sku), ["read", pricing, [["817", "verified"], ["900", "verified"]]], sku);
      }
    }
  });

  test("dealer variants take a number after the recommended price label for an amount however many signs part them", () => {
    const visible = [
      "817 РРЦ .... 170",
      "817 РРЦ: — (≈ 170)",
      "817 РРЦ ..... : — ~ (≈ 170)",
      "817 РРЦ<b>:</b> — <i>(≈</i> 170)",
      "817 Р Р Ц . . . . 170",
      "817 ціна — / — 170",
      "<div>817</div><div>РРЦ .... 170</div>",
    ];
    for (const headers of columnOrders) {
      for (const sku of visible) {
        assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", [[null, "review"], ["900", "verified"]]], sku);
        assert.deepEqual(readSku(headers, `${sku} +20 грн`), ["read", "ambiguous", [[null, "review"], ["900", "verified"]]], `a surcharge beside another amount: ${sku}`);
      }
      // A word between the label and a number, a label without a number and letters that only look like the label name no amount.
      for (const sku of ["817", "0817", "00817-B", "AB-817", "RRC .... 170", "PPC: — (≈ 170)", "817 РРЦ ....", "817 РРЦ: — (≈ сто)", "817 РРЦ: — (сто) 170", "АРРЦ .... 170", "817-РРЦА .... 5", "817 .... 170"]) {
        assert.deepEqual(readSku(headers, sku), ["read", "card", [[sku, "verified"], ["900", "verified"]]], sku);
      }
    }
    for (const sku of visible.slice(0, 6)) {
      assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>${sku}`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}</td>`, columnOrders[0]), ["ambiguous", [null], ["ambiguous", [null, "review"]]], sku);
    }

    const note = (markup) => skuTable(["Цвет", "Артикул", "Примітка"], [["Синий", "817", markup], ["Красный", "900", ""]]);
    const loose = (markup) => readTable(`<div class="options-category">${optionRadio(2300, 5126, "Blue")} ${markup}</div>`);
    for (const markup of ["РРЦ .... 170", "РРЦ: — (≈ 170)", "ціна — / — 170"]) {
      assert.deepEqual([note(markup).status, note(markup).pricing], ["read", "ambiguous"], markup);
      assert.deepEqual(statuses(resolveVariants([note(markup)], [blue, red])), [["817", "verified"], ["900", "verified"]], markup);
      assert.equal(loose(markup).pricing, "ambiguous", markup);
    }
    for (const markup of ["РРЦ ....", "RRC .... 170", "РРЦ: — (сто) 170", "Blue 150", "RAL 9005"]) {
      assert.equal(note(markup).pricing, "card", markup);
      assert.equal(loose(markup).pricing, "card", markup);
    }
  });

  test("dealer variants read one signed amount in a SKU cell for a surcharge across what is not rendered and names no amount", () => {
    const single = [
      "817 +20,50 грн",
      "817 +20<span hidden>x</span>,50 грн",
      "817 +20<template>x</template>,50 грн",
      '817 +20<span style="display:none">x</span>,50 грн',
      '817 +20<span style="visibility:hidden">old</span>,50 грн',
      "817 +<span hidden>x</span>20,50 грн",
      "817 +20<span hidden>x</span>50 грн",
      "817 +20<span hidden>x</span> 50 грн",
      "817 +20<span hidden>x</span><i hidden>y</i>,50 грн",
      "817 +20,<template>x</template>50 <span hidden>z</span>₴",
    ];
    const second = [
      "817 +20<span hidden>170 грн</span>,50 грн",
      "817 +20<span hidden>170 грн</span> грн",
      "817 +20 грн<span hidden>170 грн</span>",
      "817 +20<span hidden>x</span>,50 грн <span hidden>170 грн</span>",
      "817 +20<span hidden>x</span>,50 грн <template>РРЦ 170</template>",
      "817 +20<span hidden>x</span>,50 грн, РРЦ 170",
      "817 +20<span hidden>x</span>,50 грн 170 грн",
      '817 +20<span hidden>x</span>,50 грн <img alt="170 грн">',
    ];
    for (const headers of columnOrders) {
      for (const sku of single) {
        assert.deepEqual(readSku(headers, sku), ["read", "variant", [[null, "review"], ["900", "verified"]]], sku);
      }
      for (const sku of second) {
        assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", [[null, "review"], ["900", "verified"]]], sku);
      }
      // A code keeps what is not rendered inside it out, and a hint that names no amount changes nothing.
      for (const [sku, code] of [["8<span hidden>x</span>17", "817"], ["AB-<span hidden>old</span>817", "AB-817"], ['<span title="Blue 150">817</span>', "817"], ["817<span hidden>x</span>,50", "817,50"]]) {
        assert.deepEqual(readSku(headers, sku), ["read", "card", [[code, "verified"], ["900", "verified"]]], sku);
      }
    }
    for (const sku of single.slice(1, 4)) {
      assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["variant", [], ["variant", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>${sku}`), ["variant", [], ["variant", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}</td>`, columnOrders[0]), ["variant", [null], ["variant", [null, "review"]]], sku);
    }
    for (const sku of second.slice(0, 4)) {
      assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}</td>`, columnOrders[0]), ["ambiguous", [null], ["ambiguous", [null, "review"]]], sku);
    }
  });

  test("dealer variants part the words of a colour name only where a block or a line break stands", () => {
    const options = [{ name: "Blue Metallic", id: "7" }, { name: "BlueMetallic", id: "8" }];
    const read = (cell) => {
      const table = skuTable(["Вид", "Артикул"], [[cell, "0817"]]);
      assert.equal(table.status, "read", cell);
      return table;
    };
    const resolved = (cell) => byName(resolveVariants([read(cell)], options));
    const twoWords = [
      "Blue<br>Metallic",
      'Blue<span style="display:block">Metallic</span>',
      'Blue<b style="display: flex">Metallic</b>',
      'Blue<label style="display:table-cell">Metallic</label>',
      'Blue<i style="display:list-item !important">Metallic</i>',
      "<div>Blue</div><div>Metallic</div>",
      "Blue<p>Metallic</p>",
      "<ul><li>Blue</li><li>Metallic</li></ul>",
    ];
    const oneWord = [
      "Blue<label>Metallic</label>",
      "Blue<ins>Metallic</ins>",
      "Blue<sup>Metallic</sup>",
      "Blue<sub>Metallic</sub>",
      "Blue<x-tone>Metallic</x-tone>",
      'Blue<div style="display:inline">Metallic</div>',
      'Blue<p style="display:inline-block">Metallic</p>',
      'Blue<div style="DISPLAY: contents">Metallic</div>',
      'Blue<span style="display:inline-flex">Metallic</span>',
      "Blue<div hidden>x</div>Metallic",
      'Blue<p style="display:none">x</p>Metallic',
      "Blue<template><div>x</div></template>Metallic",
    ];
    for (const cell of twoWords) {
      assert.equal(read(cell).rows[0].name, "Blue Metallic", cell);
      assert.deepEqual(resolved(cell), [["Blue Metallic", "7", "0817", "verified"], ["BlueMetallic", "8", null, "missing"]], cell);
    }
    for (const cell of oneWord) {
      assert.equal(read(cell).rows[0].name, "BlueMetallic", cell);
      assert.deepEqual(resolved(cell), [["Blue Metallic", "7", null, "missing"], ["BlueMetallic", "8", "0817", "verified"]], cell);
    }
    for (const cell of [...twoWords, ...oneWord.slice(0, 9)]) {
      assert.equal("inertNames" in read(cell).rows[0], false, `a cell that shows all it holds carries no other name: ${cell}`);
    }
    // Styles that give a tag both a line of its own and a place in the line leave both spellings in doubt.
    for (const cell of ['Blue<span style="display:inline;display:block">Metallic</span>', 'Blue<div style="display:block;display:inline">Metallic</div>']) {
      assert.deepEqual(read(cell).rows[0], { optionId: null, name: "", colorSku: "0817", ambiguousNames: ["BlueMetallic", "Blue Metallic"] }, cell);
      assert.deepEqual(resolved(cell), [["Blue Metallic", "7", null, "review"], ["BlueMetallic", "8", null, "review"]], cell);
    }

    // A code is one only where a plain inline tag or a style keeps it in one line: any other tag may end it.
    for (const headers of columnOrders) {
      for (const [sku, code] of [["817<b>-B</b>", "817-B"], ['817<div style="display:inline">-B</div>', "817-B"], ['<label style="display:inline-block">00817</label>-B', "00817-B"]]) {
        assert.deepEqual(readSku(headers, sku), ["read", "card", [[code, "verified"], ["900", "verified"]]], sku);
      }
      for (const sku of [
        "817<br>818",
        '817<span style="display:block">818</span>',
        "<div>817</div><div>818</div>",
        '817<span style="display:inline;display:block">818</span>',
        "817<sup>B</sup>",
        "817<label>-B</label>",
        "<ins>00817</ins>-B",
      ]) {
        assert.deepEqual(readSku(headers, sku), ["read", "card", [[null, "review"], ["900", "verified"]]], sku);
      }
    }
    const note = (markup) => skuTable(["Цвет", "Артикул", "Примітка"], [["Синий", "817", markup], ["Красный", "900", ""]]);
    for (const [markup, pricing] of [["170<label> грн</label>", "ambiguous"], ["+20<sup>,50</sup> грн", "variant"], ['+20<span style="display:block">грн</span>', "variant"], ["RAL<sup>9005</sup>", "card"]]) {
      assert.deepEqual([note(markup).pricing, statuses(resolveVariants([note(markup)], [blue, red]))], [pricing, [["817", "verified"], ["900", "verified"]]], markup);
    }
  });

  test("dealer variants read a price word or a currency whole across parts that are and are not rendered in turn", () => {
    const note = (markup) => skuTable(["Цвет", "Артикул", "Примітка"], [["Синий", "817", markup], ["Красный", "900", ""]]);
    const loose = (markup) => readTable(`<div class="options-category">${optionRadio(2300, 5126, "Blue")} ${markup}</div>`);
    for (const [markup, pricing] of [
      ["за 170<span hidden> г</span>р<span hidden>н</span>", "ambiguous"],
      ["за 170 <span hidden>U</span>A<span hidden>H</span>", "ambiguous"],
      ["за 170 г<template>р</template>н", "ambiguous"],
      ['за 170 <span style="display:none">г</span>р<span style="visibility:hidden">н</span>', "ambiguous"],
      ["ц<span hidden>і</span>н<span hidden>а</span> 170", "ambiguous"],
      ["<span hidden>в</span>ар<span hidden>ті</span>ст<span hidden>ь</span>: 170", "ambiguous"],
      ["Р<span hidden>Р</span>Ц 170", "ambiguous"],
      ["+20 г<span hidden>р</span>н", "ambiguous"],
      ["<span hidden>до</span>пл<span hidden>а</span>та", "variant"],
      // An amount a fragment that is not rendered holds whole is one of its own, whatever stands beside the fragment.
      ["+20 грн <span hidden>170 грн</span><span hidden>x</span>", "ambiguous"],
      ["+20 грн <span hidden>x</span><span hidden>170 грн</span>", "ambiguous"],
      ["+20 грн <span hidden>170 грн<b>x</b></span>", "ambiguous"],
      ["<span hidden>170 грн</span><i hidden>old</i>", "ambiguous"],
      ["<span hidden>170 грн</span>Blue", "ambiguous"],
      ["<span hidden>+20 грн</span><i hidden>old</i>", "variant"],
      // One signed amount stays one, and letters that make no pricing word stay a name.
      ["+20<span hidden>x</span>,50 грн", "variant"],
      ["+20,5<span hidden>x</span>0 грн", "variant"],
      ["+2<span hidden>x</span>0<template>y</template>,5<span hidden>z</span>0 грн", "variant"],
      ["<span hidden>+20,5</span><i hidden>0 грн</i>", "variant"],
      ["<span hidden>+20,5</span><i hidden>0 грн</i>Blue", "variant"],
      ["си<span hidden>ли</span>ко<span hidden>н</span> 170", "card"],
      ["a<span hidden>b</span>c<span hidden>d</span> 170", "card"],
      ["RAL<span hidden>x</span> 9<span hidden>y</span>005", "card"],
      ["<span hidden>г</span>р<span hidden>н</span>", "card"],
    ]) {
      const table = note(markup);
      assert.deepEqual([table.status, table.pricing], ["read", pricing], markup);
      assert.deepEqual(statuses(resolveVariants([table], [blue, red])), [["817", "verified"], ["900", "verified"]], markup);
      assert.deepEqual([loose(markup).status, loose(markup).pricing], ["absent", pricing], markup);
    }
  });

  test("dealer variants take neither spelling of a colour name with a hidden sign between its shown parts unless the ID of an option picks one", () => {
    const [spaced, joined, green] = [{ name: "Blue Metallic", id: "7" }, { name: "BlueMetallic", id: "8" }, { name: "Green", id: "9" }];
    const options = [spaced, joined, green];
    const read = (cell, sku = "0817") => {
      const table = skuTable(["Вид", "Артикул"], [[cell, sku], ["Green", "G"]]);
      assert.equal(table.status, "read", cell);
      return table;
    };
    const resolved = (cell, listed = options) => byName(resolveVariants([read(cell)], listed));
    const kept = ["Green", "9", "G", "verified"];
    const gaps = [
      `Blue${unseen("x")}Metallic`,
      `Blue${unseen(" ")}Metallic`,
      unseen(`${seenAgain("Blue")}x${seenAgain("Metallic")}`),
      unseen(`${seenAgain("Blue")} ${seenAgain("Metallic")}`),
      unseen(`<b>${seenAgain("Blue")}</b><i>·</i>${seenAgain("Metallic")}`),
      'Blue<span style="visibility:collapse">x</span>Metallic',
      `<b>Blue</b>${unseen(`x${unseen("y")}`)}<i>Metallic</i>`,
    ];
    for (const cell of gaps) {
      const { inertNames, ...row } = read(cell).rows[0];
      assert.deepEqual(row, { optionId: null, name: "", colorSku: "0817", ambiguousNames: ["BlueMetallic", "Blue Metallic"], gap: true }, cell);
      assert.deepEqual(resolved(cell), [["Blue Metallic", "7", null, "review"], ["BlueMetallic", "8", null, "review"], kept], cell);
      assert.deepEqual(resolved(cell, [joined, green]), [["BlueMetallic", "8", null, "review"], kept], `with one spelling among the options: ${cell}`);
      assert.deepEqual(resolved(cell, ["Blue Metallic", "BlueMetallic", "Green"]).map(([, , sku, status]) => [sku, status]), [[null, "review"], [null, "review"], ["G", "verified"]], cell);

      // The ID of a listed option that one spelling names picks that option and leaves the other alone.
      assert.deepEqual(resolved(`${optionSwitch("8")} ${cell}`), [["Blue Metallic", "7", null, "missing"], ["BlueMetallic", "8", "0817", "verified"], kept], cell);
      assert.deepEqual(resolved(`${optionSwitch("7")} ${cell}`), [["Blue Metallic", "7", "0817", "verified"], ["BlueMetallic", "8", null, "missing"], kept], cell);

      // An ID of another colour, an ID no option carries and an ID two names claim pick nothing.
      assert.deepEqual(resolved(`${optionSwitch("9")} ${cell}`), [["Blue Metallic", "7", null, "review"], ["BlueMetallic", "8", null, "review"], ["Green", "9", null, "review"]], cell);
      assert.deepEqual(resolved(`${optionSwitch("8")} ${cell}`, ["Blue Metallic", "BlueMetallic", "Green"]).map(([, , sku, status]) => [sku, status]), [[null, "review"], [null, "review"], ["G", "verified"]], cell);
      const claimedTwice = skuTable(["Вид", "Артикул"], [[`${optionSwitch("8")} ${cell}`, "0817"], [`${optionSwitch("8")} Green`, "G"]]);
      assert.deepEqual(byName(resolveVariants([claimedTwice], options)), [["Blue Metallic", "7", null, "missing"], ["BlueMetallic", "8", null, "review"], ["Green", "9", null, "review"]], cell);
      // A code that shares its cell with an amount stays out with the ID as without it.
      const mixed = byName(resolveVariants([read(`${optionSwitch("8")} ${cell}`, "0817 +20 грн")], options));
      assert.deepEqual(mixed, [["Blue Metallic", "7", null, "missing"], ["BlueMetallic", "8", null, "review"], kept], cell);
    }
    // Another name of the row beside the two spellings is a dispute no ID settles.
    const named = `${optionSwitch("8")} <span title="Green">Blue${unseen("x")}Metallic</span>`;
    assert.equal("gap" in read(named).rows[0], false);
    assert.deepEqual(resolved(named), [["Blue Metallic", "7", null, "review"], ["BlueMetallic", "8", null, "review"], ["Green", "9", null, "review"]]);

    // What never renders takes no room, and a hidden sign beside a space or at an edge parts nothing more.
    for (const cell of ["Blue<span hidden>x</span>Metallic", "Blue<template>x</template>Metallic", 'Blue<span style="display:none">x</span>Metallic', `${unseen("x")}BlueMetallic`, `BlueMetallic${unseen("x")}`, `Blue${unseen("")}Metallic`]) {
      assert.equal(read(cell).rows[0].name, "BlueMetallic", cell);
      assert.deepEqual(resolved(cell), [["Blue Metallic", "7", null, "missing"], ["BlueMetallic", "8", "0817", "verified"], kept], cell);
    }
    for (const cell of [`Blue ${unseen("x")}Metallic`, `Blue${unseen("x")} Metallic`, `Blue<br>${unseen("x")}Metallic`, `${unseen("x")}Blue Metallic${unseen("y")}`]) {
      assert.equal(read(cell).rows[0].name, "Blue Metallic", cell);
      assert.deepEqual(resolved(cell), [["Blue Metallic", "7", "0817", "verified"], ["BlueMetallic", "8", null, "missing"], kept], cell);
    }
  });

  test("dealer variants let the ID of an option pick no spelling of a colour name with a hidden sign against a hint of the row", () => {
    const [spaced, joined, green] = [{ name: "Blue Metallic", id: "7" }, { name: "BlueMetallic", id: "8" }, { name: "Green", id: "9" }];
    const read = (cell, sku = "0817") => {
      const table = skuTable(["Вид", "Артикул"], [[cell, sku], ["Green", "G"]]);
      assert.equal(table.status, "read", cell);
      return table;
    };
    const resolved = (cell, sku) => byName(resolveVariants([read(cell, sku)], [spaced, joined, green]));
    const kept = ["Green", "9", "G", "verified"];
    const neither = [["Blue Metallic", "7", null, "review"], ["BlueMetallic", "8", null, "review"], kept];
    const first = [["Blue Metallic", "7", "0817", "verified"], ["BlueMetallic", "8", null, "missing"], kept];
    const second = [["Blue Metallic", "7", null, "missing"], ["BlueMetallic", "8", "0817", "verified"], kept];
    const gaps = [`Blue${unseen("x")}Metallic`, unseen(`${seenAgain("Blue")}x${seenAgain("Metallic")}`)];
    const hints = [
      (name, cell) => `<span title="${name}">${cell}</span>`,
      (name, cell) => `<img alt="${name}">${cell}`,
      (name, cell) => `${cell}<i hidden title="${name}"></i>`,
    ];
    for (const gap of gaps) {
      for (const hint of hints) {
        const [asSpaced, asJoined] = [hint("Blue Metallic", gap), hint("BlueMetallic", gap)];
        // The hint and the ID name one option: that option keeps the SKU.
        assert.deepEqual(resolved(`${optionSwitch("7")} ${asSpaced}`), first, asSpaced);
        assert.deepEqual(resolved(`${optionSwitch("8")} ${asJoined}`), second, asJoined);
        assert.deepEqual(resolved(`${optionSwitch("7")} ${hint(" blue  METALLIC ", gap)}`), first, asSpaced);
        // The hint names the other spelling: the ID proves nothing.
        assert.deepEqual(resolved(`${optionSwitch("8")} ${asSpaced}`), neither, asSpaced);
        assert.deepEqual(resolved(`${optionSwitch("7")} ${asJoined}`), neither, asJoined);
        // A hint is no ID: alone it picks nothing.
        assert.deepEqual(resolved(asSpaced), neither, asSpaced);
        assert.deepEqual(resolved(asJoined), neither, asJoined);
        for (const id of ["7", "8"]) {
          const both = `${optionSwitch(id)} ${hint("Blue Metallic", hint("BlueMetallic", gap))}`;
          assert.deepEqual(resolved(both), neither, both);
        }
        // A code that shares its cell with an amount stays out with the hint as without it.
        assert.deepEqual(resolved(`${optionSwitch("7")} ${asSpaced}`, "0817 +20 грн"), [["Blue Metallic", "7", null, "review"], ["BlueMetallic", "8", null, "missing"], kept], asSpaced);
      }
      assert.equal("hintNames" in read(`${optionSwitch("8")} ${gap}`).rows[0], false, gap);
      assert.deepEqual(resolved(`${optionSwitch("8")} ${gap}`), second, gap);
    }
    // Without a hidden sign a hint that repeats the name changes nothing, and one that names the other colour is a dispute.
    for (const hint of hints) {
      assert.deepEqual(resolved(hint("Blue Metallic", "Blue Metallic")), first);
      assert.deepEqual(resolved(`${optionSwitch("8")} ${hint("BlueMetallic", "BlueMetallic")}`), second);
      assert.deepEqual(resolved(`${optionSwitch("8")} ${hint("Blue Metallic", "BlueMetallic")}`), neither);
      assert.deepEqual(resolved(`${optionSwitch("7")} ${hint("BlueMetallic", "Blue Metallic")}`), neither);
    }
  });

  test("dealer variants pass over a fragment that is not rendered inside a signed amount in a SKU cell whatever hint that names no amount it carries", () => {
    const single = [
      '817 +<span hidden title="Blue">x</span>20 грн',
      '817 +20<span hidden title="Blue">x</span>,50 грн',
      '817 +20<span hidden alt="Blue 150">x</span>,50 грн',
      '817 +20<template><b title="Blue">x</b></template>,50 грн',
      '817 +20<span style="display:none"><img alt="new">x</span>,50 грн',
      '817 +20<span hidden title="Blue">x</span><i hidden title="new">y</i>,50 грн',
      // A sign in a hint is the sign it would be as text that is not rendered, whatever its own tag holds.
      '817 +<span hidden title="+">x</span>20 грн',
      "817 +<span hidden>+</span>20 грн",
    ];
    const second = [
      '817 +20<span hidden title="170 грн">x</span>,50 грн',
      '817 +20<span hidden title="грн">x</span>,50 грн',
      '817 +20<span hidden alt="РРЦ 170">x</span>,50 грн',
      '817 +20<span hidden><b title="Цена">x</b></span>,50 грн',
      '817 +20<span hidden title="Blue">170 грн</span>,50 грн',
      '817 +20<span hidden title="Blue">x</span>,50 грн <img alt="170 грн">',
      '817 +20<span hidden title="Blue">x</span>,50 грн, РРЦ 170',
    ];
    for (const headers of columnOrders) {
      for (const sku of single) {
        assert.deepEqual(readSku(headers, sku), ["read", "variant", [[null, "review"], ["900", "verified"]]], sku);
      }
      for (const sku of second) {
        assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", [[null, "review"], ["900", "verified"]]], sku);
      }
      for (const [sku, code] of [['8<span hidden title="Blue">x</span>17', "817"], ['AB-<span hidden title="old">x</span>817', "AB-817"]]) {
        assert.deepEqual(readSku(headers, sku), ["read", "card", [[code, "verified"], ["900", "verified"]]], sku);
      }
    }
    for (const sku of single.slice(0, 2)) {
      assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["variant", [], ["variant", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}</td>`, columnOrders[0]), ["variant", [null], ["variant", [null, "review"]]], sku);
    }
    for (const sku of second.slice(0, 2)) {
      assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
    }
  });

  test("dealer variants read a price word or a currency whole across the tags that part no words and keep a code to its own tag", () => {
    const note = (markup) => skuTable(["Цвет", "Артикул", "Примітка"], [["Синий", "817", markup], ["Красный", "900", ""]]);
    const loose = (markup) => readTable(`<div class="options-category">${optionRadio(2300, 5126, "Blue")} ${markup}</div>`);
    const within = (tag) => (first, last) => `${first}<${tag}>${last}</${tag}>`;
    const joins = [
      ...["ins", "label", "sup", "sub", "button", "x-price"].map(within),
      (first, last) => `${first}<div style="display:inline">${last}</div>`,
      (first, last) => `${first}<ins style="display:inline-block">${last}</ins>`,
      (first, last) => `<label>${first}</label><ins>${last}</ins>`,
    ];
    const parts = [
      (first, last) => `${first}<br>${last}`,
      (first, last) => `${first}<div>${last}</div>`,
      (first, last) => `<p>${first}</p>${last}`,
      (first, last) => `${first}<ins style="display:block">${last}</ins>`,
      (first, last) => `${first}<label style="display:table-cell">${last}</label>`,
      (first, last) => `<ul><li>${first}</li><li>${last}</li></ul>`,
    ];
    for (const join of joins) {
      for (const [markup, pricing] of [
        [`за 170 ${join("г", "рн")}`, "ambiguous"],
        [`за 170 ${join("U", "AH")}`, "ambiguous"],
        [`${join("ці", "на")} 170`, "ambiguous"],
        [`${join("Р", "РЦ")}: 170`, "ambiguous"],
        [`${join("варт", "ість")} — 170`, "ambiguous"],
        [`+20 грн за 170 ${join("г", "рн")}`, "ambiguous"],
        [`+20 ${join("г", "рн")}, 170 грн`, "ambiguous"],
        // One signed amount stays one surcharge, and letters that make no pricing word stay a name.
        [`+20 ${join("г", "рн")}`, "variant"],
        [`+${join("20,", "50")} грн`, "variant"],
        [`${join("доп", "лата")}`, "variant"],
        [`${join("силі", "кон")} 170`, "card"],
        [`RAL ${join("90", "05")}`, "card"],
      ]) {
        const table = note(markup);
        assert.deepEqual([table.status, table.pricing], ["read", pricing], markup);
        assert.deepEqual(statuses(resolveVariants([table], [blue, red])), [["817", "verified"], ["900", "verified"]], markup);
        assert.deepEqual([loose(markup).status, loose(markup).pricing], ["absent", pricing], markup);
      }
    }
    // A line break and a block part the letters: what stands on two lines is no word.
    for (const part of parts) {
      for (const markup of [`за 170 ${part("г", "рн")}`, `за 170 ${part("U", "AH")}`, `${part("ці", "на")} 170`, `${part("варт", "ість")} — 170`, `${part("доп", "лата")}`]) {
        const table = note(markup);
        assert.deepEqual([table.status, table.pricing], ["read", "card"], markup);
        assert.deepEqual(statuses(resolveVariants([table], [blue, red])), [["817", "verified"], ["900", "verified"]], markup);
        assert.deepEqual([loose(markup).status, loose(markup).pricing], ["absent", "card"], markup);
      }
    }
    // Styles that leave it open whether a tag parts the letters are read both ways.
    const open = 'за 170 г<ins style="display:inline;display:block">рн</ins>';
    assert.deepEqual([note(open).pricing, loose(open).pricing], ["ambiguous", "ambiguous"]);

    for (const headers of columnOrders) {
      for (const join of joins.slice(0, 6)) {
        for (const [sku, pricing] of [
          [`817 за 170 ${join("г", "рн")}`, "ambiguous"],
          [`817 за 170 ${join("U", "AH")}`, "ambiguous"],
          [`817 ${join("ці", "на")} 170`, "ambiguous"],
          [`817 ${join("Р", "РЦ")}: 170`, "ambiguous"],
          [`817 +20 грн за 170 ${join("г", "рн")}`, "ambiguous"],
          [`817 +20 ${join("г", "рн")}`, "variant"],
          [`817 +${join("20,", "50")} грн`, "variant"],
          // The edge such a tag gives a code still parts an amount from the letters after it.
          [`817 ${join("170 грн", "x")}`, "ambiguous"],
        ]) {
          assert.deepEqual(readSku(headers, sku), ["read", pricing, [[null, "review"], ["900", "verified"]]], sku);
        }
        // No word rule joins the parts of a code: the tag may end it.
        for (const sku of [join("817", "-B"), join("00", "817"), `817 ${join("B", "lue")}`]) {
          assert.deepEqual(readSku(headers, sku), ["read", "card", [[null, "review"], ["900", "verified"]]], sku);
        }
      }
      for (const part of parts.slice(0, 4)) {
        for (const sku of [`817 за 170 ${part("г", "рн")}`, `817 ${part("ці", "на")} 170`]) {
          assert.deepEqual(readSku(headers, sku), ["read", "card", [[null, "review"], ["900", "verified"]]], sku);
        }
      }
      assert.deepEqual(readSku(headers, "817<b>-B</b>"), ["read", "card", [["817-B", "verified"], ["900", "verified"]]]);
    }
    for (const [cell, pricing] of [["817 за 170 г<ins>рн</ins>", "ambiguous"], ["817 ці<label>на</label> 170", "ambiguous"], ["817 +20 г<ins>рн</ins>", "variant"]]) {
      assert.deepEqual(cutSku(`<tr><td>${cell}</td>`), [pricing, [], [pricing, ["817", "verified"]]], cell);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${cell}</td>`, columnOrders[0]), [pricing, [null], [pricing, [null, "review"]]], cell);
    }
  });

  const noteLevel = (markup) => {
    const table = skuTable(["Цвет", "Артикул", "Примітка"], [["Синий", "817", markup], ["Красный", "900", ""]]);
    return [table.status, table.pricing, statuses(resolveVariants([table], [blue, red]))];
  };
  const bothKept = [["817", "verified"], ["900", "verified"]];
  const firstUnchecked = [[null, "review"], ["900", "verified"]];

  test("dealer variants read a fragment that is not rendered by the lines and blocks it holds before an amount runs on across it", () => {
    const hidden = [
      (inner, hint = ' title="Blue"') => `<span hidden${hint}>${inner}</span>`,
      (inner, hint = ' title="Blue"') => `<span style="display:none"${hint}>${inner}</span>`,
      (inner) => `<span hidden>${inner}</span>`,
      (inner) => `<template>${inner}</template>`,
      (inner) => `<div hidden><i>${inner}</i></div>`,
    ];
    // The figures of this amount end the fragment: inside a code they run on into the figures shown after them,
    // unless the fragment is a block of its own.
    const open = "опт<br>ціна 170";
    const block = hidden[4];
    const amounts = [
      "170 грн<br>опт",
      "<div>170 грн</div><div>опт</div>",
      open,
      '170 UAH<span style="display:block">label</span>',
      "опт<p>РРЦ: 170</p>",
      "<ul><li>170 ₴</li><li>опт</li></ul>",
      // So do a fragment of its own inside it and a tag that ends the letters of a currency.
      "<u hidden>170 грн</u>z",
      "<del>170 грн</del><ins>уточнюйте</ins>",
      "170 грн<ins>x</ins>",
    ];
    const prose = ["опис<br>опт", "<div>новий</div><div>колір</div>", "Blue<br>150", 'label<span style="display:block">RAL 9005</span>', "<u hidden>x</u>z", "x"];
    for (const headers of columnOrders) {
      for (const hide of hidden) {
        for (const amount of amounts) {
          const [inside, fraction] = [`8${hide(amount)}17`, `817 +20${hide(amount)},50 грн`];
          assert.deepEqual(readSku(headers, inside), ["read", "ambiguous", amount === open && hide !== block ? firstUnchecked : bothKept], inside);
          assert.deepEqual(readSku(headers, fraction), ["read", "ambiguous", firstUnchecked], fraction);
        }
        for (const words of prose) {
          const [inside, fraction] = [`8${hide(words)}17`, `817 +20${hide(words)},50 грн`];
          assert.deepEqual(readSku(headers, inside), ["read", "card", bothKept], inside);
          assert.deepEqual(readSku(headers, fraction), ["read", "variant", firstUnchecked], fraction);
        }
      }
      // The letters a line of the fragment ends with are no part of the word its next line starts with.
      const spaced = '8<span hidden title="Blue">170 грн опт</span>17';
      assert.deepEqual(readSku(headers, spaced), ["read", "ambiguous", bothKept], spaced);
      // In one piece or across a plain inline tag the letters after a currency make it the letters of a code.
      for (const code of ["170 грнz", "170 грн<b>z</b>"]) {
        assert.deepEqual(readSku(headers, `8<span hidden>${code}</span>17`), ["read", "card", bothKept], code);
        assert.deepEqual(readSku(headers, `817 +20<span hidden>${code}</span>,50 грн`), ["read", "variant", firstUnchecked], code);
      }
    }
    for (const hide of hidden) {
      for (const amount of amounts) {
        for (const note of [hide(amount), `+20 грн ${hide(amount)}`, `${hide(amount)} +20 грн`, `+20${hide(amount)},50 грн`]) {
          assert.deepEqual(noteLevel(note), ["read", "ambiguous", bothKept], note);
        }
      }
      for (const words of prose) {
        assert.deepEqual(noteLevel(hide(words)), ["read", "card", bothKept], words);
        assert.deepEqual(noteLevel(`+20${hide(words)},50 грн`), ["read", "variant", bothKept], words);
      }
    }
    const inside = `8${hidden[0](amounts[0])}17`;
    assert.deepEqual(cutSku(`<tr><td>${inside}</td>`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]]);
    assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${inside}</td>`, columnOrders[0]), ["ambiguous", ["817"], ["ambiguous", ["817", "verified"]]]);
  });

  test("dealer variants keep an amount of its own beside a surcharge in a SKU cell where a tag ends the letters of its currency", () => {
    const struck = "<del>170 грн</del><ins>уточнюйте</ins>";
    const second = [
      `817 ${struck}`,
      `817 +20 грн ${struck}`,
      `817 ${struck} +20 грн`,
      `817 +20 г<ins>рн</ins> ${struck}`,
      `817 +20,<ins>50</ins> грн ${struck}`,
      `817 ${struck} +20,<ins>50</ins> грн`,
      "817 +20 грн <label>170 UAH</label><sup>new</sup>",
      "817 +20 грн, 170 грн<ins>x</ins>",
      "817 +20 грн <del>x</del><ins>РРЦ 170</ins>",
      "817 +20,50 грн, РРЦ 170",
    ];
    const single = [
      "817 +20 г<ins>рн</ins>",
      "817 +20,<ins>50</ins> грн",
      "817 +<label>20,</label><ins>50</ins> грн",
      "817 +20 грн<sup>*</sup>",
      "817 <del>+20 грн</del><ins>уточнюйте</ins>",
      "817 +20 грн <ins>уточнюйте</ins>",
      // By the edges of a code the letters of a currency that run on in one piece are no currency.
      "817 +20 грн, 170 грнx",
      "817 +20 грн, 170 грн<b>x</b>",
    ];
    for (const headers of columnOrders) {
      for (const sku of second) assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", firstUnchecked], sku);
      for (const sku of single) assert.deepEqual(readSku(headers, sku), ["read", "variant", firstUnchecked], sku);
      for (const code of ["AQUAH2O-817", "817UAHtest", "817-UAH", "UAH-817"]) {
        assert.deepEqual(readSku(headers, code), ["read", "card", [[code, "verified"], ["900", "verified"]]], code);
      }
      for (const [sku, code] of [["AQ<b>UAH</b>2O-817", "AQUAH2O-817"], ["817<span>UAH</span>test", "817UAHtest"], ["AQUAH<i>2O</i>-817", "AQUAH2O-817"]]) {
        assert.deepEqual(readSku(headers, sku), ["read", "card", [[code, "verified"], ["900", "verified"]]], sku);
      }
      for (const sku of ["817<ins>-B</ins>", "8<label>17</label>", "817 <ins>+50</ins>"]) {
        assert.deepEqual(readSku(headers, sku), ["read", "card", firstUnchecked], sku);
      }
    }
    for (const sku of second.slice(1, 3)) {
      assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}</td>`, columnOrders[0]), ["ambiguous", [null], ["ambiguous", [null, "review"]]], sku);
    }
  });

  test("dealer variants pass over a fragment that is not rendered right after the decimal separator of a signed amount", () => {
    const single = [
      '817 +20,<span hidden title="Blue">x</span>50 грн',
      '817 +20.<span hidden title="Blue">x</span>50 грн',
      "817 +20,<template>x</template>50 грн",
      '817 +20,<span style="display:none" alt="Blue 150">x</span>50 грн',
      '817 +20<span hidden>x</span>,<i hidden title="new">y</i>50 грн',
      '817 +20,<span hidden title="Blue">опис<br>опт</span>50 грн',
      '817 +<span hidden title="Blue">x</span>20,50 грн',
      '817 +20,5<span hidden title="Blue">x</span>0 грн',
      '817 +20,<span hidden title="Blue">x</span>50 %',
    ];
    const second = [
      '817 +20,<span hidden title="170 грн">x</span>50 грн',
      '817 +20,<span hidden alt="РРЦ 170">x</span>50 грн',
      '817 +20.<span hidden title="грн">x</span>50 грн',
      '817 +20,<span hidden title="Blue">170 грн</span>50 грн',
      '817 +20,<span hidden><b title="Цена">x</b></span>50 грн',
      '817 +20,<span hidden title="Blue">x</span>50 грн, РРЦ 170',
      // Two separators or a space after one end the number as they do where all of it shows.
      '817 +20,<span hidden title="Blue">x</span>,50 грн',
      '817 +20, <span hidden title="Blue">x</span>50 грн',
    ];
    for (const headers of columnOrders) {
      for (const sku of single) assert.deepEqual(readSku(headers, sku), ["read", "variant", firstUnchecked], sku);
      for (const sku of second) assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", firstUnchecked], sku);
      for (const [sku, code] of [['817,<span hidden title="Blue">x</span>50', "817,50"], ['AB.<span hidden title="old">x</span>817', "AB.817"]]) {
        assert.deepEqual(readSku(headers, sku), ["read", "card", [[code, "verified"], ["900", "verified"]]], sku);
      }
    }
    for (const note of ['+20,<span hidden title="Blue">x</span>50 грн', '+20.<span hidden title="Blue">x</span>50 грн', "+20,<template>x</template>50 грн"]) {
      assert.deepEqual(noteLevel(note), ["read", "variant", bothKept], note);
    }
    assert.deepEqual(noteLevel('+20,<span hidden title="170 грн">x</span>50 грн'), ["read", "ambiguous", bothKept]);
    for (const sku of single.slice(0, 2)) {
      assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["variant", [], ["variant", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}</td>`, columnOrders[0]), ["variant", [null], ["variant", [null, "review"]]], sku);
    }
    assert.deepEqual(cutSku(`<tr><td>${second[0]}</td>`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]]);
  });

  test("dealer variants keep a price term with its number unconfirmed beside a surcharge where a tag or a hint sets the term apart", () => {
    const loose = (markup) => readTable(`<div class="options-category">${optionRadio(2300, 5126, "Blue")} ${markup}</div>`).pricing;
    const charges = ["+20 грн", "+20 г<ins>рн</ins>", "+20,<ins>50</ins> грн", "+20 %"];
    const terms = ["ціна 170", "РРЦ: 170", "вартість 170", "Р Р Ц 170", "цена: ≈ 170"];
    for (const term of terms) {
      for (const gap of ["", " "]) {
        const apart = `<del>акція</del>${gap}<ins>${term}</ins>`;
        assert.deepEqual(noteLevel(apart), ["read", "ambiguous", bothKept], apart);
        assert.equal(loose(apart), "ambiguous", apart);
        for (const charge of charges) {
          for (const markup of [`${apart} ${charge}`, `${charge} ${apart}`]) {
            assert.deepEqual(noteLevel(markup), ["read", "ambiguous", bothKept], markup);
            assert.equal(loose(markup), "ambiguous", markup);
          }
        }
      }
    }
    const hinted = ['<img alt="ціна"> 170 +20 грн', '+20 грн <i title="РРЦ"></i>170', "+20 грн <label>акція</label><sup>ціна</sup> 170"];
    const single = [
      ...charges,
      "+<ins>20</ins> грн",
      '+20,<span hidden title="Blue">x</span>50 грн',
      "ціна +20 г<ins>рн</ins>",
      "ціна: +20,<ins>50</ins> грн",
      "<del>ціна</del><ins>+20 грн</ins>",
      "<ins>РРЦ</ins> <del>+20</del> грн",
      "+20 грн <del>акція</del><ins>синій 170</ins>",
      "+20 грн <del>оці</del><ins>нка 170</ins>",
      "+20 грн <del>ціна</del><ins>x</ins> 170",
      // A plain inline tag ends no word, so the letters before the term stay a part of it.
      "+20 грн <b>акція</b><i>ціна 170</i>",
    ];
    const plain = ["<del>акція</del><ins>синій 170</ins>", "силі<ins>кон</ins> 170", "RAL <ins>9005</ins>", "<del>ціна</del><ins>договірна</ins>"];
    for (const markup of hinted) {
      assert.deepEqual(noteLevel(markup), ["read", "ambiguous", bothKept], markup);
      assert.equal(loose(markup), "ambiguous", markup);
    }
    for (const markup of single) {
      assert.deepEqual(noteLevel(markup), ["read", "variant", bothKept], markup);
      assert.equal(loose(markup), "variant", markup);
    }
    for (const markup of plain) {
      assert.deepEqual(noteLevel(markup), ["read", "card", bothKept], markup);
      assert.equal(loose(markup), "card", markup);
    }
    for (const headers of columnOrders) {
      const sku = "817 +20 грн <del>акція</del><ins>ціна 170</ins>";
      assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", firstUnchecked], sku);
    }
  });

  test("dealer variants keep the sign before an amount that is not rendered on each line the amount is read by", () => {
    const loose = (markup) => readTable(`<div class="options-category">${optionRadio(2300, 5126, "Blue")} ${markup}</div>`).pricing;
    const hidden = [
      (inner) => `<span hidden>${inner}</span>`,
      (inner) => `<span style="display:none">${inner}</span>`,
      (inner) => `<span hidden title="Blue">${inner}</span>`,
      (inner) => `<template>${inner}</template>`,
      (inner) => `<b hidden><i>${inner}</i></b>`,
    ];
    const lines = ["20,50<br>грн", "20,50 грн<br>", "<div>20,50 грн</div>", "<br>20,50 грн", "20,50 грн<br> опт", "20,50 грн"];
    const two = ["20,50 грн<br>170 грн", "20,50<br>грн<br>РРЦ 170", "опт<br>170 грн", "<div>170 грн</div><div>20 грн</div>"];
    for (const hide of hidden) {
      for (const line of lines) {
        const [one, bare, another, far] = [`+${hide(line)}`, hide(line), `+${hide(line)} 170 грн`, `+20 грн ${hide(line)}`];
        assert.deepEqual(noteLevel(one), ["read", "variant", bothKept], one);
        assert.equal(loose(one), "variant", one);
        assert.deepEqual(noteLevel(`− ${hide(line)}`), ["read", "variant", bothKept], line);
        for (const second of [bare, another, far]) {
          assert.deepEqual(noteLevel(second), ["read", "ambiguous", bothKept], second);
          assert.equal(loose(second), "ambiguous", second);
        }
        for (const headers of columnOrders) {
          assert.deepEqual(readSku(headers, `817 ${one}`), ["read", "variant", firstUnchecked], one);
          assert.deepEqual(readSku(headers, `817 ${bare}`), ["read", "ambiguous", bothKept], bare);
          assert.deepEqual(readSku(headers, `817 +20${hide(line)},50 грн`), ["read", "ambiguous", firstUnchecked], line);
        }
      }
      // The sign goes to the number shown right after the fragment: an amount inside it is another one.
      for (const inner of ["грн 170", "170 грн", "грн 170<br>", "<div>грн 170</div>"]) {
        const split = `+${hide(inner)}20 грн`;
        assert.deepEqual(noteLevel(split), ["read", "ambiguous", bothKept], split);
        assert.equal(loose(split), "ambiguous", split);
        for (const headers of columnOrders) assert.deepEqual(readSku(headers, `817 ${split}`), ["read", "ambiguous", firstUnchecked], split);
      }
      for (const line of two) {
        const second = `+${hide(line)}`;
        assert.deepEqual(noteLevel(second), ["read", "ambiguous", bothKept], second);
        assert.equal(loose(second), "ambiguous", second);
        for (const headers of columnOrders) assert.deepEqual(readSku(headers, `817 ${second}`), ["read", "ambiguous", firstUnchecked], second);
      }
    }
    const one = `817 +${hidden[0](lines[0])}`;
    assert.deepEqual(cutSku(`<tr><td>${one}</td>`), ["variant", [], ["variant", ["817", "verified"]]]);
    assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${one}</td>`, columnOrders[0]), ["variant", [null], ["variant", [null, "review"]]]);
  });

  test("dealer variants let nothing inside a fragment that is not rendered end the letters of the code around it", () => {
    const hidden = [
      (inner) => `<span hidden>${inner}</span>`,
      (inner) => `<span style="display:none">${inner}</span>`,
      (inner) => `<template>${inner}</template>`,
      (inner) => `<span style="visibility:hidden">${inner}</span>`,
      (inner) => `<span hidden><i>${inner}</i></span>`,
    ];
    const charges = ["<ins>+20 грн</ins>", "<del>доплата +20 грн</del>", "<b>+20 грн</b>", "+20 грн", "<label>+20</label><sup>грн</sup>"];
    const amounts = ["<ins>170 грн</ins>", "<ins>+20 грн</ins><del>170 грн</del>", "<del>РРЦ 170</del>", "<label>170</label><ins>UAH</ins>"];
    const codes = [(inner) => [`AQ${inner}UAH2O-817`, "AQUAH2O-817"], (inner) => [`AQ${inner}VG2O-817`, "AQVG2O-817"]];
    for (const headers of columnOrders) {
      for (const hide of hidden) {
        for (const word of ["<del>доплата +20 грн</del>", "доплата <ins>+20 грн</ins>"]) {
          const sku = `817UAH${hide(word)}test`;
          assert.deepEqual(readSku(headers, sku), ["read", "variant", [["817UAHtest", "verified"], ["900", "verified"]]], sku);
        }
        for (const code of codes) {
          for (const charge of charges) {
            const [sku, shown] = code(hide(charge));
            assert.deepEqual(readSku(headers, sku), ["read", "variant", [[shown, "verified"], ["900", "verified"]]], sku);
          }
          for (const amount of amounts) {
            const [sku, shown] = code(hide(amount));
            assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", [[shown, "verified"], ["900", "verified"]]], sku);
          }
        }
      }
      // A tag the cell shows still ends the letters of a code, and one shown again under a hidden one does too.
      const shownAgain = 'AQ<span style="visibility:hidden">x<ins style="visibility:visible">+20 грн</ins></span>UAH2O-817';
      assert.deepEqual(readSku(headers, shownAgain), ["read", "ambiguous", firstUnchecked], shownAgain);
      const shown = "AQ<ins>+20 грн</ins>UAH2O-817";
      assert.deepEqual(readSku(headers, shown), ["read", "ambiguous", firstUnchecked], shown);
    }
    const [sku] = codes[0](hidden[0](charges[0]));
    assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["variant", [], ["variant", ["817", "verified"]]]);
    assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}</td>`, columnOrders[0]), ["variant", ["AQUAH2O-817"], ["variant", [null, "review"]]]);
  });

  test("dealer variants give no SKU where a price mark that is not rendered makes an amount with the digits the cell shows", () => {
    const hidden = [
      (inner) => `<span hidden>${inner}</span>`,
      (inner) => `<span style="display:none">${inner}</span>`,
      (inner) => `<template>${inner}</template>`,
      (inner) => `<span style="visibility:hidden">${inner}</span>`,
      (inner) => `<b hidden><i>${inner}</i></b>`,
    ];
    // The mark in one fragment, and split between fragments that stand side by side.
    const marks = [
      (hide) => `817,${hide("грн")}170`,
      (hide) => `817,${hide("гр")}${hide("н")}170`,
      (hide) => `817.${hide("U")}<i hidden>AH</i>170`,
      (hide) => `817, ${hide("ціна:")} 170`,
      (hide) => `817, ${hide("ці")}<i hidden>на:</i> 170`,
      (hide) => `817. ${hide("Р")}${hide("РЦ:")} 170`,
      (hide) => `817. ${hide("Р")} ${hide("Р")} ${hide("Ц")} 170`,
      (hide) => `817${hide(" грн")}`,
      (hide) => `${hide("₴")}817`,
      (hide) => `${hide("вартість")} 817`,
      (hide) => `170${hide("г")}${hide("р")}${hide("н")}AB`,
      (hide) => `817,${hide("x")}${hide("грн")}170`,
      (hide) => `817,${hide("x")}${hide("гр")}${hide("н")}170`,
    ];
    const charged = [(hide) => `817 +20 грн, 817, ${hide("ці")}<i hidden>на:</i> 170`, (hide) => `817 +20 грн, 817. ${hide("Р")}${hide("РЦ:")} 170`];
    const surcharges = [
      (hide) => `817 +20${hide("грн")}`,
      (hide) => `817 +20${hide("%")}`,
      (hide) => `817 +20${hide(" г")}${hide("рн")}`,
      (hide) => `817 ${hide("доплата")} 20`,
      (hide) => `817 ${hide("доп")}<i hidden>лата:</i> 20`,
      (hide) => `${hide("Доплата")}817`,
      (hide) => `817 ${hide("доплата за колір")} 20`,
    ];
    // An amount that is not rendered whole, digits and all, is no part of the code it touches.
    const whole = [
      [(hide) => `817${hide("170 грн")}`, "817", "ambiguous"],
      [(hide) => `${hide("170 грн")}817`, "817", "ambiguous"],
      [(hide) => `817${hide("грн 170")}`, "817", "ambiguous"],
      [(hide) => `8${hide("170 грн<br>опт")}17`, "817", "ambiguous"],
      [(hide) => `${hide("170")}${hide("грн")}817`, "817", "ambiguous"],
      [(hide) => `817${hide("UAH")}${hide("170")}`, "817", "ambiguous"],
      [(hide) => `${hide("ціна: 170")}817`, "817", "ambiguous"],
      [(hide) => `817${hide("РРЦ")}${hide("170")}`, "817", "ambiguous"],
      [(hide) => `817${hide("+20 грн")}`, "817", "variant"],
      [(hide) => `817${hide("+20 %")}`, "817", "variant"],
      [(hide) => `817${hide("доплата")}`, "817", "variant"],
      [(hide) => `817 ${hide("доплата 20")}`, "817", "variant"],
      [(hide) => `AQ${hide("170 грн")}UAH2O-817`, "AQUAH2O-817", "ambiguous"],
      [(hide) => `AQ${hide("+20 %")}UAH2O-817`, "AQUAH2O-817", "ambiguous"],
      [(hide) => `817${hide('<b alt="РРЦ: 170"></b>грн')}`, "817", "ambiguous"],
    ];
    const prose = [
      [(hide) => `817, ${hide("оп")}<i hidden>ис:</i> 170`, "817,  170"],
      [(hide) => `817,${hide("опт")}170`, "817,170"],
      [(hide) => `8${hide("x")}${hide("y")}17`, "817"],
      [(hide) => `817-AB${hide("грн")}`, "817-AB"],
      [(hide) => `${hide("UAH")}AB-817`, "AB-817"],
      [(hide) => `AB-817${hide("20")}`, "AB-817"],
    ];
    for (const headers of columnOrders) {
      for (const hide of hidden) {
        for (const cell of marks) assert.deepEqual(readSku(headers, cell(hide)), ["read", "ambiguous", firstUnchecked], cell(hide));
        for (const cell of charged) assert.deepEqual(readSku(headers, cell(hide)), ["read", "ambiguous", firstUnchecked], cell(hide));
        for (const cell of surcharges) assert.deepEqual(readSku(headers, cell(hide)), ["read", "variant", firstUnchecked], cell(hide));
        for (const [cell, code, pricing] of whole) {
          assert.deepEqual(readSku(headers, cell(hide)), ["read", pricing, [[code, "verified"], ["900", "verified"]]], cell(hide));
        }
        for (const [cell, code] of prose) {
          assert.deepEqual(readSku(headers, cell(hide)), ["read", "card", [[code, "verified"], ["900", "verified"]]], cell(hide));
        }
        for (const single of [`817 +20,${hide("оп")}<i hidden>ис:</i>50 грн`, `817 +20,${hide("x")}50 грн`]) {
          assert.deepEqual(readSku(headers, single), ["read", "variant", firstUnchecked], single);
        }
      }
    }
    for (const cell of [marks[0], marks[1], marks[4]]) {
      const sku = cell(hidden[0]);
      assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}</td>`, columnOrders[0]), ["ambiguous", [null], ["ambiguous", [null, "review"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}`, columnOrders[0]), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
    }
    const kept = whole[0][0](hidden[0]);
    assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${kept}</td>`, columnOrders[0]), ["ambiguous", ["817"], ["ambiguous", ["817", "verified"]]]);

    // The row stays with its colour and its option, and the colours beside it keep their SKUs.
    const table = orderedTable(columnOrders[0], [["Синий", marks[1](hidden[0])], ["Красный", "900"]]);
    assert.deepEqual(table.rows, [{ optionId: null, name: "Синий", colorSku: null, skuReview: true }, { optionId: null, name: "Красный", colorSku: "900" }]);
    assert.deepEqual(resolveVariants([table], [blue, red]).colors, [
      { optionId: "8081", name: "Синий", colorSku: null, skuStatus: "review" },
      { optionId: "8082", name: "Красный", colorSku: "900", skuStatus: "verified" },
    ]);
  });

  test("dealer variants give a SKU beside a price sign that is not rendered only where the cell shows one code and no part of the amount", () => {
    const loose = (markup) => readTable(`<div class="options-category">${optionRadio(2300, 5126, "Blue")} ${markup}</div>`).pricing;
    const hidden = [
      (inner) => `<span hidden>${inner}</span>`,
      (inner) => `<span style="display:none">${inner}</span>`,
      (inner) => `<template>${inner}</template>`,
      (inner) => `<span style="visibility:hidden">${inner}</span>`,
      (inner) => `<b hidden><i>${inner}</i></b>`,
    ];
    const withheld = [
      // The letters of one mark in fragments with a space between them, and beside a hint that names no amount.
      [(hide) => `817,${hide("гр")} ${hide("н")}170`, "ambiguous"],
      [(hide) => `817,${hide("U")}&nbsp;<i hidden>AH</i>170`, "ambiguous"],
      [(hide) => `817,${hide("ці")} <i hidden>на:</i>170`, "ambiguous"],
      [(hide) => `817,${hide("гр")}<i hidden title="Blue">н</i>170`, "ambiguous"],
      // A number left open by its decimal separator runs on into the digits beyond the edge of the fragment.
      [(hide) => `817 ${hide("ціна 170,")}50`, "ambiguous"],
      [(hide) => `817 ${hide("РРЦ 170.")}50`, "ambiguous"],
      [(hide) => `817 +${hide("₴20,")}50`, "variant"],
      [(hide) => `817 +20,${hide("50 грн")}`, "variant"],
      [(hide) => `817 20${hide(",50 грн")}`, "ambiguous"],
      // A sign, a figure or a second number the cell shows may be what is left of the amount.
      [(hide) => `817,${hide("грн1")}70`, "ambiguous"],
      [(hide) => `817 +${hide("20 грн")}`, "variant"],
      [(hide) => `817 20${hide(" доплата")}`, "variant"],
      [(hide) => `817 20${hide("170 грн")}`, "ambiguous"],
      [(hide) => `+50${hide("170 грн")}`, "ambiguous"],
    ];
    const kept = [
      [(hide) => `${hide('170 <abbr title="Українська гривня">грн</abbr>')}817`, "817", "ambiguous"],
      [(hide) => `817 ${hide("ціна 170,50")}`, "817", "ambiguous"],
      [(hide) => `${hide("РРЦ 170")}817`, "817", "ambiguous"],
      [(hide) => `00817-Z${hide("+20,50 грн")}`, "00817-Z", "variant"],
      [(hide) => `817${hide("UAH<b>test</b>")}`, "817", "card"],
      [(hide) => `817${hide("UAH<i>te</i>st")}`, "817", "card"],
      [(hide) => `817 20${hide("опис")}`, "817 20", "card"],
      [(hide) => `+50${hide("опт")}`, "+50", "card"],
      [(hide) => `арт. 817${hide("170 грн")}`, "арт. 817", "ambiguous"],
    ];
    // A hint that names a part of an amount counts as text that is not rendered, whatever its own tag holds.
    const hinted = [
      '817,<span hidden title="грн">x</span>170',
      '817,<span hidden title="грн">old</span>170',
      '817,<span hidden alt="₴">опис товару</span>170',
      '817,<span hidden title="грн"></span>170',
      '817<span title="грн">170</span>',
      '817,<img alt="грн">170',
      '817<i title="РРЦ"></i> 170',
      '<span hidden title="грн">x</span>817',
      '817<span title="170 грн"></span> 20',
    ];
    const hintKept = [
      ['817<span title="грн 170"></span>', "817", "ambiguous"],
      ['<img alt="РРЦ: 170">817', "817", "ambiguous"],
      ['817,<span hidden title="Blue">x</span>170', "817,170", "card"],
      ['817<span title="Blue 150">x</span>', "817x", "card"],
    ];
    for (const headers of columnOrders) {
      for (const hide of hidden) {
        for (const [cell, pricing] of withheld) assert.deepEqual(readSku(headers, cell(hide)), ["read", pricing, firstUnchecked], cell(hide));
        for (const [cell, code, pricing] of kept) {
          assert.deepEqual(readSku(headers, cell(hide)), ["read", pricing, [[code, "verified"], ["900", "verified"]]], cell(hide));
        }
      }
      for (const sku of hinted) assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", firstUnchecked], sku);
      for (const [sku, code, pricing] of hintKept) assert.deepEqual(readSku(headers, sku), ["read", pricing, [[code, "verified"], ["900", "verified"]]], sku);
    }
    for (const hide of hidden) {
      // One surcharge that names its price word stays one across text that is not rendered and names no amount.
      for (const [note, pricing] of [
        [`ціна +20,${hide("x")}50 грн`, "variant"],
        [`ціна: +20${hide("опис")},50 грн`, "variant"],
        [`ціна +20,${hide("x")}50 грн, РРЦ 170`, "ambiguous"],
        [`за 170 ${hide("гр")} ${hide("н")}`, "ambiguous"],
        [`за 170 ${hide("оп")} ${hide("ис")}`, "card"],
      ]) {
        assert.deepEqual(noteLevel(note), ["read", pricing, bothKept], note);
        assert.equal(loose(note), pricing, note);
      }
    }
    for (const sku of [withheld[0][0](hidden[0]), withheld[9][0](hidden[0]), hinted[0], hinted[4]]) {
      assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}</td>`, columnOrders[0]), ["ambiguous", [null], ["ambiguous", [null, "review"]]], sku);
    }
    const sign = withheld[10][0](hidden[0]);
    assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sign}</td>`, columnOrders[0]), ["variant", [null], ["variant", [null, "review"]]]);
    const whole = hintKept[0][0];
    assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${whole}</td>`, columnOrders[0]), ["ambiguous", ["817"], ["ambiguous", ["817", "verified"]]]);
  });

  test("dealer variants read a price word by all its letters whichever of them show, let no hint part a word, and give no SKU where hidden figures of an amount run on into the figures a code shows", () => {
    const loose = (markup) => readTable(`<div class="options-category">${optionRadio(2300, 5126, "Blue")} ${markup}</div>`).pricing;
    const hidden = [
      (inner) => `<span hidden>${inner}</span>`,
      (inner) => `<span style="display:none">${inner}</span>`,
      (inner) => `<template>${inner}</template>`,
      (inner) => `<span style="visibility:hidden">${inner}</span>`,
      (inner) => `<b hidden><i>${inner}</i></b>`,
    ];
    const withheld = [
      // A price word of which the cell shows only some letters still makes an amount with the digits beside it.
      [(hide) => `817 гр${hide("н")}`, "ambiguous"],
      [(hide) => `817 г${hide("р")}н`, "ambiguous"],
      [(hide) => `817 ${hide("г")}рн`, "ambiguous"],
      [(hide) => `817 UA${hide("H")}`, "ambiguous"],
      [(hide) => `${hide("U")}AH 817`, "ambiguous"],
      [(hide) => `ці${hide("на")} 817`, "ambiguous"],
      [(hide) => `Р${hide("Р")}Ц: 817`, "ambiguous"],
      [(hide) => `817 ${hide("170 г")}рн`, "ambiguous"],
      [(hide) => `допл${hide("ата")} 817`, "variant"],
      [(hide) => `817 +20 гр${hide("н")}`, "variant"],
      // Inside a code, the last hidden figures of an amount run straight on into the figures shown after them.
      [(hide) => `8${hide("грн1")}17`, "ambiguous"],
      [(hide) => `8${hide("UAH1")}17`, "ambiguous"],
      [(hide) => `8${hide("₴1")}17`, "ambiguous"],
      [(hide) => `8${hide("опт<br>ціна 170")}17`, "ambiguous"],
      [(hide) => `8${hide("РРЦ: 1")}17`, "ambiguous"],
      [(hide) => `8${hide("грн")}<i hidden>1</i>17`, "ambiguous"],
      [(hide) => `AB ${hide("грн1")}17`, "ambiguous"],
      [(hide) => `AB-${hide("ціна 170")}817`, "ambiguous"],
      [(hide) => `8${hide("доплата 20")}17`, "variant"],
    ];
    const kept = [
      // An amount with an end of its own, or one before the whole code, leaves the code as it shows.
      [(hide) => `8${hide("170 грн<br>опт")}17`, "817", "ambiguous"],
      [(hide) => `8${hide("170 грн")}17`, "817", "ambiguous"],
      [(hide) => `8${hide("ціна 170<br>опт")}17`, "817", "ambiguous"],
      [(hide) => `${hide("РРЦ 170")}817`, "817", "ambiguous"],
      [(hide) => `${hide("грн1")}817`, "817", "ambiguous"],
      [(hide) => `817${hide("170 грн")}`, "817", "ambiguous"],
      [(hide) => `817${hide("грн1")}`, "817", "ambiguous"],
      [(hide) => `8${hide("опис")}17`, "817", "card"],
      [(hide) => `8${hide("1")}17`, "817", "card"],
      // Letters side by side are one word that names no price, whatever tag or hint stands among them.
      [(hide) => `817${hide('UAH<b title="Blue">test</b>')}`, "817", "card"],
      [(hide) => `817${hide('UAH<b alt="Blue">test</b>')}`, "817", "card"],
      [(hide) => `817,${hide("грн")}<i hidden>x</i>170`, "817,170", "card"],
      [(hide) => `817,${hide("UAH")}<i hidden>AH</i>170`, "817,170", "card"],
    ];
    // A hint leaves the word its tag stands in as it is written, whatever the hint names.
    const hinted = [
      '817 гр<span hidden title="грн">н</span>',
      '817 гр<span hidden alt="грн">н</span>',
      '817 гр<img alt="грн"><span hidden>н</span>',
      '817 г<span hidden title="₴">р</span>н',
      'UA<span hidden title="UAH">H</span> 817',
      '817 гр<span hidden title="Blue">н</span>',
      'ці<span hidden title="ціна">на</span> 817',
      '8<span hidden title="грн">1</span>17',
    ];
    const hintKept = [
      ['817UAH<b title="Blue">test</b>', "817UAHtest", "card"],
      ['817UAH<i alt="Blue 150">te</i>st', "817UAHtest", "card"],
      ['8<span hidden title="Blue">1</span>17', "817", "card"],
    ];
    for (const headers of columnOrders) {
      for (const hide of hidden) {
        for (const [cell, pricing] of withheld) assert.deepEqual(readSku(headers, cell(hide)), ["read", pricing, firstUnchecked], cell(hide));
        for (const [cell, code, pricing] of kept) {
          assert.deepEqual(readSku(headers, cell(hide)), ["read", pricing, [[code, "verified"], ["900", "verified"]]], cell(hide));
        }
      }
      for (const sku of hinted) assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", firstUnchecked], sku);
      for (const [sku, code, pricing] of hintKept) assert.deepEqual(readSku(headers, sku), ["read", pricing, [[code, "verified"], ["900", "verified"]]], sku);
    }
    // In a note a hint that names a currency or a price word counts where it stands, as the hidden word would.
    for (const [note, pricing] of [
      ['за <span hidden title="грн">x</span>170', "ambiguous"],
      ['за <span hidden alt="грн">x</span>170', "ambiguous"],
      ['за <img alt="₴">170', "ambiguous"],
      ['за 170 <span hidden title="UAH">опис</span>', "ambiguous"],
      ['<span hidden title="ціна">x</span> 170', "ambiguous"],
      ['за <b title="грн"></b>170, +20 грн', "ambiguous"],
      ['за 170 гр<span hidden title="грн">н</span>', "ambiguous"],
      ["за <span hidden>грн</span>170", "ambiguous"],
      ['за <span hidden title="Blue">x</span>170', "card"],
      ['за <span hidden title="Blue 150">x</span>170', "card"],
      ["за <span hidden>x</span>170", "card"],
      ['+20,<span hidden title="Blue">x</span>50 грн', "variant"],
      // Beside a surcharge a price word that begins a hidden fragment names a number of its own, as it does alone.
      ["<i hidden>old</i><span hidden>ціна 170</span>", "ambiguous"],
      ["+20 грн <i hidden>old</i><span hidden>ціна 170</span>", "ambiguous"],
      ['+20 грн <i hidden>old</i><span hidden title="Blue">ціна 170</span>', "ambiguous"],
      ['<i hidden>old</i><span hidden alt="Blue">РРЦ: 1</span> +20 грн', "ambiguous"],
      ["+20 грн <span hidden>oldціна 170</span>", "variant"],
      ["+20 грн <i hidden>old</i><span hidden>опис 170</span>", "variant"],
    ]) {
      assert.deepEqual(noteLevel(note), ["read", pricing, bothKept], note);
      assert.equal(loose(note), pricing, note);
    }
    for (const sku of [withheld[0][0](hidden[0]), withheld[10][0](hidden[0]), withheld[13][0](hidden[0]), hinted[0]]) {
      assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}</td>`, columnOrders[0]), ["ambiguous", [null], ["ambiguous", [null, "review"]]], sku);
    }
    const apart = kept[0][0](hidden[0]);
    assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${apart}</td>`, columnOrders[0]), ["ambiguous", ["817"], ["ambiguous", ["817", "verified"]]]);
  });

  test("dealer variants read a hidden number whole with the currency shown after it, a price word and a price hint each by itself, and one surcharge that ends in what the cell shows", () => {
    const loose = (markup) => readTable(`<div class="options-category">${optionRadio(2300, 5126, "Blue")} ${markup}</div>`).pricing;
    const hidden = [
      (inner) => `<span hidden>${inner}</span>`,
      (inner) => `<span style="display:none">${inner}</span>`,
      (inner) => `<template>${inner}</template>`,
      (inner) => `<span style="visibility:hidden">${inner}</span>`,
      (inner) => `<b hidden><i>${inner}</i></b>`,
    ];
    // Inside a code a hidden number runs on into the figures shown after it by all its figures, whatever parts them.
    const withheld = [
      [(hide) => `8${hide("ціна 170,5")}0`, "ambiguous"],
      [(hide) => `8${hide("ціна 170.5")}0`, "ambiguous"],
      [(hide) => `8${hide("грн170,5")}0`, "ambiguous"],
      [(hide) => `8${hide("UAH 1 700")}0`, "ambiguous"],
      [(hide) => `8${hide("грн1")}<i hidden>7</i>0`, "ambiguous"],
      [(hide) => `8${hide("ціна 1")}<i hidden>7</i>0`, "ambiguous"],
      [(hide) => `8${hide("UAH1")}<i hidden>7</i>0`, "ambiguous"],
      [(hide) => `8${hide("РРЦ: 1")}<i hidden>7</i><u hidden>,5</u>0`, "ambiguous"],
      [(hide) => `8${hide("доплата 20,5")}0`, "variant"],
    ];
    const kept = [
      [(hide) => `8${hide("ціна 170,5<br>")}0`, "ambiguous"],
      [(hide) => `${hide("ціна 170,5")}80`, "ambiguous"],
      [(hide) => `${hide("грн1")}<i hidden>7</i>80`, "ambiguous"],
      [(hide) => `8${hide("170,5 грн")}0`, "ambiguous"],
      [(hide) => `8${hide("1")}<i hidden>7</i>0`, "card"],
      [(hide) => `8${hide("опис 1,5")}0`, "card"],
    ];
    // A currency or a percent sign shown right after a hidden amount is the end of that amount, as a sign shown before it is.
    const units = [
      [(hide) => `${hide("ціна 170")} грн`, "ambiguous"],
      [(hide) => `AB ${hide("ціна 20")} UAH`, "ambiguous"],
      [(hide) => `817 ${hide("ціна 20")}%`, "ambiguous"],
      [(hide) => `AB ${hide("ціна 1 700,50")} грн`, "ambiguous"],
      [(hide) => `AB ${hide("грн1")}<i hidden>7</i> грн`, "ambiguous"],
      [(hide) => `${hide("ціна +20")} грн`, "variant"],
      [(hide) => `817 ${hide("ціна +20")}%`, "variant"],
      [(hide) => `817 ${hide("РРЦ: +20,50")}%`, "variant"],
      [(hide) => `AB ${hide("доплата 20")}%`, "variant"],
    ];
    const unitKept = [
      [(hide) => `AB ${hide("ціна 170 грн")}`, "AB", "ambiguous"],
      [(hide) => `AB-817 ${hide("ціна 170")}`, "AB-817", "ambiguous"],
      [(hide) => `817 ${hide("ціна 20 грн")}`, "817", "ambiguous"],
      [(hide) => `AB${hide("1")}%`, "AB%", "card"],
      [() => "AQUAH2O-817", "AQUAH2O-817", "card"],
    ];
    const first = (code) => [[code, "verified"], ["900", "verified"]];
    for (const headers of columnOrders) {
      for (const hide of hidden) {
        for (const [cell, pricing] of [...withheld, ...units]) assert.deepEqual(readSku(headers, cell(hide)), ["read", pricing, firstUnchecked], cell(hide));
        for (const [cell, pricing] of kept) assert.deepEqual(readSku(headers, cell(hide)), ["read", pricing, first("80")], cell(hide));
        for (const [cell, code, pricing] of unitKept) assert.deepEqual(readSku(headers, cell(hide)), ["read", pricing, first(code)], cell(hide));
      }
      for (const attr of ["title", "alt"]) {
        // The letters of a word count with its hint absent, and a price hint counts in place of the letters it stands on.
        for (const sku of [
          `ці<p hidden ${attr}="грн">на</p> 170`,
          `ці<span hidden ${attr}="грн">на</span> 170`,
          `ці<span hidden ${attr}="170 грн">на</span> 817`,
          `гр<span hidden ${attr}="грн">н:</span>170`,
          `гр<span hidden ${attr}="ціна">н:</span>170`,
          `817 <span hidden ${attr}="ціна">г</span>рн`,
          `817 <span hidden ${attr}="170 грн">г</span>рн`,
          `817 <span hidden ${attr}="грн">г</span>рн`,
          `817 <span hidden ${attr}="Blue">г</span>рн`,
          `817 г<span hidden ${attr}="РРЦ">р</span>н`,
          `<span hidden ${attr}="170 грн">U</span>AH 817`,
          `817 <i ${attr}="ціна"></i><span hidden>г</span>рн`,
          `<span hidden ${attr}="170">x</span> гр<u hidden>н</u>`,
          `8<span hidden ${attr}="ціна 170">1</span>17`,
        ]) {
          assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", firstUnchecked], sku);
        }
        for (const [sku, code, pricing] of [
          [`гр<span hidden ${attr}="Blue">н:</span>170`, "гр170", "card"],
          [`гр<span hidden ${attr}="Blue 150">н:</span>170`, "гр170", "card"],
          [`817<span hidden ${attr}="170 грн">x</span>`, "817", "ambiguous"],
          [`817 <span hidden ${attr}="ціна 170">опис</span>`, "817", "ambiguous"],
          [`817UAH<span hidden ${attr}="Blue">te</span>st`, "817UAHst", "card"],
        ]) {
          assert.deepEqual(readSku(headers, sku), ["read", pricing, first(code)], sku);
        }
      }
    }
    for (const attr of ["title", "alt"]) {
      for (const [note, pricing] of [
        [`гр<span hidden ${attr}="грн">н:</span>170`, "ambiguous"],
        [`ці<p hidden ${attr}="грн">на</p> 170`, "ambiguous"],
        [`за 170 <span hidden ${attr}="ціна">г</span>рн`, "ambiguous"],
        [`гр<span hidden ${attr}="Blue">н:</span>170`, "card"],
        // A signed amount that ends in the currency shown after it is one surcharge, whatever fragment holds its figures.
        [`<i hidden>old</i><span hidden ${attr}="Blue">ціна +20,50</span> грн`, "variant"],
        [`<i hidden>old</i><span hidden ${attr}="Blue">ціна +20,50</span> грн та 170 грн`, "ambiguous"],
        [`+20 грн <i hidden>old</i><span hidden ${attr}="Blue">ціна 170</span> грн`, "ambiguous"],
      ]) {
        assert.deepEqual(noteLevel(note), ["read", pricing, bothKept], note);
        assert.equal(loose(note), pricing, note);
      }
    }
    for (const [hide, before] of hidden.slice(0, 3).flatMap((hide) => [[hide, "<i hidden>old</i>"], [hide, ""]])) {
      for (const [note, pricing] of [
        [`${before}${hide("ціна +20")} грн`, "variant"],
        [`${before}${hide("ціна +20")}грн`, "variant"],
        [`${before}${hide("ціна +20")} UAH`, "variant"],
        [`${before}${hide("ціна +20")}%`, "variant"],
        [`${before}${hide("ціна +20 грн")}`, "variant"],
        [`${before}${hide("РРЦ: +20,50")} ₴`, "variant"],
        [`${before}${hide("ціна +20")} грн та 170 грн`, "ambiguous"],
        [`${before}${hide("ціна +20 грн")} та 170 грн`, "ambiguous"],
        [`170 грн, ${before}${hide("ціна +20")} грн`, "ambiguous"],
        [`${before}${hide("ціна 170")} грн`, "ambiguous"],
        [`${before}${hide("ціна +20")} шт`, "ambiguous"],
        [`+20 грн ${before}${hide("ціна 170")}`, "ambiguous"],
        [`+20 грн ${before}${hide("ціна 170")} грн`, "ambiguous"],
        [`${before}${hide("ціна +20")} грн, РРЦ 170`, "ambiguous"],
      ]) {
        assert.deepEqual(noteLevel(note), ["read", pricing, bothKept], note);
        assert.equal(loose(note), pricing, note);
      }
    }
    const signed = "817 +<span hidden>x</span><i hidden>7</i> грн";
    for (const headers of columnOrders) assert.deepEqual(readSku(headers, signed), ["read", "variant", firstUnchecked], signed);
    for (const sku of [
      withheld[0][0](hidden[0]),
      withheld[4][0](hidden[0]),
      units[0][0](hidden[0]),
      units[1][0](hidden[0]),
      'ці<p hidden title="грн">на</p> 170',
      '817 <span hidden title="ціна">г</span>рн',
    ]) {
      assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}</td>`, columnOrders[0]), ["ambiguous", [null], ["ambiguous", [null, "review"]]], sku);
    }
  });

  test("dealer variants end a hidden price at the end of its line, keep a word that only begins like a currency, give no SKU where a currency shows in part or a price hint stands on its hidden letters, and take one surcharge whose fraction the cell shows", () => {
    const loose = (markup) => readTable(`<div class="options-category">${optionRadio(2300, 5126, "Blue")} ${markup}</div>`).pricing;
    const first = (code) => [[code, "verified"], ["900", "verified"]];
    const lines = [
      (inner) => `<div hidden>${inner}</div>`,
      (inner) => `<p hidden>${inner}</p>`,
      (inner) => `<span hidden>${inner}<br></span>`,
      (inner) => `<span style="display:none"><div>${inner}</div></span>`,
      (inner) => `<template><p>${inner}</p></template>`,
    ];
    const inline = [
      (inner) => `<span hidden>${inner}</span>`,
      (inner) => `<span style="display:none">${inner}</span>`,
      (inner) => `<b hidden><i>${inner}</i></b>`,
    ];
    const hidden = [...inline, (inner) => `<template>${inner}</template>`, (inner) => `<span style="visibility:hidden">${inner}</span>`];
    const figures = ["<i hidden>7</i>0", "<i hidden>7</i><u hidden>,5</u>0"];
    for (const headers of columnOrders) {
      // The end of a hidden line or block ends the number of its price: only inside one line do hidden figures run on.
      for (const price of ["ціна 170", "грн1", "UAH 1 700", "РРЦ: 170,5"]) {
        for (const tail of figures) {
          for (const line of lines) assert.deepEqual(readSku(headers, `8${line(price)}${tail}`), ["read", "ambiguous", first("80")], `8${line(price)}${tail}`);
          for (const hide of inline) assert.deepEqual(readSku(headers, `8${hide(price)}${tail}`), ["read", "ambiguous", firstUnchecked], `8${hide(price)}${tail}`);
        }
      }
      const lastLine = "8<span hidden>опт<br>ціна 170</span><i hidden>7</i>0";
      assert.deepEqual(readSku(headers, lastLine), ["read", "ambiguous", firstUnchecked], lastLine);

      // The letters shown after hidden figures are a word of the code unless they are a whole currency.
      for (const [sku, code] of [
        ["817<span hidden>old1</span>UAHtest", "817UAHtest"],
        ["817<span hidden>old1</span>грнx", "817грнx"],
        ["817<span hidden>170</span>UAHtest", "817UAHtest"],
        ["817 <div hidden>old1</div>UAHtest", "817 UAHtest"],
      ]) {
        assert.deepEqual(readSku(headers, sku), ["read", "card", first(code)], sku);
      }
      for (const sku of ["AB <span hidden>old1</span> UAH", "AB <span hidden>old1</span>₴test", "817<span hidden>old1</span>UAH"]) {
        assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", firstUnchecked], sku);
      }

      // A currency that shows in part after a hidden amount is the end of that amount.
      for (const hide of hidden) {
        for (const sku of [
          `${hide("ціна 170")} гр<i hidden>н</i>`,
          `${hide("ціна 170")} г<i hidden>рн</i>`,
          `${hide("ціна 170")} UA<i hidden>H</i>`,
          `AB ${hide("грн1")} гр<i hidden>н</i>`,
          `817 ${hide("ціна 170,5")}гр<u hidden>н</u>`,
          `${hide("ціна 170")} гр<i hidden>x</i>н`,
          `AB ${hide("ціна 20")} UAH<i hidden>test</i>`,
        ]) {
          assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", firstUnchecked], sku);
        }
      }

      for (const attr of ["title", "alt"]) {
        // A hidden currency makes an amount with the digits shown before it under a hint that holds no figure.
        for (const sku of [
          `817 <span hidden ${attr}="ціна">гр</span><i hidden>н</i>`,
          `817 <span hidden ${attr}="ціна">грн</span>`,
          `817<span hidden><b ${attr}="РРЦ"></b>грн</span>`,
          `817 <span hidden ${attr}="РРЦ">UA</span><i hidden>H</i>`,
          `817 <span hidden ${attr}="Blue">гр</span><i hidden>н</i>`,
        ]) {
          assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", firstUnchecked], sku);
        }
        for (const [sku, pricing] of [
          [`817<span hidden ${attr}="ціна">170 гр</span><i hidden>н</i>`, "ambiguous"],
          // The figures of a hint and the hidden currency under it are an amount that stands whole.
          [`817<span hidden ${attr}="170">гр</span><i hidden>н</i>`, "ambiguous"],
          [`817 <span hidden ${attr}="Blue">опис</span>`, "card"],
        ]) {
          assert.deepEqual(readSku(headers, sku), ["read", pricing, first("817")], sku);
        }
      }
    }
    for (const [hide, before] of inline.flatMap((hide) => [[hide, "<i hidden>old</i>"], [hide, ""]])) {
      for (const [note, pricing] of [
        // A signed number a hidden fragment leaves open at its decimal separator ends in the figures shown after it.
        [`${before}${hide("ціна +20,")}50 грн`, "variant"],
        [`${before}${hide("ціна +20.")}50 UAH`, "variant"],
        [`${before}${hide("ціна +20")},50 грн`, "variant"],
        [`${before}${hide("РРЦ: +20,")}50%`, "variant"],
        [`${before}${hide("ціна +20,")}<b>5</b>0 грн`, "variant"],
        [`${before}${hide("ціна +20,")}50 грн та 170 грн`, "ambiguous"],
        [`170 грн, ${before}${hide("ціна +20,")}50 грн`, "ambiguous"],
        [`${before}${hide("ціна +20,")}50 грн, РРЦ 170`, "ambiguous"],
        [`${before}${hide("ціна 170 +20,")}50 грн`, "ambiguous"],
        [`${before}${hide("ціна 20,")}50 грн`, "ambiguous"],
        [`${before}${hide("ціна +20,")}50 шт`, "ambiguous"],
        [`${before}<div hidden>ціна +20,</div>50 грн`, "ambiguous"],
      ]) {
        assert.deepEqual(noteLevel(note), ["read", pricing, bothKept], note);
        assert.equal(loose(note), pricing, note);
      }
    }
    const ended = "8<div hidden>ціна 170</div><i hidden>7</i>17";
    assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${ended}</td>`, columnOrders[0]), ["ambiguous", ["817"], ["ambiguous", ["817", "verified"]]], ended);
    for (const sku of ["<span hidden>ціна 170</span> гр<i hidden>н</i>", '817 <span hidden title="ціна">гр</span><i hidden>н</i>']) {
      assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}</td>`, columnOrders[0]), ["ambiguous", [null], ["ambiguous", [null, "review"]]], sku);
    }
  });

  test("dealer variants give no SKU where a hidden price leaves the last letters of its currency shown, keep a word that runs on past the letters of a currency, and read the recommended price label across a line inside it", () => {
    const first = (code) => [[code, "verified"], ["900", "verified"]];
    const inline = [
      (inner) => `<span hidden>${inner}</span>`,
      (inner) => `<span style="display:none">${inner}</span>`,
      (inner) => `<b hidden><i>${inner}</i></b>`,
    ];
    const hidden = [...inline, (inner) => `<template>${inner}</template>`, (inner) => `<span style="visibility:hidden">${inner}</span>`];
    for (const headers of columnOrders) {
      for (const hide of hidden) {
        // The letters a currency ends in, shown after a hidden amount that holds its first letters, are the end of that amount.
        for (const sku of [
          `${hide("ціна 170 гр")}н`,
          `${hide("ціна 170 г")}рн`,
          `${hide("ціна 170 UA")}H`,
          `${hide("ціна 170 U")}AH`,
          `${hide("ціна 170гр")}н`,
          `AB ${hide("ціна 170 гр")}н 5`,
          `817 ${hide("РРЦ: 170,5 г")}рн`,
          `${hide("ціна 170 г")}рн<i hidden>x</i>`,
          `${hide("170 гр")}н`,
          // The currency shown in part or whole after the amount, as before.
          `${hide("ціна 170")} гр<i hidden>н</i>`,
          `817${hide("ціна 170")}UA<i hidden>H</i>`,
          `817${hide("ціна 170")}UA<i hidden>H</i> test`,
          `AB ${hide("ціна 20")} UAH<i hidden>test</i>`,
        ]) {
          assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", firstUnchecked], sku);
        }
        for (const [sku, code] of [
          // A currency that is hidden whole ends its amount: the code beside it stays.
          [`${hide("ціна 170 грн")}817`, "817"],
          [`${hide("ціна 170 гр")}<i hidden>н</i>817`, "817"],
          [`817${hide("170 грн")}`, "817"],
          [`${hide("ціна 170 грн")} AB`, "AB"],
          // Letters that run on past those of a currency, shown or not, are one word of the code.
          [`817${hide("ціна 170")}UA<i hidden>H</i>test`, "817UAtest"],
          [`817${hide("ціна 170")}UAHtest`, "817UAHtest"],
          [`817${hide("ціна 170")}UAH<i hidden>x</i>test`, "817UAHtest"],
          [`${hide("ціна 170")} гр<i hidden>н</i>x`, "грx"],
          [`${hide("ціна 170 гр")}нx`, "нx"],
        ]) {
          assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", first(code)], sku);
        }
      }
      assert.deepEqual(readSku(headers, "817UAHtest"), ["read", "card", first("817UAHtest")]);
      // The end of a hidden line or block parts the letters before it from those shown after it.
      for (const sku of ["<div hidden>ціна 170 гр</div>н", "<span hidden>ціна 170 гр<br></span>н"]) {
        assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", first("н")], sku);
      }

      for (const price of ["Р<br>РЦ 170", "РР<br>Ц: 170", "Р<br>Р<br>Ц 170,5", "Р<br> Р Ц 1 700"]) {
        for (const tail of ["0", "17", "<i hidden>7</i>0"]) {
          const code = `8${tail.replace(/<i hidden>7<\/i>/, "")}`;
          // The figures of the price and those shown after them stand on one line: the label is read across the line inside it.
          for (const hide of inline) assert.deepEqual(readSku(headers, `8${hide(price)}${tail}`), ["read", "ambiguous", firstUnchecked], `8${hide(price)}${tail}`);
          // A line or a block that ends after the price still ends its number.
          for (const line of [`<span hidden>${price}<br></span>`, `<div hidden>${price}</div>`]) {
            assert.deepEqual(readSku(headers, `8${line}${tail}`), ["read", "ambiguous", first(code)], `8${line}${tail}`);
          }
        }
      }
      assert.deepEqual(readSku(headers, "8<span hidden>Р<p>РЦ 170</p></span>17"), ["read", "ambiguous", first("817")]);
      for (const sku of ["817. <span hidden>Р<br>РЦ:</span> 170", "8<span hidden>Р<br>РЦ</span>17", "8<div hidden>Р<br>РЦ</div>17"]) {
        assert.deepEqual(readSku(headers, sku), ["read", "ambiguous", firstUnchecked], sku);
      }
    }
    for (const sku of ["<span hidden>ціна 170 гр</span>н", "8<span hidden>Р<br>РЦ 170</span>17"]) {
      assert.deepEqual(cutSku(`<tr><td>${sku}</td>`), ["ambiguous", [], ["ambiguous", ["817", "verified"]]], sku);
      assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${sku}</td>`, columnOrders[0]), ["ambiguous", [null], ["ambiguous", [null, "review"]]], sku);
    }
    const ended = "8<span hidden>Р<br>РЦ 170<br></span>17";
    assert.deepEqual(cutSku(`<tr><td>Синий</td><td>${ended}</td>`, columnOrders[0]), ["ambiguous", ["817"], ["ambiguous", ["817", "verified"]]], ended);
  });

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
