"use strict";

const { ORDER_UID } = require("../api/order/utils/order-stock");
const { registerMcpTool } = require("../storefront/mcp-tool");
const { READ, canReadProcurement } = require("./access");
const { formatProcurement } = require("./format");
const { RequestError, prepareSupplierOrder } = require("./prepare");
const T = require("./translations.uk.json");

const TOOL_NAME = "prepare_supplier_order";
const MAX_ID = 2147483647;
const CODE = /^[A-Za-z][A-Za-z0-9-]{0,63}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const STAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;

const buildSchemas = (z) => {
  const id = z.number().int().min(1).max(MAX_ID);
  const whole = z.number().int();
  const kop = whole.nullable();
  const share = z.number().nullable();
  const text = z.string().nullable();
  const code = z.string().regex(CODE);
  const codes = z.array(code);
  const positions = z.array(whole);

  const cursor = z.union([
    z.strictObject({ kind: z.literal("today"), day: z.string().regex(DAY), afterConfirmedAt: z.string().regex(STAMP), afterId: id }),
    z.strictObject({ kind: z.literal("undated"), afterId: id }),
  ]);
  const fee = z.number().min(0);
  const input = z.strictObject({
    orderId: id.optional().describe("Order number from the admin panel. Use it alone or with packingUah."),
    confirmedToday: z.literal(true).optional().describe("Orders that are confirmed now and got that status today, Kyiv time, five per page."),
    confirmedUndated: z.literal(true).optional().describe("Numbers of confirmed orders without a reliable confirmation date. No drafts are made for them."),
    cursor: cursor.optional().describe("nextCursor of the previous page of the same list, passed back unchanged."),
    packingUah: z
      .strictObject({ own: fee.optional(), storm: fee.optional(), kalyanchik: fee.optional() })
      .optional()
      .describe("Packing paid by the shop per dispatch, in hryvnias with at most two decimals, for this calculation only. Zero is a real fee. Not accepted with confirmedUndated."),
  });

  const card = {
    source: code.nullable(),
    model: text,
    option: text,
    colorSku: text,
    skuStatus: z.enum(["verified", "missing", "review"]).nullable(),
    url: text,
    checkedAt: text,
    priceCheckedAt: text,
    tableCheckedAt: text,
    priceScope: code.nullable(),
  };
  const offer = z.strictObject({
    ...card,
    unitCostKop: kop,
    costKop: kop,
    purchaseKop: kop,
    quality: code.nullable(),
    reason: code.nullable(),
    keepCost: z.boolean(),
    referencePriceKop: kop,
    referenceKind: z.enum(["site-price", "previous-price"]).nullable(),
    warnings: codes,
  });
  const named = {
    product: z.strictObject({ name: text, internalSku: id.nullable() }).nullable(),
    matchedBy: z.array(z.enum(["odId", "compositeId"])).nullable(),
  };
  const reference = z.strictObject({
    ...card,
    priceKop: kop,
    previousPriceKop: kop,
    keepCost: z.boolean(),
    reason: code.nullable(),
    warnings: codes,
    ...named,
  });
  const candidate = { source: code.nullable(), option: text, url: text, reason: code.nullable(), detail: code.nullable(), warnings: codes };

  const detail = z.strictObject({
    quality: code.nullable(),
    knownKop: kop,
    missing: z.array(z.strictObject({ source: code.nullable(), positions, reason: code.nullable() })),
  });
  const sums = { revenueKop: kop, purchaseKop: kop, costKop: kop, marginKop: kop, marginPercent: share };
  const goodsDetails = { revenueKop: detail, purchaseKop: detail, costKop: detail, marginKop: detail, marginPercent: detail };

  const row = z.strictObject({
    name: text,
    quantity: whole.min(1),
    revenueKop: kop,
    marginKop: kop,
    marginPercent: share,
    lines: z.array(
      z.strictObject({ position: whole, internalSku: id.nullable(), quantity: whole.min(1), revenueKop: kop, costKop: kop, marginKop: kop, marginPercent: share })
    ),
    offer,
    backupOffer: offer.nullable(),
    referenceOffers: z.array(reference),
    rejected: z.array(z.strictObject({ positions, ...candidate })),
    warnings: codes,
    stock: z.strictObject({ reserved: z.boolean(), available: whole.nullable() }).nullable(),
  });
  const list = z.strictObject({
    source: code,
    packing: z.strictObject({ amountKop: kop, origin: code }),
    totals: z.strictObject({ ...sums, details: z.strictObject(goodsDetails) }),
    rows: z.array(row),
    demand: z.array(z.strictObject({ model: text, option: text, colorSku: text, quantity: whole.min(1), positions, warnings: codes })),
  });
  const block = z.strictObject({
    source: code,
    items: z.array(z.strictObject({ name: text, model: text, color: text, sku: text, quantity: whole.min(1), url: text })),
    text: z.string(),
  });
  const plan = z.strictObject({
    dispatches: whole.min(1),
    partial: z.boolean(),
    warnings: codes,
    totals: z.strictObject({
      ...sums,
      packingKop: kop,
      afterPackingKop: kop,
      uncoveredRevenueKop: kop,
      details: z.strictObject({ ...goodsDetails, packingKop: detail, afterPackingKop: detail }),
    }),
    lists: z.array(list),
    dealerBlocks: z.array(block),
  });
  const comparison = z.strictObject({
    basis: code,
    goodsDeltaKop: kop,
    packingDeltaKop: kop,
    savingsKop: kop,
    extraDispatches: whole,
    quality: code,
    reasons: codes,
  });
  const manual = z.strictObject({
    position: whole,
    internalSku: id.nullable(),
    name: text,
    quantity: whole.min(1),
    revenueKop: kop,
    reason: code,
    until: text,
    candidates: z.array(z.strictObject({ ...candidate, ...named })),
    referenceOffers: z.array(reference),
  });
  const order = z.strictObject({
    orderId: id,
    status: text,
    statusChangedAt: text,
    disposition: z.enum(["draft", "skip", "review"]),
    reason: code.nullable(),
    buyerPackingKop: whole.min(0).nullable(),
    manual: z.array(manual),
    primary: plan.nullable(),
    alternative: plan.nullable(),
    comparison: comparison.nullable(),
    warnings: codes,
  });
  const page = {
    calculatedAt: z.string(),
    orders: z.array(order),
    undatedCount: whole.min(0).nullable(),
    undated: z.array(z.strictObject({ orderId: id, status: text, reason: code.nullable() })),
    nextCursor: cursor.nullable(),
    warnings: codes,
  };
  const optional = Object.fromEntries(Object.entries(page).map(([name, schema]) => [name, schema.optional()]));

  return {
    input,
    success: z.strictObject({ ok: z.literal(true), ...page }),
    output: z.strictObject({ ok: z.boolean(), message: z.string().optional(), ...optional }),
  };
};

