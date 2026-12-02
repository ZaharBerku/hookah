import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const {
  flavourKey,
  findPairGroups,
  formatReport,
  mergeTemplate,
  decideBackfill,
  validateMergeList,
  planMerge,
  parseArgs,
} = require("../scripts/lib/tobacco-weights.js");
const { groupFieldsOf, pickGroupField, mostCommonKey } = require("../src/api/product/utils/group-key.js");

const tobaccoComponent = require("../src/components/products/tobacco.json");
const hookahComponent = require("../src/components/products/hookah.json");

describe("group key fields", () => {
  test("the weight of a tobacco product is never a group target", () => {
    assert.deepEqual(groupFieldsOf(tobaccoComponent), [{ name: "tobacco", target: "api::tobacco.tobacco" }]);
    assert.ok(tobaccoComponent.attributes.weight, "the tobacco component has a weight relation");
  });

  test("the category picks the field, and the fallback takes the first chosen group field", () => {
    const fields = groupFieldsOf(hookahComponent);
    const component = { hookah: { documentId: "h" }, tobacco: { documentId: "t" } };
    assert.equal(pickGroupField(fields, component, "tobacco").name, "tobacco");
    assert.equal(pickGroupField(fields, component, "something else").name, "hookah");
    assert.equal(pickGroupField(fields, { tobacco: { documentId: "t" } }, undefined).name, "tobacco");
  });

  test("a tobacco product with a weight but no tobacco has no group target", () => {
    const fields = groupFieldsOf(tobaccoComponent);
    const withWeight = { weight: { documentId: "w" } };
    assert.equal(pickGroupField(fields, withWeight, "tobacco"), null);
    assert.equal(pickGroupField(fields, withWeight, "weight"), null);
    const both = { tobacco: { documentId: "t" }, weight: { documentId: "w" } };
    assert.equal(pickGroupField(fields, both, "weight").name, "tobacco");
    assert.equal(pickGroupField(fields, both, "Тютюн").name, "tobacco");
  });

  test("the most used key wins and ties go to the lowest key", () => {
    assert.equal(mostCommonKey([5, 7, 7, null]), 7);
    assert.equal(mostCommonKey(["9", 3, "3", 9]), 3);
    assert.equal(mostCommonKey([null, undefined, ""]), null);
    assert.equal(mostCommonKey([]), null);
  });
});

describe("flavour key", () => {
  test("weights of one Swipe flavour named differently get the same key", () => {
    const small = flavourKey("Безтютюнова суміш SWIPE APPLE TART (Яблуневий пиріг) 50 гр.", "Swipe");
    const big = flavourKey("Безнікотинова суміш Swipe Apple Tart (Яблуко Тарт) 100 гр.", "Swipe");
    assert.equal(small, "apple tart");
    assert.equal(big, small);
  });

  test("strips weights written in different ways", () => {
    for (const name of ["Flow Ice Mango 100г", "Flow Ice Mango 250 g", "Flow Ice Mango 100 грам", "Flow Ice Mango 50gr."]) {
      assert.equal(flavourKey(name, "Flow"), "ice mango", name);
    }
  });

  test("keeps numbers that are not weights and drops accents and apostrophes", () => {
    assert.equal(flavourKey("Darkside Code 2 Cherry 100 гр", "Darkside"), "code 2 cherry");
    assert.equal(flavourKey("Must Have Pinkman’s Café 25г", "Must Have"), "pinkmans cafe");
  });

  test("the brand is removed only as a whole phrase and never empties the key", () => {
    assert.equal(flavourKey("Black Burn Black Currant 100 г", "Black Burn"), "black currant");
    assert.equal(flavourKey("Swipe 50 гр", "Swipe"), "swipe");
  });

  test("names without Latin words fall back to all their words", () => {
    assert.equal(flavourKey("Тютюн Яблуко (зелене) 100 г", ""), "тютюн яблуко");
    assert.equal(flavourKey("", "Swipe"), "");
  });
});

