import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { describe, test } from "node:test";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const ADMIN = join(dirname(fileURLToPath(import.meta.url)), "..");
const lib = require("../scripts/lib/tobacco-weights.js");
const {
  flavourKey,
  weightsInName,
  isGenericKey,
  rowProblems,
  decideBackfill,
  findPairGroups,
  staleGroupKeys,
  formatReport,
  buildPlan,
  validatePlan,
  snapshotOf,
  planMerge,
  parseArgs,
  safeErrorMessage,
  UsageError,
} = lib;
const { groupFieldsOf, pickGroupField, mostCommonKey, keyCandidates } = require("../src/api/product/utils/group-key.js");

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
    assert.equal(pickGroupField(fields, { weight: { documentId: "w" } }, "weight"), null);
    const both = { tobacco: { documentId: "t" }, weight: { documentId: "w" } };
    assert.equal(pickGroupField(fields, both, "weight").name, "tobacco");
  });

  test("the most used key wins and ties go to the lowest key", () => {
    assert.equal(mostCommonKey([5, 7, 7, null]), 7);
    assert.equal(mostCommonKey(["9", 3, "3", 9]), 3);
    assert.equal(mostCommonKey([null, undefined, ""]), null);
    assert.deepEqual(keyCandidates([4, 9, 9, 2, 4, 1]), [4, 9, 1, 2]);
  });
});

describe("names", () => {
  test("weights of one Swipe flavour named differently get the same key", () => {
    const small = flavourKey("Безтютюнова суміш SWIPE APPLE TART (Яблуневий пиріг) 50 гр.", "Swipe");
    const big = flavourKey("Безнікотинова суміш Swipe Apple Tart (Яблуко Тарт) 100 гр.", "Swipe");
    assert.equal(small, "apple tart");
    assert.equal(big, small);
  });

  test("qualifiers in brackets, colours and numbers that are not weights stay in the key", () => {
    assert.equal(flavourKey("Swipe Apple Tart (Ice) 50 гр.", "Swipe"), "apple tart ice");
    assert.equal(flavourKey("Flow Grape Red 100 g", "Flow"), "grape red");
    assert.equal(flavourKey("Darkside Code 2 Cherry 100 гр", "Darkside"), "code 2 cherry");
    assert.equal(flavourKey("Must Have Pinkman’s Café 25г", "Must Have"), "pinkmans cafe");
  });

  test("strips weights written in different ways", () => {
    for (const name of ["Flow Ice Mango 100г", "Flow Ice Mango 250 g", "Flow Ice Mango 100 грам", "Flow Ice Mango 50gr."]) {
      assert.equal(flavourKey(name, "Flow"), "ice mango", name);
    }
    assert.deepEqual(weightsInName("Swipe Mint 50 гр."), [50]);
    assert.deepEqual(weightsInName("Flow 1,5 g and 250г"), [1.5, 250]);
    assert.deepEqual(weightsInName("Code 2 Cherry"), []);
    assert.deepEqual(weightsInName("Гранат 5 горіхів"), []);
  });

  test("the brand is removed only as a whole phrase and generic keys are recognised", () => {
    assert.equal(flavourKey("Black Burn Black Currant 100 г", "Black Burn"), "black currant");
    assert.equal(flavourKey("Swipe 50 гр", "Swipe"), "swipe");
    assert.ok(isGenericKey("swipe", "Swipe"));
    assert.ok(isGenericKey("", "Swipe"));
    assert.ok(isGenericKey("100", "Swipe"));
    assert.ok(!isGenericKey("apple tart", "Swipe"));
  });

  test("names without Latin words fall back to all their words", () => {
    assert.equal(flavourKey("Тютюн Яблуко (зелене) 100 г", ""), "тютюн яблуко зелене");
  });
});

const tobaccoRow = (overrides = {}) => ({
  id: 1,
  documentId: "p50",
  locale: "uk",
  published: false,
  odId: 10,
  name: "Swipe Apple Tart 50 гр.",
  productOdId: 5,
  components: [{ cmpId: 100, type: "products.tobacco" }],
  cmpId: 100,
  tobaccoLinks: [{ linkId: 200, rowId: 11 }],
  tobacco: { rowId: 11, documentId: "t50", locale: "uk", published: false },
  weightLinks: [],
  ...overrides,
});