const failure = (message) => ({
  content: [{ type: "text", text: message }],
  structuredContent: { ok: false, message },
  isError: true,
});

// What the log may say of a failure: the kind of error, never its text.
const kindOf = (error) => {
  if (typeof error?.code === "string" && SQLSTATE.test(error.code)) return `database ${error.code}`;
  const name = error?.constructor?.name;
  return typeof name === "string" && /^[A-Za-z]{1,40}$/.test(name) ? name : "unknown";
};

const buildProcurementTool = (z, now = () => new Date()) => {
  const schemas = buildSchemas(z);
  return {
    name: TOOL_NAME,
    title: "Prepare supplier order",
    description:
      "Read-only purchase draft for one order (orderId), for the orders confirmed today in Kyiv time (confirmedToday: true) or the list of confirmed orders without a date (confirmedUndated: true). Per order it returns what to take from own stock and what to order from Storm and Kalyanchik, with models, colour SKUs, links, prices marked as confirmed, estimated or unknown, margin on the goods, packing and, when splitting between dealers is cheaper, the second variant with the difference. buyerPackingKop is the agreed packing charge for the whole order in kopecks. It is null for skipped orders and orders under review. A variant that covers every line adds the charge once after packing. A partial variant leaves it out. dealerBlocks hold the text to copy to each dealer; everything else is internal. Orders nothing, sends nothing and changes nothing; purchases already made by hand are not tracked. Requires unconditional read access to orders, products, own-stock marks, supplier links, supplier items, suppliers and supplier watch settings. The text answer is in Ukrainian.",
    auth: { policies: [{ action: READ, subject: ORDER_UID }] },
    resolveInputSchema: () => schemas.input,
    resolveOutputSchema: () => schemas.output,
    createHandler: (strapi, context) => async ({ args }) => {
      if (!(await canReadProcurement(strapi, context))) return failure(T.error.denied);
      try {
        const result = schemas.success.parse(await prepareSupplierOrder(strapi, args, now()));
        return { content: [{ type: "text", text: formatProcurement(result) }], structuredContent: result };
      } catch (error) {
        if (error instanceof RequestError) return failure(Object.hasOwn(T.error, error.code) ? T.error[error.code] : T.error.request);
        strapi.log.error(`The procurement draft was not prepared (${kindOf(error)})`);
        return failure(T.error.failed);
      }
    },
  };
};

const registerProcurementMcpTool = (strapi, { zod, now } = {}) =>
  registerMcpTool(strapi, TOOL_NAME, (z) => buildProcurementTool(z, now), zod);

module.exports = { TOOL_NAME, buildProcurementTool, registerProcurementMcpTool };