const product = (overrides) => ({
  documentId: "p",
  odId: 1,
  name: "",
  status: "published",
  brandDocumentId: "brand-swipe",
  brandName: "Swipe",
  weight: 50,
  weightSource: "product",
  tobaccoDocumentId: "t",
  tobacco: { name: "t", tasteChart: null, strength: "light", tastes: [] },
  ...overrides,
});

describe("pair matching", () => {
  const swipe50 = product({
    documentId: "p50",
    odId: 10,
    name: "Безтютюнова суміш SWIPE APPLE TART (Яблуневий пиріг) 50 гр.",
    weight: 50,
    tobaccoDocumentId: "t50",
    tobacco: { name: "Apple tart 50", tasteChart: { sweet: 3 }, strength: "light", tastes: ["apple"] },
  });
  const swipe100 = product({
    documentId: "p100",
    odId: 7,
    name: "Безнікотинова суміш Swipe Apple Tart (Яблуко Тарт) 100 гр.",
    weight: 100,
    tobaccoDocumentId: "t100",
    tobacco: { name: "Apple tart 100", tasteChart: '{"sweet":3}', strength: "medium", tastes: ["apple", "pie"] },
  });
  const otherBrand = product({
    documentId: "other",
    odId: 11,
    brandDocumentId: "brand-flow",
    brandName: "Flow",
    name: "Flow Apple Tart 100 g",
    tobaccoDocumentId: "t-other",
  });
  const lonely = product({ documentId: "lonely", odId: 12, name: "Swipe Mint 50 гр.", tobaccoDocumentId: "t-mint" });

  test("groups the same flavour of one brand and leaves other brands and singles out", () => {
    const groups = findPairGroups([swipe50, otherBrand, swipe100, lonely]);
    assert.equal(groups.length, 1);
    const [group] = groups;
    assert.equal(group.brand, "Swipe");
    assert.equal(group.flavourKey, "apple tart");
    assert.deepEqual(
      group.products.map((p) => p.documentId),
      ["p50", "p100"]
    );
    assert.deepEqual(group.differences, ["tastes", "strength"]);
    assert.deepEqual(group.notes, []);
    assert.equal(group.survivor, "t100", "the entry with more taste data survives");
  });

  test("flags a repeated weight, a missing weight and groups that already share one entry", () => {
    const [group] = findPairGroups([
      swipe50,
      { ...swipe100, weight: 50 },
      { ...swipe100, documentId: "p-none", odId: 20, weight: null, weightSource: "" },
    ]);
    assert.deepEqual(group.notes, ["weight missing", "same weight twice"]);
    const [merged] = findPairGroups([swipe50, { ...swipe100, tobaccoDocumentId: "t50", tobacco: swipe50.tobacco }]);
    assert.deepEqual(merged.notes, ["already one tobacco entry"]);
    assert.deepEqual(merged.differences, []);
    assert.deepEqual(mergeTemplate([merged]), []);
  });

  test("ties on taste data go to the tobacco of the oldest product", () => {
    const same = { tasteChart: null, strength: "light", tastes: [] };
    const [group] = findPairGroups([
      { ...swipe50, tobacco: { ...same, name: "a" } },
      { ...swipe100, tobacco: { ...same, name: "b" } },
    ]);
    assert.equal(group.survivor, "t100");
    assert.deepEqual(group.differences, []);
  });

  test("the report lists every product of a group in CSV and Markdown", () => {
    const groups = findPairGroups([swipe50, swipe100]);
    const csv = formatReport(groups, "csv").trim().split("\n");
    assert.equal(csv.length, 3);
    assert.match(csv[0], /^group,brand,flavour_key,od_id,product_document_id,name,status,weight,weight_source,tobacco_document_id/);
    assert.match(csv[1], /^1,Swipe,apple tart,10,p50,Безтютюнова суміш SWIPE APPLE TART \(Яблуневий пиріг\) 50 гр\.,published,50,product,t50,/);
    assert.match(csv[1], /"tastes, strength"/);
    const markdown = formatReport(groups, "md").trim().split("\n");
    assert.equal(markdown.length, 4);
    assert.match(markdown[1], /^\| --- \|/);
    assert.deepEqual(mergeTemplate(groups), [{ label: "Swipe / apple tart", survivor: "t100", products: ["p50", "p100"] }]);
  });
});

