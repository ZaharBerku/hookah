import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { eligibleProduct, eligiblePair } = require("../src/compatibility/rules.js");
const { groupPopulate, groupIdentity } = require("../src/compatibility/editor-read.js");
const { canonicalRouteProblem } = require("../src/compatibility/canonical-route.js");
const { routable } = require("../src/companions/graphql.js");
const { productKind } = require("../src/companions/kind.js");
const { RESERVED_BRAND_SLUGS, subtypeSlugMiddleware } = require("../src/api/subtype/utils/document-middleware.js");

const BRAND = "api::brand.brand";
const SUBTYPE = "api::subtype.subtype";
const category = { name: "bong" };

const LANDING_SLUGS = [
  "sklyani",
  "akrylovi",
  "sylikonovi",
  "keramichni",
  "do-20-sm",
  "21-35-sm",
  "vid-36-sm",
  "z-perkolyatorom",
  "vodnyky",
  "derevyani",
  "do-500-hrn",
  "z-ekranom",
  "z-knopkoiu",
  "dlia-elfx",
  "0-6-om",
  "0-8-om",
];

describe("bong category lists", () => {
  test("bong products take part in compatibility", () => {
    const source = { documentId: "a", category };
    assert.equal(eligibleProduct(source), true);
    assert.equal(eligiblePair(source, { documentId: "b", category }), true);
  });

  test("bong products are grouped by their bong entry", () => {
    assert.deepEqual(groupPopulate.product.on["products.bong"], {
      populate: { bong: { fields: ["documentId"] } },
    });
    assert.equal(groupIdentity({ category, product: [{ bong: { documentId: "x" } }] }), "x");
  });

  test("bong products have no companion kind", () => {
    assert.equal(productKind({ category, type: { slugType: "bonhy" } }), null);
  });

  test("a bong product can be listed as a companion", () => {
    const route = {
      name: "Glass bong",
      category,
      compositeId: "1-glass-bong",
      brand: { slug: "storm-hookah" },
      type: { slugType: "bonhy" },
    };
    assert.equal(routable(route), true);
    assert.equal(canonicalRouteProblem(route, route, routable), null);
  });
});

describe("reserved brand slugs", () => {
  const run = async (uid, slug, action = "create") => {
    const calls = { lookups: 0, next: 0 };
    const findOne = async () => {
      calls.lookups += 1;
      return null;
    };
    const strapi = { db: { query: () => ({ findOne }) } };
    const context = { uid, action, params: { data: { slug } } };
    const result = subtypeSlugMiddleware(strapi)(context, async () => {
      calls.next += 1;
    });
    return { calls, result };
  };

  const reserved = (slug) => (error) => {
    const message = `The slug "${slug}" is reserved for a catalog page`;
    assert.equal(error.name, "ValidationError", error.stack);
    assert.equal(error.message, message);
    assert.deepEqual(error.details.errors[0].path, ["slug"]);
    return true;
  };

  test("the list matches the landing slugs", () => {
    assert.deepEqual([...RESERVED_BRAND_SLUGS], LANDING_SLUGS);
  });

  for (const action of ["create", "update", "clone"]) {
    test(`a brand ${action} cannot take a landing slug`, async () => {
      for (const slug of [...LANDING_SLUGS, "Do-20-SM"]) {
        const { calls, result } = await run(BRAND, slug, action);
        await assert.rejects(result, reserved(slug));
        assert.deepEqual(calls, { lookups: 0, next: 0 });
      }
    });
  }

  test("a brand with any other slug is saved", async () => {
    const { calls, result } = await run(BRAND, "storm-hookah");
    await result;
    assert.equal(calls.next, 1);
  });

  test("subtypes may use a landing slug", async () => {
    const { calls, result } = await run(SUBTYPE, "sylikonovi");
    await result;
    assert.equal(calls.next, 1);
  });
});
