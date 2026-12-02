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
  cyrillicPart,
  modifiedLocales,
  snapshotOf,
  parseArgs,
  safeErrorMessage,
  UsageError,
} = lib;
const { NON_GROUP_TARGETS, keyCandidates } = require("../src/api/product/utils/group-key.js");

const tobaccoComponent = require("../src/components/products/tobacco.json");

describe("group key", () => {
  test("the weight relation of the tobacco component is excluded from group targets", () => {
    assert.equal(tobaccoComponent.attributes.weight.target, "api::weight.weight");
    assert.ok(NON_GROUP_TARGETS.has(tobaccoComponent.attributes.weight.target));
    assert.ok(!NON_GROUP_TARGETS.has(tobaccoComponent.attributes.tobacco.target));
  });

  test("the middleware differs from its main version only by that exclusion", () => {
    const source = readFileSync(join(ADMIN, "src/api/product/utils/document-middleware.js"), "utf8");
    assert.match(source, /attribute\.type === "relation" && !NON_GROUP_TARGETS\.has\(attribute\.target\)/);
  });

  test("keys in use are ordered by use, ties to the lowest", () => {
    assert.deepEqual(keyCandidates([4, 9, 9, 2, 4, 1]), [4, 9, 1, 2]);
    assert.deepEqual(keyCandidates(["9", 3, "3", 9, null, ""]), [3, 9]);
  });

  test("the tool takes the same advisory lock as the middleware", () => {
    const { LOCK_KEY } = require("../src/api/product/mcp/set-product-tobacco.js");
    const source = readFileSync(join(ADMIN, "src/api/product/utils/document-middleware.js"), "utf8");
    assert.equal(Number(source.match(/const LOCK_KEY = ([\d_]+);/)[1].replace(/_/g, "")), LOCK_KEY);
    assert.match(source, /const COUNTERS = \{ type: "api", name: "product" \};/);
    assert.match(source, /const key = `last-\$\{attribute\}`;/);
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

  test("the Cyrillic part of a name is kept apart for comparison", () => {
    assert.equal(cyrillicPart("Безтютюнова суміш SWIPE APPLE TART (Яблуневий пиріг) 50 гр."), "безтютюнова суміш яблуневии пиріг");
    assert.equal(cyrillicPart("Swipe Apple Tart 100 g"), "");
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
    assert.deepEqual(rowProblems(tobaccoRow({ locale: null, tobacco: null, tobaccoLinks: [{ linkId: 1, rowId: 2 }] })), ["row has no locale"]);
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
    ["w50", { draft: { id: 1, size: 50 }, published: { id: 2, size: 50 } }],
    ["w100", { draft: { id: 3, size: 100 } }],
    ["w-odd", { draft: { id: 4, size: 75 } }],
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
    const [document] = decide({ rows: [tobaccoRow({ weightLinks: [{ documentId: "w50", size: 50, published: false }] })] });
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
    assert.match(document.reasons.join(), /rows would have different weights \(50, 100 g\)/);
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

  test("compares weight sizes and checks the name against a weight the product already has", () => {
    const published = { rowId: 12, documentId: "t50", locale: "uk", published: true };
    const rows = [
      tobaccoRow({ name: "Swipe Apple Tart", weightLinks: [{ documentId: "w100", size: 100, published: false }] }),
      tobaccoRow({ id: 2, name: "Swipe Apple Tart", published: true, tobacco: published }),
    ];
    const tobaccoWeights = new Map([[12, [{ documentId: "w50", size: 50 }]]]);
    const [mixed] = decide({ rows, tobaccoWeights });
    assert.deepEqual(mixed.sets, []);
    assert.match(mixed.reasons.join(), /rows would have different weights \(50, 100 g\)/);

    const contradicted = [
      tobaccoRow({ weightLinks: [{ documentId: "w100", size: 100, published: false }] }),
      tobaccoRow({ id: 2, published: true, tobacco: published }),
    ];
    const [named] = decide({ rows: contradicted, tobaccoWeights });
    assert.deepEqual(named.sets, [], "the other rows are not filled either");
    assert.match(named.reasons.join(), /uk\/draft: name says 50 g, product has 100 g/);
  });

  test("checks the size of the weight version that is written, not the one the tobacco links", () => {
    const odd = new Map([["w50", { draft: { id: 1, size: 75 }, published: { id: 2, size: 50 } }]]);
    const [document] = decideBackfill({
      rows: [tobaccoRow({ name: "Swipe Apple Tart" })],
      tobaccoWeights: weights(11, { documentId: "w50", size: 50 }),
      weightVersions: odd,
      users: new Map(),
    });
    assert.deepEqual(document.sets, []);
    assert.match(document.reasons.join(), /the draft version of weight w50 is 75 g, the tobacco links 50 g/);
  });

  test("reports a name with more than one weight as ambiguous", () => {
    const [document] = decide({ rows: [tobaccoRow({ name: "Swipe Apple Tart 50 g / 100 g" })] });
    assert.deepEqual(document.sets, []);
    assert.match(document.reasons.join(), /name has several weights \(50\/100\)/);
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
  modified: [],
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
    const { groups, excluded } = findPairGroups([swipe50, otherBrand, swipe100]);
    assert.deepEqual(excluded, []);
    assert.equal(groups.length, 1);
    const [group] = groups;
    assert.deepEqual(group.products.map((p) => p.documentId), ["p50", "p100"]);
    assert.deepEqual(group.differences, [
      { field: "tastes", values: [{ id: "t50", value: "Apple" }, { id: "t100", value: "Apple, Pie" }] },
      { field: "strength", values: [{ id: "t50", value: "light" }, { id: "t100", value: "medium" }] },
    ]);
    assert.deepEqual(group.warnings, [
      "taste data differs (tastes, strength)",
      `names differ: "${swipe50.name}" | "${swipe100.name}"`,
    ]);
    assert.equal(group.survivor, "t100");
  });

  test("never groups products without a brand, with a generic key or with problems", () => {
    const noBrand = findPairGroups([{ ...swipe50, brandDocumentId: null }, { ...swipe100, brandDocumentId: null }]);
    assert.deepEqual(noBrand.groups, []);
    assert.deepEqual(noBrand.excluded.map((p) => [p.documentId, p.problems]), [
      ["p50", ["no brand, not matched"]],
      ["p100", ["no brand, not matched"]],
    ]);
    const generic = findPairGroups([{ ...swipe50, name: "Swipe 50 гр." }, { ...swipe100, name: "SWIPE 100 гр." }]);
    assert.deepEqual(generic.groups, []);
    assert.deepEqual(generic.excluded[0].problems, ['generic name key "swipe", not matched']);
    const broken = findPairGroups([swipe50, { ...swipe100, problems: ["uk/draft: 0 tobacco links"] }]);
    assert.deepEqual([broken.groups, broken.excluded], [[], []]);
    assert.deepEqual(findPairGroups([swipe50, { ...swipe100, name: "Swipe Apple Tart (Ice) 100 гр." }]).groups, []);
  });

  test("warns about a repeated weight, split versions and a third product on a group tobacco", () => {
    const {
      groups: [group],
    } = findPairGroups(
      [
        swipe50,
        { ...swipe100, name: "Swipe Apple Tart 100 гр.", weight: 50, modified: ["ru"], snapshot: { "uk/draft": "t100", "uk/published": "t50" } },
      ],
      new Map([["t50", new Set(["p50", "p-third"])]])
    );
    assert.deepEqual(group.warnings, [
      "same weight twice",
      "taste data differs (tastes, strength)",
      `names differ: "Swipe Apple Tart 100 гр." | "${swipe50.name}"`,
      "p100: versions point at different tobaccos",
      "p100: unpublished changes in ru",
      "tobacco t50 is also used by p-third, not in this group",
    ]);
    const {
      groups: [same],
    } = findPairGroups([
      { ...swipe50, name: "Swipe Apple Tart 50 гр." },
      { ...swipe100, name: "Swipe Apple Tart 100 гр." },
    ]);
    assert.ok(!same.warnings.some((warning) => warning.startsWith("names differ")));
  });

  test("the report has the pairs, the stale keys and the skipped products", () => {
    const { groups } = findPairGroups([swipe50, swipe100]);
    const stale = [{ kind: "key spans several tobaccos", locale: "uk", key: "5", members: ["a", "b"] }];
    const skipped = [{ odId: 3, documentId: "p3", name: "x", problems: ["uk/draft: 0 tobacco links"] }];
    const csv = formatReport({ groups, stale, skipped }, "csv");
    const lines = csv.pairs.trim().split("\n");
    assert.equal(lines.length, 3);
    assert.match(
      lines[0],
      /^group,brand,flavour_key,suggested_survivor,product_document_id,od_id,name,status,weight,weight_source,tobacco_document_id,tobacco_name,draft_modified,tobacco_differences,warnings$/
    );
    assert.match(lines[1], /^1,Swipe,apple tart,t100,p50,10,/);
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
    assert.throws(() => parseArgs(["--constructor"], { apply: "boolean" }), /unknown flag: --constructor/);
    assert.throws(() => parseArgs(["--toString=x"], { apply: "boolean" }), /unknown flag: --toString/);
  });

  test("every script refuses --apply=false before it connects", () => {
    for (const [script, extra] of [
      ["backfill-tobacco-weights.js", []],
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
    assert.ok(!safeErrorMessage(new Error('database "shop" does not exist'), env).includes('"shop"'));
    for (const secret of ["shop_user", "s3cret-pass", "dpg-abc123", "10.1.2.3", "postgresql://"]) {
      assert.ok(!message.includes(secret), `${secret} in ${message}`);
    }
  });
});

describe("set_product_tobacco registration", () => {
  const { TOOL_NAME, registerSetProductTobaccoTool } = require("../src/api/product/mcp/set-product-tobacco.js");
  const strapiWith = (ai) => {
    const warnings = [];
    return { warnings, ai, log: { warn: (message) => warnings.push(message) } };
  };

  test("registers the tool with its input and output schema", () => {
    const registered = [];
    const strapi = strapiWith({ mcp: { registerTool: (tool) => registered.push(tool) } });
    assert.equal(registerSetProductTobaccoTool(strapi), true);
    const [tool] = registered;
    assert.equal(tool.name, TOOL_NAME);
    assert.equal(TOOL_NAME, "set_product_tobacco");
    assert.deepEqual(tool.auth.policies, [{ action: "plugin::content-manager.explorer.update", subject: "api::product.product" }]);
    const input = tool.resolveInputSchema();
    assert.deepEqual(Object.keys(input.shape), ["productDocumentId", "tobaccoDocumentId", "weightDocumentId"]);
    assert.equal(input.safeParse({ productDocumentId: "p", tobaccoDocumentId: "t" }).success, true);
    assert.equal(input.safeParse({ productDocumentId: "p" }).success, false);
    const output = tool.resolveOutputSchema();
    assert.deepEqual(Object.keys(output.shape), ["ok", "changed", "message", "productDocumentId", "locales"]);
    assert.deepEqual(Object.keys(output.shape.locales.element.shape), ["locale", "published", "before", "after", "groupKey", "otherProductsRekeyed"]);
  });

  test("warns and goes on when the MCP API is missing", () => {
    const strapi = strapiWith(undefined);
    assert.equal(registerSetProductTobaccoTool(strapi), false);
    assert.match(strapi.warnings[0], /MCP tool set_product_tobacco is not registered/);
  });
});

describe("project rules", () => {
  test("script and source code holds no Cyrillic outside tests", () => {
    const files = [
      ...readdirSync(join(ADMIN, "scripts")).filter((name) => name.endsWith(".js")).map((name) => join(ADMIN, "scripts", name)),
      ...readdirSync(join(ADMIN, "scripts", "lib")).map((name) => join(ADMIN, "scripts", "lib", name)),
      join(ADMIN, "src/api/product/utils/group-key.js"),
      join(ADMIN, "src/api/product/utils/document-middleware.js"),
      join(ADMIN, "src/api/product/mcp/set-product-tobacco.js"),
      join(ADMIN, "src/storefront/mcp-tool.js"),
    ];
    for (const file of files) {
      assert.doesNotMatch(readFileSync(file, "utf8"), /\p{Script=Cyrillic}/u, file);
    }
  });
});