describe("backfill decision", () => {
  const versions = new Map([
    ["w50", { draft: 1, published: 2 }],
    ["w100", { draft: 3 }],
  ]);
  const decide = (overrides) =>
    decideBackfill({
      hasWeight: false,
      tobaccoRowId: 9,
      tobaccoWeights: [{ documentId: "w50", size: 50 }],
      published: false,
      weightVersions: versions,
      ...overrides,
    });

  test("takes the weight version with the status of the product row", () => {
    assert.deepEqual(decide({}), { action: "set", weightId: 1, size: 50 });
    assert.deepEqual(decide({ published: true }), { action: "set", weightId: 2, size: 50 });
  });

  test("never touches a row that has a weight", () => {
    assert.deepEqual(decide({ hasWeight: true, tobaccoWeights: [] }), { action: "skip", reason: "has weight" });
  });

  test("reports rows it cannot fill", () => {
    assert.equal(decide({ tobaccoRowId: null }).reason, "no tobacco");
    assert.equal(decide({ tobaccoWeights: [] }).reason, "tobacco has no weight");
    assert.equal(decide({ tobaccoWeights: undefined }).reason, "tobacco has no weight");
    assert.equal(
      decide({
        tobaccoWeights: [
          { documentId: "w100", size: 100 },
          { documentId: "w50", size: 50 },
        ],
      }).reason,
      "tobacco has 2 weights (50, 100)"
    );
    assert.equal(
      decide({ tobaccoWeights: [{ documentId: "w100", size: 100 }], published: true }).reason,
      "weight 100 has no published version"
    );
  });

  test("the same weight linked twice counts once", () => {
    assert.equal(
      decide({
        tobaccoWeights: [
          { documentId: "w50", size: 50 },
          { documentId: "w50", size: 50 },
        ],
      }).action,
      "set"
    );
  });
});

describe("merge list", () => {
  test("accepts a reviewed list and rejects broken ones", () => {
    assert.deepEqual(validateMergeList([{ survivor: "t", products: ["a", "b"], label: "x" }]), []);
    assert.equal(validateMergeList({}).length, 1);
    assert.match(validateMergeList([{ products: ["a"] }])[0], /survivor/);
    assert.match(validateMergeList([{ survivor: "t", products: [] }])[0], /non-empty/);
    assert.match(
      validateMergeList([
        { survivor: "t", products: ["a"] },
        { survivor: "u", products: ["a"] },
      ])[0],
      /also listed in group 1/
    );
    assert.match(
      validateMergeList([
        { survivor: "t", products: ["a"] },
        { survivor: "t", products: ["b"] },
      ])[0],
      /also used by group 1/
    );
  });
});