describe("row eligibility", () => {
  test("accepts one tobacco component with one tobacco link of the same locale and status", () => {
    assert.deepEqual(rowProblems(tobaccoRow()), []);
  });

  test("rejects other dynamic zones, link counts and versions", () => {
    assert.deepEqual(rowProblems(tobaccoRow({ components: [] })), ["dynamic zone has 0 components"]);
    assert.deepEqual(
      rowProblems(
        tobaccoRow({
          components: [
            { cmpId: 100, type: "products.tobacco" },
            { cmpId: 101, type: "products.tobacco" },
          ],
        })
      ),
      ["dynamic zone has 2 components"]
    );
    assert.deepEqual(rowProblems(tobaccoRow({ components: [{ cmpId: 1, type: "products.hookah" }], tobacco: null, tobaccoLinks: [] })), [
      "component is products.hookah",
    ]);
    assert.deepEqual(rowProblems(tobaccoRow({ tobaccoLinks: [], tobacco: null })), ["0 tobacco links"]);
    assert.deepEqual(rowProblems(tobaccoRow({ published: true })), ["links the uk/draft tobacco row"]);
    assert.deepEqual(rowProblems(tobaccoRow({ locale: "ru" })), ["links the uk/draft tobacco row"]);
    assert.deepEqual(rowProblems(tobaccoRow({ weightLinks: [{ published: true }] })), ["links the published weight row"]);
  });
});

