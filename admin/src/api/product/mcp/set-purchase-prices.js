"use strict";

const { registerMcpTool } = require("../../../storefront/mcp-tool");

const TOOL_NAME = "set_product_purchase_prices";
const PRODUCT_UID = "api::product.product";
const UPDATE = "plugin::content-manager.explorer.update";
const MAX_ITEMS = 200;

class Refusal extends Error {}

const columnsOf = (strapi) => {
  const meta = strapi.db.metadata.get(PRODUCT_UID);
  const column = (name) => meta.attributes[name].columnName ?? name;
  return { table: meta.tableName, odId: column("odId"), purchasePrice: column("purchasePrice") };
};

const priceOf = (value) => (value === null || value === undefined ? null : Number(value));

/** Writes the purchase price to every row of each product (all locales, draft and published), all or nothing. */
const setPurchasePrices = async (strapi, items) => {
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_ITEMS) {
    throw new Refusal(`Nothing was changed: send between 1 and ${MAX_ITEMS} items.`);
  }
  const wanted = new Map();
  for (const item of items) {
    const odId = item?.odId;
    const price = item?.purchasePrice ?? null;
    if (!Number.isInteger(odId) || odId <= 0) {
      throw new Refusal(`Nothing was changed: ${JSON.stringify(odId)} is not a product odId.`);
    }
    if (price !== null && (typeof price !== "number" || !Number.isFinite(price) || price < 0)) {
      throw new Refusal(`Nothing was changed: the purchase price of product ${odId} must be a number of 0 or more, or null.`);
    }
    if (wanted.has(odId)) throw new Refusal(`Nothing was changed: product ${odId} is listed twice.`);
    wanted.set(odId, price);
  }
  const { table, odId, purchasePrice } = columnsOf(strapi);
  return strapi.db.connection.transaction(async (trx) => {
    const rows = await trx(table).whereIn(odId, [...wanted.keys()]).forUpdate().select("id", odId, purchasePrice);
    const before = new Map();
    for (const row of rows) {
      const key = Number(row[odId]);
      if (!before.has(key)) before.set(key, new Set());
      before.get(key).add(priceOf(row[purchasePrice]));
    }
    const unknown = [...wanted.keys()].filter((key) => !before.has(key));
    if (unknown.length) {
      throw new Refusal(`Nothing was changed: no product has odId ${unknown.join(", ")}.`);
    }
    const results = [];
    for (const [key, price] of wanted) {
      const previous = [...before.get(key)];
      const changed = previous.length !== 1 || previous[0] !== price;
      if (changed) await trx(table).where(odId, key).update({ [purchasePrice]: price });
      results.push({ odId: key, before: previous, after: price, changed });
    }
    const count = results.filter((entry) => entry.changed).length;
    return {
      ok: true,
      changed: count > 0,
      message: `Purchase price set on ${count} of ${results.length} products.`,
      products: results,
    };
  });
};

const buildTool = (z) => ({
  name: TOOL_NAME,
  title: "Set product purchase prices",
  description:
    "Sets the purchase price (what the shop pays its supplier, a private field the public API never returns) of up to 200 products by odId, on every locale and on the draft and published rows alike, without publishing or touching any other field. All or nothing: an unknown odId or a bad price changes nothing. Send null to clear a price. The order report uses the price to fill the shop's share for new order lines. Needs the update permission on products. Returns the previous and the new price per product.",
  auth: { policies: [{ action: UPDATE, subject: PRODUCT_UID }] },
  resolveInputSchema: () =>
    z.object({
      items: z
        .array(
          z.object({
            odId: z.number().int().positive().describe("odId of the product."),
            purchasePrice: z.number().min(0).nullable().describe("Purchase price in hryvnias; null clears it."),
          })
        )
        .min(1)
        .max(MAX_ITEMS),
    }),
  resolveOutputSchema: () =>
    z.object({
      ok: z.boolean(),
      changed: z.boolean(),
      message: z.string(),
      products: z.array(
        z.object({
          odId: z.number(),
          before: z.array(z.number().nullable()),
          after: z.number().nullable(),
          changed: z.boolean(),
        })
      ),
    }),
  createHandler: (strapi, context) => async ({ args }) => {
    const fail = (message) => ({
      content: [{ type: "text", text: message }],
      structuredContent: { ok: false, changed: false, message, products: [] },
      isError: true,
    });
    const allowed =
      typeof context?.userAbility?.can === "function" && context.userAbility.can(UPDATE, PRODUCT_UID) === true;
    if (!allowed) return fail("Nothing was changed: this token may not update products.");
    try {
      const result = await setPurchasePrices(strapi, args?.items);
      return { content: [{ type: "text", text: result.message }], structuredContent: result };
    } catch (error) {
      return fail(
        error instanceof Refusal ? error.message : `Nothing was changed: the update failed (${error?.message ?? error}).`
      );
    }
  },
});

const registerSetPurchasePricesTool = (strapi, options = {}) => registerMcpTool(strapi, TOOL_NAME, buildTool, options.zod);

module.exports = { TOOL_NAME, MAX_ITEMS, Refusal, buildTool, setPurchasePrices, registerSetPurchasePricesTool };
