import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const {
  brandKey,
  containsBrand,
  findBannedCategory,
  findBrand,
  ineligibilityReasons,
  isEligible,
  toList,
} = require("../src/supplier-watch/rules.js");

const SITE = "https://opt.kalyanchik.ua";
const BANNED = ["Hi-tech", "T-Hookah", "2x2 hookah", "Amy", "Sky Hookah", "Khalil Mamoon", "Easy blow"];
const codes = (reasons) => reasons.map((reason) => reason.code);

describe("brand spelling", () => {
  test("ignores case, spaces, hyphens and punctuation", () => {
    for (const spelling of ["Hi-tech", "HiTech", "hi tech", "HI-TECH", "Hi Tech!"]) {
      assert.equal(brandKey(spelling), "hitech", spelling);
      assert.ok(containsBrand(spelling, "Hi-tech"), spelling);
      assert.ok(containsBrand("Hi-tech", spelling), spelling);
    }
    assert.ok(containsBrand("Кальян HiTech Square", "hi tech"));
    assert.ok(containsBrand("Кальян Hi-Tech Square", "HiTech"));
    assert.ok(containsBrand("T-HOOKAH", "t hookah"));
    assert.ok(containsBrand("2X2 Hookah Bomb", "2x2 hookah"));
    assert.ok(containsBrand("Кальян Khalil-Mamoon Classic", "Khalil Mamoon"));
  });

  test("a longer brand name contains a banned brand only as whole words", () => {
    assert.ok(containsBrand("AMY Deluxe", "Amy"));
    assert.ok(containsBrand("Кальян Amy Deluxe Unio", "AMY"));
    assert.equal(containsBrand("Amyris", "Amy"), false);
    assert.equal(containsBrand("Кальян Hornetto", "Hornet"), false);
    assert.equal(containsBrand("Sky", "Sky Hookah"), false);
    assert.equal(containsBrand("Kayak", "Kaya"), false);
    assert.equal(containsBrand("", "Amy"), false);
    assert.equal(containsBrand("Amy", ""), false);
    assert.equal(containsBrand(null, "Amy"), false);
  });

  test("words next to each other do not join into a brand", () => {
    assert.equal(containsBrand("Кальян A my style", "Amy"), false);
    assert.equal(containsBrand("Кальян Hor net", "Hornet"), false);
    assert.equal(containsBrand("Кальян hi tech", "hitech"), false);
    assert.equal(containsBrand("T Hookah", "THookah"), true, "a capital letter inside a brand marks a word boundary");
    assert.ok(containsBrand("Кальян (Amy) Deluxe", "Amy"));
    assert.ok(containsBrand("Кальян Amy/Deluxe", "Amy"));
    assert.ok(containsBrand("Кальян Amy.Deluxe", "Amy"));
    assert.ok(containsBrand("Кальян Dr. Smoke", "Dr.Smoke"));
    assert.ok(containsBrand("Кальян Ya-Hya Mini", "yahya"));
    assert.ok(containsBrand("Кальян Hi-Tech Square", "hi tech"));
    assert.ok(containsBrand("Кальян Hi Tech Square", "Hi-tech"));
    assert.ok(containsBrand("Кальян Hi Tech Square", "HiTech"));
    assert.ok(containsBrand("Кальян Khalil Mamoon", "Khalil-Mamoon"));
  });

  test("a brand followed or preceded by a hyphenated word is still found", () => {
    assert.equal(containsBrand("Чаша Tangiers-F15", "Tangiers"), true);
    assert.equal(containsBrand("Кальян Amy-Deluxe 4 Stars", "Amy"), true);
    assert.equal(containsBrand("Yahya-Mini bowl", "Yahya"), true);
    assert.equal(containsBrand("Чаша Hornet\u2013Pro", "Hornet"), true, "en dash");
    assert.equal(containsBrand("Чаша Hornet\u2014Pro", "Hornet"), true, "em dash");
    assert.equal(containsBrand("Чаша Pro-Hornet", "Hornet"), true);
    assert.equal(containsBrand("Кальян A my style", "Amy"), false);
    assert.equal(containsBrand("Кальян Amyris-Deluxe", "Amy"), false);
    for (const spelling of ["Hi-tech", "HiTech", "hi tech", "Hi\u2013tech"]) {
      assert.equal(containsBrand(`Кальян ${spelling} Square`, "HiTech"), true, spelling);
      assert.equal(containsBrand(`Кальян ${spelling} Square`, "Hi-tech"), true, spelling);
    }
    assert.equal(containsBrand("Кальян Ya-Hya Mini", "yahya"), true);
    assert.equal(containsBrand("Кальян Ya\u2013Hya Mini", "Yahya"), true);
    assert.equal(findBrand(["Чаша Tangiers-F15"], ["Tangiers"]), "Tangiers");
  });

  test("lists come from JSON arrays or typed text", () => {
    assert.deepEqual(toList(["Amy", " Kaya ", "", null, { name: "Dud" }]), ["Amy", "Kaya", "Dud"]);
    assert.deepEqual(toList("Amy, Kaya;Dud\nNube"), ["Amy", "Kaya", "Dud", "Nube"]);
    assert.deepEqual(toList(null), []);
    assert.deepEqual(toList({ Amy: true }), []);
    assert.equal(findBrand(["AMY Deluxe"], BANNED), "Amy");
    assert.equal(findBrand(["Hornet"], BANNED), null);
  });
});