describe("backfill decisions", () => {
  const versions = new Map([
    ["w50", { draft: 1, published: 2 }],
    ["w100", { draft: 3 }],
  ]);
  const weights = (rowId, ...list) => new Map([[rowId, list]]);
  const decide = ({ rows = [tobaccoRow()], tobaccoWeights = weights(11, { documentId: "w50", size: 50 }), users = new Map() } = {}) =>
    decideBackfill({ rows, tobaccoWeights, weightVersions: versions, users });

  test("sets the weight version with the status of each row", () => {
    const rows = [tobaccoRow(), tobaccoRow({ id: 2, published: true, tobacco: { rowId: 12, documentId: "t50", locale: "uk", published: true } })];
    const tobaccoWeights = new Map([
      [11, [{ documentId: "w50", size: 50 }]],
      [12, [{ documentId: "w50", size: 50 }]],
    ]);
    const [document] = decide({ rows, tobaccoWeights });
    assert.deepEqual(document.reasons, []);
    assert.deepEqual(
      document.sets.map(({ row, weightId, size }) => [row.id, weightId, size]),
      [
        [1, 1, 50],
        [2, 2, 50],
      ]
    );
  });

  test("keeps rows that have a weight", () => {
    const [document] = decide({ rows: [tobaccoRow({ weightLinks: [{ documentId: "w50", published: false }] })] });
    assert.deepEqual(document.sets, []);
    assert.equal(document.kept, 1);
    assert.deepEqual(document.reasons, []);
  });

  test("reports a tobacco used by another product", () => {
    const [document] = decide({ users: new Map([["t50", new Set(["p50", "p-other"])]]) });
    assert.deepEqual(document.sets, []);
    assert.match(document.reasons.join(), /tobacco t50 is also used by p-other/);
  });

  test("reports a document whose rows would get different weights", () => {
    const rows = [tobaccoRow({ name: "Swipe" }), tobaccoRow({ id: 2, name: "Swipe", locale: "ru", tobacco: { rowId: 13, documentId: "t50", locale: "ru", published: false } })];
    const tobaccoWeights = new Map([
      [11, [{ documentId: "w50", size: 50 }]],
      [13, [{ documentId: "w100", size: 100 }]],
    ]);
    const [document] = decide({ rows, tobaccoWeights });
    assert.deepEqual(document.sets, []);
    assert.match(document.reasons.join(), /different weights \(w100, w50\)/);
  });

  test("reports the whole document when one row cannot be set", () => {
    const rows = [
      tobaccoRow(),
      tobaccoRow({ id: 2, published: true, tobacco: { rowId: 12, documentId: "t50", locale: "uk", published: true } }),
    ];
    const tobaccoWeights = new Map([
      [11, [{ documentId: "w100", size: 100 }]],
      [12, [{ documentId: "w100", size: 100 }]],
    ]);
    const [document] = decide({ rows: rows.map((row) => ({ ...row, name: "Swipe" })), tobaccoWeights });
    assert.deepEqual(document.sets, []);
    assert.match(document.reasons.join(), /weight 100 has no published version/);
  });

  test("reports a name that says another weight, and accepts a name without one", () => {
    const [named] = decide({ tobaccoWeights: weights(11, { documentId: "w100", size: 100 }) });
    assert.match(named.reasons.join(), /name says 50 g, tobacco says 100 g/);
    const [unnamed] = decide({ rows: [tobaccoRow({ name: "Swipe Apple Tart" })], tobaccoWeights: weights(11, { documentId: "w100", size: 100 }) });
    assert.equal(unnamed.sets.length, 1);
  });

  test("reports tobaccos with no or several weights and rows with problems", () => {
    assert.match(decide({ tobaccoWeights: new Map() })[0].reasons.join(), /tobacco has no weight/);
    assert.match(
      decide({ tobaccoWeights: weights(11, { documentId: "w100", size: 100 }, { documentId: "w50", size: 50 }) })[0].reasons.join(),
      /tobacco has 2 weights \(50, 100\)/
    );
    assert.match(decide({ rows: [tobaccoRow({ components: [] })] })[0].reasons.join(), /dynamic zone has 0 components/);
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
  snapshot: { "uk/draft": "t", "uk/published": "t" },
  problems: [],
  ...overrides,
});

describe("pair matching", () => {
  const swipe50 = product({
    documentId: "p50",
    odId: 10,
    name: "Безтютюнова суміш SWIPE APPLE TART (Яблуневий пиріг) 50 гр.",
    weight: 50,
    tobaccoDocumentId: "t50",
    tobacco: { name: "Apple tart 50", tasteChart: { sweet: 3 }, strength: "light", tastes: ["Apple"] },
    snapshot: { "uk/draft": "t50", "uk/published": "t50" },
  });
  const swipe100 = product({
    documentId: "p100",
    odId: 7,
    name: "Безнікотинова суміш Swipe Apple Tart (Яблуко Тарт) 100 гр.",
    weight: 100,
    tobaccoDocumentId: "t100",
    tobacco: { name: "Apple tart 100", tasteChart: '{"sweet":3}', strength: "medium", tastes: ["Apple", "Pie"] },
    snapshot: { "uk/draft": "t100", "uk/published": "t100" },
  });

  test("groups one flavour of one brand and shows the differing values", () => {
    const otherBrand = product({ documentId: "other", brandDocumentId: "brand-flow", brandName: "Flow", name: "Flow Apple Tart 100 g" });
    const groups = findPairGroups([swipe50, otherBrand, swipe100]);
    assert.equal(groups.length, 1);
    const [group] = groups;
    assert.deepEqual(group.products.map((p) => p.documentId), ["p50", "p100"]);
    assert.deepEqual(group.differences, [
      { field: "tastes", values: [{ id: "t50", value: "Apple" }, { id: "t100", value: "Apple, Pie" }] },
      { field: "strength", values: [{ id: "t50", value: "light" }, { id: "t100", value: "medium" }] },
    ]);
    assert.deepEqual(group.warnings, ["taste data differs (tastes, strength)"]);
    assert.equal(group.survivor, "t100");
  });

  test("never groups products without a brand, with a generic key or with problems", () => {
    assert.deepEqual(findPairGroups([{ ...swipe50, brandDocumentId: null }, { ...swipe100, brandDocumentId: null }]), []);
    assert.deepEqual(findPairGroups([{ ...swipe50, name: "Swipe 50 гр." }, { ...swipe100, name: "SWIPE 100 гр." }]), []);
    assert.deepEqual(findPairGroups([swipe50, { ...swipe100, problems: ["uk/draft: 0 tobacco links"] }]), []);
    assert.deepEqual(findPairGroups([swipe50, { ...swipe100, name: "Swipe Apple Tart (Ice) 100 гр." }]), []);
  });

  test("warns about a repeated weight, split versions and a third product on a group tobacco", () => {
    const [group] = findPairGroups(
      [swipe50, { ...swipe100, weight: 50, snapshot: { "uk/draft": "t100", "uk/published": "t50" } }],
      new Map([["t50", new Set(["p50", "p-third"])]])
    );
    assert.deepEqual(group.warnings, [
      "same weight twice",
      "taste data differs (tastes, strength)",
      "p100: versions point at different tobaccos",
      "tobacco t50 is also used by p-third, not in this group",
    ]);
  });

  test("the plan snapshots every version, starts unconfirmed and carries the warnings", () => {
    const plan = buildPlan(findPairGroups([swipe50, swipe100]), "2026-12-02T00:00:00.000Z");
    assert.deepEqual(plan, {
      version: 1,
      generatedAt: "2026-12-02T00:00:00.000Z",
      groups: [
        {
          label: "Swipe / apple tart",
          confirmed: false,
          survivor: "t100",
          warnings: ["taste data differs (tastes, strength)"],
          products: [
            { documentId: "p50", odId: 10, name: swipe50.name, weight: 50, tobacco: { "uk/draft": "t50", "uk/published": "t50" } },
            { documentId: "p100", odId: 7, name: swipe100.name, weight: 100, tobacco: { "uk/draft": "t100", "uk/published": "t100" } },
          ],
        },
      ],
    });
    assert.deepEqual(validatePlan(plan), []);
    const merged = buildPlan(findPairGroups([swipe50, { ...swipe100, tobaccoDocumentId: "t50", tobacco: swipe50.tobacco, snapshot: swipe50.snapshot }]));
    assert.deepEqual(merged.groups, []);
  });

  test("the report has the pairs, the stale keys and the skipped products", () => {
    const groups = findPairGroups([swipe50, swipe100]);
    const stale = [{ kind: "key spans several tobaccos", locale: "uk", key: "5", members: ["a", "b"] }];
    const skipped = [{ odId: 3, documentId: "p3", name: "x", problems: ["uk/draft: 0 tobacco links"] }];
    const csv = formatReport({ groups, stale, skipped }, "csv");
    const lines = csv.pairs.trim().split("\n");
    assert.equal(lines.length, 3);
    assert.match(lines[0], /^group,brand,flavour_key,od_id,product_document_id,name,status,weight,weight_source/);
    assert.match(lines[1], /"tastes: t50=Apple \| t100=Apple, Pie; strength: t50=light \| t100=medium"/);
    assert.equal(csv.stale.trim().split("\n")[1], "key spans several tobaccos,uk,5,a; b");
    assert.equal(csv.skipped.trim().split("\n")[1], "3,p3,x,uk/draft: 0 tobacco links");
    const markdown = formatReport({ groups, stale, skipped }, "md");
    assert.match(markdown, /## Weight pairs[\s\S]*## Stale group keys[\s\S]*## Skipped products/);
  });

  test("stale keys: one key over several tobaccos and one tobacco under several keys", () => {
    const row = (documentId, locale, productOdId, tobacco) => ({
      documentId,
      odId: documentId,
      locale,
      productOdId,
      tobacco: tobacco && { documentId: tobacco },
    });
    const stale = staleGroupKeys([
      row("a", "uk", 5, "t1"),
      row("b", "uk", 5, "t2"),
      row("c", "uk", 6, "t3"),
      row("d", "uk", 7, "t3"),
      row("e", "ru", 5, "t1"),
      row("f", "uk", 9, null),
    ]);
    assert.deepEqual(
      stale.map(({ kind, locale, key, tobacco }) => [kind, locale, key ?? tobacco]),
      [
        ["key spans several tobaccos", "uk", "5"],
        ["tobacco under several keys", "uk", "t3"],
      ]
    );
  });
});

describe("plan validation", () => {
  const group = (overrides) => ({
    confirmed: true,
    survivor: "t",
    products: [{ documentId: "a", tobacco: { "uk/draft": "t" } }],
    ...overrides,
  });

  test("accepts a reviewed plan and rejects broken ones", () => {
    assert.deepEqual(validatePlan({ version: 1, groups: [group()] }), []);
    assert.match(validatePlan([group()])[0], /"version": 1/);
    assert.match(validatePlan({ version: 1, groups: [group({ confirmed: "yes" })] })[0], /confirmed/);
    assert.match(validatePlan({ version: 1, groups: [group({ products: [{ documentId: "a" }] })] })[0], /snapshot/);
    assert.match(
      validatePlan({ version: 1, groups: [group({ products: [{ documentId: "a", tobacco: { uk: "t" } }] })] })[0],
      /snapshot/
    );
    assert.match(
      validatePlan({ version: 1, groups: [group(), group({ survivor: "u" })] })[0],
      /also listed in group 1/
    );
    assert.match(validatePlan({ version: 1, groups: [group(), group({ products: [{ documentId: "b", tobacco: { "uk/draft": "t" } }] })] })[0], /also used by group 1/);
  });
});

describe("merge plan", () => {
  const rows = [
    tobaccoRow({ weightLinks: [{ documentId: "w50", published: false }] }),
    tobaccoRow({
      id: 2,
      published: true,
      cmpId: 101,
      tobaccoLinks: [{ linkId: 201, rowId: 12 }],
      tobacco: { rowId: 12, documentId: "t50", locale: "uk", published: true },
      weightLinks: [{ documentId: "w50", published: true }],
    }),
    tobaccoRow({
      id: 4,
      documentId: "p100",
      odId: 7,
      productOdId: 8,
      cmpId: 103,
      tobaccoLinks: [{ linkId: 203, rowId: 21 }],
      tobacco: { rowId: 21, documentId: "t100", locale: "uk", published: false },
      weightLinks: [{ documentId: "w100", published: false }],
    }),
  ];
  const survivorRows = [
    { id: 21, locale: "uk", published: false },
    { id: 22, locale: "uk", published: true },
  ];
  const oldTobaccoRows = [
    { id: 11, documentId: "t50", locale: "uk", published: false },
    { id: 12, documentId: "t50", locale: "uk", published: true },
  ];
  const group = {
    survivor: "t100",
    products: [
      { documentId: "p50", tobacco: { "uk/draft": "t50", "uk/published": "t50" } },
      { documentId: "p100", tobacco: { "uk/draft": "t100" } },
    ],
  };
  const plan = (overrides = {}) =>
    planMerge({
      group,
      productRows: rows,
      survivorRows,
      oldTobaccoRows,
      users: new Map([
        ["t50", new Set(["p50"])],
        ["t100", new Set(["p100"])],
      ]),
      outsideKeys: new Map(),
      outsideLinks: new Map(),
      ...overrides,
    });

  test("moves every row to the survivor version of its own locale and status", () => {
    const result = plan();
    assert.deepEqual(result.errors, []);
    assert.deepEqual(
      result.relinks.map(({ row, linkId, to }) => [row.id, linkId, to.id]),
      [
        [1, 200, 21],
        [2, 201, 22],
      ]
    );
    assert.deepEqual(result.unpublish.map(({ documentId, rows }) => [documentId, rows.map((row) => row.id)]), [["t50", [12]]]);
    assert.deepEqual(result.keys.map(({ locale, key }) => [locale, key]), [["uk", 5]]);
  });

  test("skips keys held outside the group and asks for a fresh one when none is free", () => {
    assert.deepEqual(plan({ outsideKeys: new Map([["uk", new Set([5])]]) }).keys.map(({ key }) => key), [8]);
    assert.deepEqual(plan({ outsideKeys: new Map([["uk", new Set([5, 8])]]) }).keys.map(({ key }) => key), [null]);
  });

  test("rejects an incomplete group and lists the missing products", () => {
    const result = plan({ users: new Map([["t50", new Set(["p50", "p-third"])], ["t100", new Set(["p100", "p-fourth"])]]) });
    assert.match(result.errors.join(), /incomplete; these products also use its tobaccos: p-fourth, p-third/);
  });

  test("rejects a snapshot mismatch, a split product, a missing weight and a missing survivor version", () => {
    const changed = { ...group, products: [{ ...group.products[0], tobacco: { "uk/draft": "t-other", "uk/published": "t50" } }, group.products[1]] };
    assert.match(plan({ group: changed }).errors.join(), /p50 changed since the plan: uk\/draft points at t50, the plan says t-other/);
    const split = rows.map((row) => (row.id === 2 ? { ...row, tobacco: { ...row.tobacco, published: false } } : row));
    assert.match(plan({ productRows: split }).errors.join(), /uk\/published: links the uk\/draft tobacco row/);
    const noWeight = rows.map((row) => (row.id === 1 ? { ...row, weightLinks: [] } : row));
    assert.match(plan({ productRows: noWeight }).errors.join(), /run the backfill first/);
    assert.match(plan({ survivorRows: survivorRows.slice(0, 1) }).errors.join(), /no uk\/published version/);
    assert.match(plan({ productRows: rows.slice(0, 2) }).errors.join(), /product p100 not found/);
  });

  test("keeps an old tobacco still linked elsewhere, one without a draft and one not published", () => {
    assert.deepEqual(plan({ outsideLinks: new Map([["t50", 1]]) }).keep, [{ documentId: "t50", reason: "still linked from 1 other component(s)" }]);
    assert.match(plan({ oldTobaccoRows: oldTobaccoRows.slice(1) }).keep[0].reason, /no draft in uk/);
    assert.deepEqual(plan({ oldTobaccoRows: oldTobaccoRows.slice(0, 1) }).keep, [{ documentId: "t50", reason: "not published" }]);
  });

  test("snapshots list every version", () => {
    assert.deepEqual(snapshotOf(rows.slice(0, 2)), { "uk/draft": "t50", "uk/published": "t50" });
  });
});

describe("command line", () => {
  test("only a bare --apply enables writes", () => {
    assert.deepEqual(parseArgs(["--apply"], { apply: "boolean" }), { positional: [], apply: true });
    assert.deepEqual(parseArgs([], { apply: "boolean" }), { positional: [], apply: false });
    for (const argv of [["--apply=false"], ["--apply=true"], ["--aply"], ["extra"], ["--out", "x"]]) {
      assert.throws(() => parseArgs(argv, { apply: "boolean" }), UsageError, argv.join(" "));
    }
    assert.deepEqual(parseArgs(["plan.json", "--apply"], { apply: "boolean" }, { positional: 1 }).positional, ["plan.json"]);
    assert.throws(() => parseArgs(["a", "b"], { apply: "boolean" }, { positional: 1 }), /unexpected argument: b/);
    assert.deepEqual(parseArgs(["--out=a.md", "--locale", "ru"], { out: "string", locale: "string" }), {
      positional: [],
      out: "a.md",
      locale: "ru",
    });
    assert.throws(() => parseArgs(["--out"], { out: "string" }), /--out needs a value/);
  });

  test("every script refuses --apply=false before it connects", () => {
    for (const [script, extra] of [
      ["backfill-tobacco-weights.js", []],
      ["merge-tobacco-weight-pairs.js", ["plan.json"]],
      ["report-tobacco-weight-pairs.js", ["--out", "x.csv"]],
    ]) {
      const run = spawnSync(process.execPath, [join("scripts", script), ...extra, "--apply=false"], {
        cwd: ADMIN,
        encoding: "utf8",
        env: { PATH: process.env.PATH, DATABASE_CLIENT: "postgres", DATABASE_URL: "postgres://u:p@db.invalid:5432/x" },
      });
      assert.equal(run.status, 2, `${script}: ${run.stderr}`);
      assert.match(run.stderr, /--apply takes no value|unknown flag: --apply/, script);
      assert.doesNotMatch(run.stdout + run.stderr, /db\.invalid|database:/, script);
    }
  });

  test("a failed connection prints no host, user or password", () => {
    const run = spawnSync(process.execPath, [join("scripts", "backfill-tobacco-weights.js")], {
      cwd: ADMIN,
      encoding: "utf8",
      env: { PATH: process.env.PATH, DATABASE_CLIENT: "postgres", DATABASE_URL: "postgres://bob:hunter22@127.0.0.1:1/nowhere" },
    });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stderr, /ECONNREFUSED/);
    for (const secret of ["127.0.0.1", "bob", "hunter22"]) {
      assert.ok(!(run.stdout + run.stderr).includes(secret), `${secret} in ${run.stdout}${run.stderr}`);
    }
  });

  test("error messages lose the connection details", () => {
    const env = { DATABASE_URL: "postgresql://shop_user:s3cret-pass@dpg-abc123.oregon-postgres.render.com:5432/shop" };
    const error = Object.assign(
      new Error(
        'connect ECONNREFUSED 10.1.2.3:5432 at postgresql://shop_user:s3cret-pass@dpg-abc123.oregon-postgres.render.com:5432/shop; password authentication failed for user "shop_user" on host dpg-abc123.oregon-postgres.render.com'
      ),
      { code: "28P01" }
    );
    const message = safeErrorMessage(error, env);
    assert.match(message, /^28P01: /);
    for (const secret of ["shop_user", "s3cret-pass", "dpg-abc123", "10.1.2.3", "postgresql://"]) {
      assert.ok(!message.includes(secret), `${secret} in ${message}`);
    }
  });
});

describe("project rules", () => {
  test("script and source code holds no Cyrillic outside tests", () => {
    const files = [
      ...readdirSync(join(ADMIN, "scripts")).filter((name) => name.endsWith(".js")).map((name) => join(ADMIN, "scripts", name)),
      ...readdirSync(join(ADMIN, "scripts", "lib")).map((name) => join(ADMIN, "scripts", "lib", name)),
      join(ADMIN, "src/api/product/utils/group-key.js"),
      join(ADMIN, "src/api/product/utils/document-middleware.js"),
    ];
    for (const file of files) {
      assert.doesNotMatch(readFileSync(file, "utf8"), /\p{Script=Cyrillic}/u, file);
    }
  });
});
