import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { eligibleProduct, eligiblePair } = require("../src/compatibility/rules.js");
const { groupPopulate, groupIdentity, COMPANION_TYPES } = require("../src/compatibility/editor-read.js");
const { routable } = require("../src/companions/graphql.js");
const { productKind } = require("../src/companions/kind.js");
const { RESERVED_BRAND_SLUGS, subtypeSlugMiddleware } = require("../src/api/subtype/utils/document-middleware.js");

const BRAND = "api::brand.brand";
const pod = { name: "pod" };

describe("pod category lists", () => {
  test("pod products pair only with other pod products", () => {
    const device = { documentId: "a", category: pod };
    const cartridge = { documentId: "b", category: pod };
    const bowl = { documentId: "c", category: { name: "hookah" } };
    assert.equal(eligibleProduct(device), true);
    assert.equal(eligiblePair(device, cartridge), true);
    assert.equal(eligiblePair(device, bowl), false);
    assert.equal(eligiblePair(bowl, device), false);
  });

  test("pod products are grouped by their pod entry", () => {
    assert.deepEqual(groupPopulate.product.on["products.pod"], {
      populate: { pod: { fields: ["documentId"] } },
    });
    const identity = (color) => groupIdentity({ category: pod, color, product: [{ pod: { documentId: "elfx" } }] });
    assert.equal(identity("red"), "elfx");
    assert.equal(identity("blue"), "elfx");
  });

  test("pod products are not companions", () => {
    assert.equal(COMPANION_TYPES.includes("pod"), false);
    assert.equal(COMPANION_TYPES.includes("bong"), true);
    assert.equal(routable({ category: pod }), false);
    assert.equal(productKind({ category: pod, type: { slugType: "pod-systemy" } }), null);
  });
});

describe("reserved pod landing slugs", () => {
  const run = async (slug) => {
    const calls = { next: 0 };
    const strapi = { db: { query: () => ({ findOne: async () => null }) } };
    const result = subtypeSlugMiddleware(strapi)({ uid: BRAND, action: "create", params: { data: { slug } } }, async () => {
      calls.next += 1;
    });
    return { calls, result };
  };

  test("brands cannot take a pod landing slug", async () => {
    for (const slug of ["do-500-hrn", "z-ekranom", "z-knopkoiu", "dlia-elfx", "0-6-om", "0-8-om", "Z-Ekranom"]) {
      assert.ok(RESERVED_BRAND_SLUGS.includes(slug.toLowerCase()));
      const { calls, result } = await run(slug);
      await assert.rejects(result, { name: "ValidationError", message: `The slug "${slug}" is reserved for a catalog page` });
      assert.equal(calls.next, 0);
    }
  });

  test("a pod brand slug is saved", async () => {
    const { calls, result } = await run("elf-bar");
    await result;
    assert.equal(calls.next, 1);
  });
});