describe("banned category URLs", () => {
  const banned = [`${SITE}/accessories/nakladki-dlja-kaljana/`];

  test("match the category and everything below it on the same host", () => {
    assert.equal(findBannedCategory(`${SITE}/accessories/nakladki-dlja-kaljana/`, banned), banned[0]);
    assert.equal(findBannedCategory(`${SITE}/accessories/nakladki-dlja-kaljana`, banned), banned[0]);
    assert.equal(findBannedCategory(`${SITE}/accessories/nakladki-dlja-kaljana/brand-x/?page=2`, banned), banned[0]);
    assert.equal(findBannedCategory(`https://www.opt.kalyanchik.ua/Accessories/nakladki-dlja-kaljana/`, banned), banned[0]);
  });

  test("do not match siblings, other hosts or broken URLs", () => {
    assert.equal(findBannedCategory(`${SITE}/accessories/`, banned), null);
    assert.equal(findBannedCategory(`${SITE}/accessories/nakladki-dlja-kaljana-2/`, banned), null);
    assert.equal(findBannedCategory("https://kalyanchik.ua/accessories/nakladki-dlja-kaljana/", banned), null);
    assert.equal(findBannedCategory("not a url", banned), null);
    assert.equal(findBannedCategory(`${SITE}/accessories/nakladki-dlja-kaljana/`, ["not a url"]), null);
  });
});

describe("item eligibility", () => {
  const settings = {
    bannedBrands: BANNED,
    bannedCategoryUrls: [`${SITE}/accessories/nakladki-dlja-kaljana/`],
    inStockOnlyBrands: ["Yahya"],
  };
  const watch = { listingUrl: `${SITE}/kaljany/`, includeBrands: null, excludeBrands: null, requireInStock: false, trackNew: true };
  const item = (fields) => ({ name: "Кальян Hornet Wing", brand: "Hornet", inStock: true, ...fields });

  const cases = [
    { title: "an ordinary item", item: item({}), watch: {}, expected: [] },
    { title: "a banned brand", item: item({ brand: "HiTech", name: "Кальян HiTech Square" }), watch: {}, expected: ["banned-brand"] },
    { title: "a banned brand spelled differently", item: item({ brand: "AMY Deluxe" }), watch: {}, expected: ["banned-brand"] },
    { title: "a banned brand only in the name", item: item({ brand: null, name: "Кальян Hi Tech Mini" }), watch: {}, expected: ["banned-brand"] },
    {
      title: "a banned category listing",
      item: item({}),
      watch: { listingUrl: `${SITE}/accessories/nakladki-dlja-kaljana/` },
      expected: ["banned-category"],
    },
    { title: "a brand outside includeBrands", item: item({}), watch: { includeBrands: ["Tiaga", "Yahya"] }, expected: ["brand-not-included"] },
    { title: "a brand inside includeBrands", item: item({ brand: "TIAGA" }), watch: { includeBrands: "tiaga, yahya" }, expected: [] },
    {
      title: "includeBrands falls back to the name without a brand",
      item: item({ brand: null, name: "Чаша Tiaga Bowl" }),
      watch: { includeBrands: ["Tiaga"] },
      expected: [],
    },
    { title: "a brand in excludeBrands", item: item({}), watch: { excludeBrands: ["hornet"] }, expected: ["brand-excluded"] },
    { title: "out of stock when stock is required", item: item({ inStock: false }), watch: { requireInStock: true }, expected: ["out-of-stock"] },
    { title: "unknown stock when stock is required", item: item({ inStock: null }), watch: { requireInStock: true }, expected: ["out-of-stock"] },
    { title: "out of stock when stock is not required", item: item({ inStock: false }), watch: {}, expected: [] },
    { title: "a watch that does not track new items", item: item({}), watch: { trackNew: false }, expected: ["not-tracking-new"] },
    {
      title: "an in-stock-only brand out of stock",
      item: item({ brand: "YAHYA", name: "Кальян Yahya Mini", inStock: false }),
      watch: {},
      expected: ["brand-in-stock-only"],
    },
    {
      title: "an in-stock-only brand with unknown stock",
      item: item({ brand: null, name: "Уголь Coco Yahya", inStock: null }),
      watch: {},
      expected: ["brand-in-stock-only"],
    },
    { title: "an in-stock-only brand in stock", item: item({ brand: "Yahya", inStock: true }), watch: {}, expected: [] },
    {
      title: "several reasons at once",
      item: item({ brand: "T-HOOKAH", inStock: false }),
      watch: { requireInStock: true, excludeBrands: ["t hookah"] },
      expected: ["banned-brand", "brand-excluded", "out-of-stock"],
    },
  ];

  for (const { title, item: candidate, watch: overrides, expected } of cases) {
    test(title, () => {
      const reasons = ineligibilityReasons(candidate, { watch: { ...watch, ...overrides }, settings });
      assert.deepEqual(codes(reasons), expected);
      assert.equal(isEligible(candidate, { watch: { ...watch, ...overrides }, settings }), expected.length === 0);
    });
  }

  test("reasons name the matched rule", () => {
    const [reason] = ineligibilityReasons(item({ brand: "AMY Deluxe" }), { watch, settings });
    assert.deepEqual(reason, { code: "banned-brand", value: "Amy" });
  });

  test("the in-stock-only reason names the matched brand", () => {
    const reasons = ineligibilityReasons(item({ brand: "Ya-Hya", inStock: false }), { watch, settings: { inStockOnlyBrands: "yahya" } });
    assert.deepEqual(reasons, [{ code: "brand-in-stock-only", value: "yahya" }]);
  });

  test("missing settings and watch fields allow everything", () => {
    assert.deepEqual(ineligibilityReasons(item({})), []);
    assert.deepEqual(ineligibilityReasons(item({}), { watch: {}, settings: { bannedBrands: null } }), []);
  });
});