describe("merge plan", () => {
  const row = (overrides) => ({
    id: 1,
    documentId: "p50",
    locale: "uk",
    published: false,
    productOdId: 5,
    odId: 10,
    cmpId: 100,
    linkId: 200,
    tobaccoRowId: 11,
    tobaccoDocumentId: "t50",
    tobaccoLocale: "uk",
    tobaccoPublished: false,
    weightId: 1,
    weightDocumentId: "w50",
    ...overrides,
  });
  const survivorRows = [
    { id: 21, locale: "uk", published: false },
    { id: 22, locale: "uk", published: true },
    { id: 23, locale: "ru", published: false },
  ];
  const productRows = [
    row({}),
    row({ id: 2, published: true, cmpId: 101, linkId: 201, tobaccoRowId: 12, tobaccoPublished: true }),
    row({ id: 3, locale: "ru", productOdId: 6, cmpId: 102, linkId: 202, tobaccoRowId: 13, tobaccoLocale: "ru" }),
    row({
      id: 4,
      documentId: "p100",
      odId: 7,
      productOdId: 8,
      cmpId: 103,
      linkId: 203,
      tobaccoRowId: 21,
      tobaccoDocumentId: "t100",
      weightDocumentId: "w100",
    }),
  ];
  const oldTobaccoRows = [
    { id: 11, documentId: "t50", locale: "uk", published: false },
    { id: 12, documentId: "t50", locale: "uk", published: true },
    { id: 13, documentId: "t50", locale: "ru", published: false },
  ];
  const plan = (overrides = {}) =>
    planMerge({
      group: { survivor: "t100", products: ["p50", "p100"] },
      productRows,
      survivorRows,
      siblingRows: [],
      oldTobaccoRows,
      outsideLinks: new Map(),
      ...overrides,
    });

  test("moves every row to the survivor version of the same locale and status", () => {
    const result = plan();
    assert.deepEqual(result.errors, []);
    assert.deepEqual(result.relinks, [
      { cmpId: 100, linkId: 200, from: 11, to: 21 },
      { cmpId: 101, linkId: 201, from: 12, to: 22 },
      { cmpId: 102, linkId: 202, from: 13, to: 23 },
    ]);
    assert.deepEqual(result.unpublish, [{ documentId: "t50", rowIds: [12] }]);
  });

  test("picks one key per locale from the products of the group", () => {
    const { keys } = plan();
    assert.deepEqual(
      keys.map(({ locale, key, documentIds }) => ({ locale, key, documentIds })),
      [
        { locale: "ru", key: 6, documentIds: ["p50"] },
        { locale: "uk", key: 5, documentIds: ["p50", "p100"] },
      ]
    );
    assert.deepEqual(keys[1].changes, [{ documentId: "p100", before: [8] }]);
  });

  test("products already on the survivor take part in the key and the key they share wins", () => {
    const { keys } = plan({
      siblingRows: [
        { documentId: "s1", locale: "uk", productOdId: 8 },
        { documentId: "s1", locale: "uk", productOdId: 8 },
      ],
    });
    const uk = keys.find(({ locale }) => locale === "uk");
    assert.equal(uk.key, 8);
    assert.deepEqual(uk.documentIds.sort(), ["p100", "p50", "s1"]);
  });

  test("refuses rows without a weight, without a tobacco component or a missing survivor version", () => {
    assert.match(plan({ productRows: [row({ weightId: null })] }).errors.join("\n"), /run the weight backfill first/);
    assert.match(plan({ productRows: [row({ cmpId: null })] }).errors.join("\n"), /no tobacco component/);
    assert.match(
      plan({ productRows: [row({ locale: "ru", tobaccoLocale: "ru", published: true, tobaccoPublished: true })] })
        .errors.join("\n"),
      /no ru\|published version/
    );
    assert.match(plan({ survivorRows: [] }).errors.join("\n"), /survivor tobacco t100 not found/);
    assert.match(plan({ productRows: productRows.slice(0, 3) }).errors[0], /product p100 not found/);
  });

  test("keeps an old tobacco entry other products still use or one without a draft", () => {
    assert.deepEqual(plan({ outsideLinks: new Map([["t50", 2]]) }).keep, [
      { documentId: "t50", reason: "still used by 2 other link(s)" },
    ]);
    assert.deepEqual(plan({ outsideLinks: new Map([["t50", 2]]) }).unpublish, []);
    const withoutDraft = plan({ oldTobaccoRows: oldTobaccoRows.filter((r) => r.id !== 11) });
    assert.match(withoutDraft.keep[0].reason, /no draft in uk/);
    const draftsOnly = plan({ oldTobaccoRows: oldTobaccoRows.filter((r) => !r.published) });
    assert.deepEqual(draftsOnly.keep, [{ documentId: "t50", reason: "not published" }]);
  });

  test("warns when two products of a group have the same weight", () => {
    const result = plan({
      productRows: productRows.map((r) => ({ ...r, weightDocumentId: "w50" })),
    });
    assert.match(result.warnings.join("\n"), /same weight/);
  });
});

test("argument parsing", () => {
  assert.deepEqual(parseArgs(["list.json", "--apply", "--out", "a.csv", "--locale=ru"]), {
    apply: true,
    positional: ["list.json"],
    out: "a.csv",
    locale: "ru",
  });
});
