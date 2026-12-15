import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";
import { createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { MAX_ITEMS, Refusal, TOOL_NAME, buildTool, setPurchasePrices } = require(
  "../src/api/product/mcp/set-purchase-prices.js"
);
const { z } = require("zod");

describe("set_product_purchase_prices", { skip: SKIP_REASON }, () => {
  let app, strapi, first, second;

  before(async () => {
    app = await startStrapi({ name: "product_purchase_price_tool", seedLocalesBeforeBootstrap: true });
    strapi = app.strapi;
    const f = createOrderFixtures(strapi);
    first = await f.createProduct({ name: "Cost one", ruName: "Цена один", price: 350 });
    second = await f.createProduct({ name: "Cost two", ruName: "Цена два", price: 190 });
  });
  after(() => app?.stop());

  const rowsOf = (product) =>
    strapi.db.connection("products").where("od_id", product.odId).select("id", "purchase_price", "price", "updated_at");
  const pricesOf = async (product) =>
    (await rowsOf(product)).map((row) => (row.purchase_price === null ? null : Number(row.purchase_price)));

  test("writes every row of each product and nothing else", async () => {
    const before = await rowsOf(first);
    assert.ok(before.length >= 2, "the product has rows in several locales or versions");

    const result = await setPurchasePrices(strapi, [
      { odId: first.odId, purchasePrice: 230 },
      { odId: second.odId, purchasePrice: 120.5 },
    ]);

    assert.equal(result.ok, true);
    assert.equal(result.changed, true);
    assert.deepEqual(result.products, [
      { odId: first.odId, before: [null], after: 230, changed: true },
      { odId: second.odId, before: [null], after: 120.5, changed: true },
    ]);
    assert.deepEqual(new Set(await pricesOf(first)), new Set([230]));
    assert.deepEqual(new Set(await pricesOf(second)), new Set([120.5]));
    const after = await rowsOf(first);
    assert.deepEqual(
      after.map(({ id, price }) => [id, String(price)]).sort(),
      before.map(({ id, price }) => [id, String(price)]).sort()
    );
  });

  test("a repeated call changes nothing and null clears the price", async () => {
    const same = await setPurchasePrices(strapi, [{ odId: first.odId, purchasePrice: 230 }]);
    assert.equal(same.changed, false);
    assert.deepEqual(same.products, [{ odId: first.odId, before: [230], after: 230, changed: false }]);

    const cleared = await setPurchasePrices(strapi, [{ odId: first.odId, purchasePrice: null }]);
    assert.deepEqual(cleared.products, [{ odId: first.odId, before: [230], after: null, changed: true }]);
    assert.deepEqual(new Set(await pricesOf(first)), new Set([null]));
  });

  test("rows that disagree are reported and made equal", async () => {
    const [row] = await rowsOf(second);
    await strapi.db.connection("products").where("id", row.id).update({ purchase_price: 99 });

    const result = await setPurchasePrices(strapi, [{ odId: second.odId, purchasePrice: 120 }]);

    assert.deepEqual(new Set(result.products[0].before), new Set([99, 120.5]));
    assert.deepEqual(new Set(await pricesOf(second)), new Set([120]));
  });

  test("a bad item changes nothing at all", async () => {
    const good = { odId: first.odId, purchasePrice: 70 };
    const cases = [
      [[good, { odId: 987654321, purchasePrice: 1 }], /no product has odId 987654321/],
      [[good, { odId: second.odId, purchasePrice: -1 }], /must be a number of 0 or more/],
      [[good, { odId: second.odId, purchasePrice: "120" }], /must be a number of 0 or more/],
      [[good, { odId: 0, purchasePrice: 1 }], /is not a product odId/],
      [[good, good], /listed twice/],
      [[], /between 1 and/],
      [Array.from({ length: MAX_ITEMS + 1 }, (_, index) => ({ odId: index + 1, purchasePrice: 1 })), /between 1 and/],
    ];
    for (const [items, message] of cases) {
      await assert.rejects(setPurchasePrices(strapi, items), (error) => error instanceof Refusal && message.test(error.message));
    }
    assert.deepEqual(new Set(await pricesOf(first)), new Set([null]));
  });

  test("the tool refuses a token without the update permission and reports refusals as errors", async () => {
    const tool = buildTool(z);
    assert.equal(tool.name, TOOL_NAME);
    assert.equal(tool.resolveInputSchema().safeParse({ items: [{ odId: 1, purchasePrice: -1 }] }).success, false);
    assert.equal(tool.resolveInputSchema().safeParse({ items: [{ odId: 1, purchasePrice: null }] }).success, true);

    const args = { items: [{ odId: first.odId, purchasePrice: 70 }] };
    const denied = await tool.createHandler(strapi, { userAbility: { can: () => false } })({ args });
    assert.equal(denied.isError, true);
    assert.deepEqual(new Set(await pricesOf(first)), new Set([null]));
    const anonymous = await tool.createHandler(strapi, undefined)({ args });
    assert.equal(anonymous.isError, true);

    const allowed = { userAbility: { can: (action, subject) => action.endsWith("explorer.update") && subject === "api::product.product" } };
    const done = await tool.createHandler(strapi, allowed)({ args });
    assert.equal(done.isError, undefined);
    assert.equal(done.structuredContent.changed, true);
    assert.deepEqual(new Set(await pricesOf(first)), new Set([70]));

    const unknown = await tool.createHandler(strapi, allowed)({ args: { items: [{ odId: 987654321, purchasePrice: 1 }] } });
    assert.equal(unknown.isError, true);
    assert.match(unknown.structuredContent.message, /Nothing was changed/);
  });
});
