import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { describe, test } from "node:test";

const require = createRequire(import.meta.url);
const { heightBucket } = require("../src/api/bong/utils/height.js");
const { bongHeightMiddleware } = require("../src/api/bong/utils/document-middleware.js");
const { assertBongFields } = require("../src/api/product/utils/bong-fields.js");

const BONG = "api::bong.bong";

const run = async (action, data, uid = BONG) => {
  const context = { uid, action, params: { data } };
  let received;
  const result = await bongHeightMiddleware({})(context, async () => {
    received = context.params.data;
    return "next result";
  });
  assert.equal(result, "next result");
  return received;
};

describe("heightBucket", () => {
  const cases = [
    [1, "to20"],
    [20, "to20"],
    [21, "from21to35"],
    [35, "from21to35"],
    [36, "from36"],
    [120, "from36"],
    [null, null],
    [undefined, null],
    [0, null],
    [-5, null],
    [20.5, null],
    ["25", null],
  ];

  for (const [cm, bucket] of cases) {
    test(`${JSON.stringify(cm)} falls into ${bucket}`, () => {
      assert.equal(heightBucket(cm), bucket);
    });
  }
});

describe("bong height middleware", () => {
  test("create derives the range from centimetres", async () => {
    assert.deepEqual(await run("create", { heightCm: 25 }), { heightCm: 25, height: "from21to35" });
  });

  test("clearing the centimetres clears the range", async () => {
    assert.deepEqual(await run("update", { heightCm: null }), { heightCm: null, height: null });
  });

  test("a range sent without centimetres is dropped", async () => {
    assert.deepEqual(await run("update", { height: "from36" }), {});
  });

  test("a range sent with centimetres is overwritten", async () => {
    assert.deepEqual(await run("update", { heightCm: 18, height: "from36" }), { heightCm: 18, height: "to20" });
  });

  test("clone derives the range from centimetres", async () => {
    assert.deepEqual(await run("clone", { heightCm: 18 }), { heightCm: 18, height: "to20" });
  });

  test("a call without data passes through", async () => {
    assert.equal(await run("clone", undefined), undefined);
  });

  test("other content types are not touched", async () => {
    const data = { heightCm: 25, height: "from36" };
    assert.deepEqual(await run("update", data, "api::product.product"), { heightCm: 25, height: "from36" });
  });

  test("publish is not touched", async () => {
    assert.deepEqual(await run("publish", { height: "from36" }), { height: "from36" });
  });
});

describe("bong publish check", () => {
  const check = (bong) => {
    const row = { type: { slugType: "bonhy" }, currentProduct: { bong } };
    const strapi = { db: { query: () => ({ findMany: async () => [row] }) } };
    return assertBongFields(strapi, "document", "uk");
  };

  test("a material, centimetres and a range pass", async () => {
    await check({ material: "glass", heightCm: 25, height: "from21to35" });
  });

  test("centimetres without a range are refused", async () => {
    await assert.rejects(check({ material: "glass", heightCm: 25, height: null }), {
      name: "ValidationError",
      message: "Bongs need a published bong entry with a material and a height in cm before publishing.",
    });
  });
});
