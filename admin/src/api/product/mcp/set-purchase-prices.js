"use strict";

const { isBusyError } = require("../utils/stock");
const { registerMcpTool } = require("../../../storefront/mcp-tool");

const TOOL_NAME = "set_product_purchase_prices";
const PRODUCT_UID = "api::product.product";
const UPDATE = "plugin::content-manager.explorer.update";
const READ = "plugin::content-manager.explorer.read";
const FIELD = "purchasePrice";
const MAX_PRICE = 99_999_999.99;
const LOCK_TIMEOUT = "3s";
const BUSY_MESSAGE =
  "Busy: a product is being changed by an order or another save. Nothing was written; try again in a moment.";
const MAX_ITEMS = 200;

class Refusal extends Error {}

const columnsOf = (strapi) => {
  const meta = strapi.db.metadata.get(PRODUCT_UID);
  const column = (name) => meta.attributes[name].columnName ?? name;
  return {
    table: meta.tableName,
    odId: column("odId"),
    purchasePrice: column(FIELD),
    documentId: column("documentId"),
  };
};

const priceOf = (value) => (value === null || value === undefined ? null : Number(value));

/** Writes the purchase price to every row of each product (all locales, draft and published), all or nothing. */
const setPurchasePrices = async (strapi, items, { showBefore = true } = {}) => {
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
    const valid =
      price === null ||
      (typeof price === "number" && price >= 0 && price <= MAX_PRICE && Number.isInteger(Math.round(price * 1e6) / 1e4));
    if (!valid) {
      throw new Refusal(
        `Nothing was changed: the purchase price of product ${odId} must be null or a number from 0 to ${MAX_PRICE} with at most two decimals.`
      );
    }
    if (wanted.has(odId)) throw new Refusal(`Nothing was changed: product ${odId} is listed twice.`);
    wanted.set(odId, price === null ? null : Math.round(price * 100) / 100);
  }
  const { table, odId, purchasePrice, documentId } = columnsOf(strapi);
  return strapi.db.connection.transaction(async (trx) => {
    await trx.raw(`set local lock_timeout = '${LOCK_TIMEOUT}'`);
    const rows = await trx(table)
      .whereIn(odId, [...wanted.keys()])
      .orderBy("id")
      .forNoKeyUpdate()
      .select("id", odId, purchasePrice, documentId);
    const before = new Map();
    const documents = new Map();
    for (const row of rows) {
      const key = Number(row[odId]);
      if (!before.has(key)) before.set(key, new Set());
      before.get(key).add(priceOf(row[purchasePrice]));
      if (!documents.has(key)) documents.set(key, new Set());
      documents.get(key).add(row[documentId]);
    }
    const shared = [...documents].filter(([, ids]) => ids.size > 1).map(([key]) => key);
    if (shared.length) {
      throw new Refusal(`Nothing was changed: odId ${shared.join(", ")} matches several products.`);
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
      results.push({ odId: key, ...(showBefore && { before: previous }), after: price, changed });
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
    "Sets the purchase price (what the shop pays its supplier, a private field the public API never returns) of up to 200 products by odId, on every locale and on the draft and published rows alike, without publishing or touching any other field. All or nothing: an unknown odId or a bad price changes nothing. Send null to clear a price. The order report uses the price to fill the shop's share for new order lines. Needs the update permission on the purchase price of products; the previous price is returned only to a token that may also read it. A product form left open in the admin panel and saved afterwards writes its old value back.",
  auth: { policies: [{ action: UPDATE, subject: PRODUCT_UID }] },
  resolveInputSchema: () =>
    z.object({
      items: z
        .array(
          z.object({
            odId: z.number().int().positive().describe("odId of the product."),
            purchasePrice: z
              .number()
              .min(0)
              .max(MAX_PRICE)
              .nullable()
              .describe("Purchase price in hryvnias with at most two decimals; null clears it."),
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
          before: z.array(z.number().nullable()).optional(),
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
    const can = (action) =>
      typeof context?.userAbility?.can === "function" && context.userAbility.can(action, PRODUCT_UID, FIELD) === true;
    if (!can(UPDATE)) return fail("Nothing was changed: this token may not update the purchase price of products.");
    try {
      const result = await setPurchasePrices(strapi, args?.items, { showBefore: can(READ) });
      return { content: [{ type: "text", text: result.message }], structuredContent: result };
    } catch (error) {
      if (isBusyError(error)) return fail(BUSY_MESSAGE);
      return fail(
        error instanceof Refusal ? error.message : `Nothing was changed: the update failed (${error?.message ?? error}).`
      );
    }
  },
});

const registerSetPurchasePricesTool = (strapi, options = {}) => registerMcpTool(strapi, TOOL_NAME, buildTool, options.zod);

module.exports = { TOOL_NAME, MAX_ITEMS, Refusal, buildTool, setPurchasePrices, registerSetPurchasePricesTool };
