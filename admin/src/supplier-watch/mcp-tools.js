"use strict";

const { SUPPLIER_ITEM_UID, SUPPLIER_UID } = require("./content-types");
const { LinkRefusal, linkProductToSupplierItem, unlinkProductFromSupplierItem } = require("./link");
const { OwnStockRefusal, setOwnStock } = require("./own-stock");
const { PRODUCT_UID, UPDATE, canUpdateProductDocument } = require("./permissions");
const { formatRunReport } = require("./report");
const { runAndReport } = require("./run");
const { registerMcpTool } = require("../storefront/mcp-tool");

const RUN_TOOL = "supplier_watch_run";
const LINK_TOOL = "supplier_watch_link";
const UNLINK_TOOL = "supplier_watch_unlink";
const OWN_STOCK_TOOL = "supplier_watch_own_stock";

const MCP_LIST_CAP = 50;

// `truncated` maps the path of each cut list to the number of entries left out.
const capLists = (result, cap = MCP_LIST_CAP) => {
  const truncated = {};
  const walk = (value, path) => {
    if (Array.isArray(value)) {
      if (value.length > cap) truncated[path] = value.length - cap;
      return value.slice(0, cap).map((entry, index) => walk(entry, `${path}.${index}`));
    }
    if (value && typeof value === "object" && !(value instanceof Date)) {
      return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, walk(entry, path ? `${path}.${key}` : key)]));
    }
    return value;
  };
  const capped = walk(result, "");
  return { ...capped, listCap: cap, truncated };
};

const allows = (context, subject) =>
  typeof context?.userAbility?.can === "function" && context.userAbility.can(UPDATE, subject) === true;

const failure = (message) => ({
  content: [{ type: "text", text: message }],
  structuredContent: { ok: false, message },
  isError: true,
});

const buildRunTool = (z, deps = {}) => ({
  name: RUN_TOOL,
  title: "Run supplier watch",
  description:
    "Crawls one supplier now: records its listed items (new, changed, gone) and, when the supplier's mode is apply, writes the price and stock changes of every product linked to it, deciding with the fresh data of all the suppliers each product is linked to, and refreshes the storefront once; products marked as our own stock (supplier_watch_own_stock) are never changed and only counted. Sends the Telegram report and returns the run result; every list in it holds at most 50 entries and \"truncated\" counts what was left out. mode \"report\" only reports; a run can never be raised from report to apply. watchDocumentIds limits the run to some watches (gone items are not counted then). A manual run never moves the supplier's night schedule. May take minutes on a large supplier. Needs the update permission on suppliers, and on products unless mode is \"report\".",
  auth: { policies: [{ action: UPDATE, subject: SUPPLIER_UID }] },
  resolveInputSchema: () =>
    z.object({
      supplier: z.string().min(1).describe("documentId of the supplier."),
      mode: z.enum(["report", "apply"]).optional().describe("\"report\" to only report; leave out to use the supplier's mode."),
      watchDocumentIds: z.array(z.string().min(1)).min(1).optional().describe("documentIds of the watches to run; all enabled watches when left out."),
    }),
  resolveOutputSchema: () =>
    z.looseObject({
      status: z.string(),
      mode: z.string().optional(),
      telegram: z.looseObject({ sent: z.boolean() }).optional(),
      ok: z.boolean().optional(),
      message: z.string().optional(),
    }),
  createHandler: (strapi, context) => async ({ args }) => {
    if (args.mode !== "report" && !allows(context, PRODUCT_UID)) {
      return failure('Nothing was run: applying changes needs the update permission on products. Pass mode "report" to only report.');
    }
    try {
      const { result, telegram } = await runAndReport({
        strapi,
        supplier: args.supplier,
        mode: args.mode ?? null,
        watchDocumentIds: args.watchDocumentIds ?? null,
        deps,
      });
      return {
        content: [{ type: "text", text: formatRunReport(result).join("\n") }],
        structuredContent: capLists({ ...result, telegram }),
        ...(result.status === "failed" ? { isError: true } : {}),
      };
    } catch (error) {
      return failure(`The supplier watch run failed: ${error?.message ?? error}`);
    }
  },
});

const linksSchema = (z) =>
  z.array(
    z.object({
      supplierItem: z.string().nullable(),
      itemName: z.string().nullable(),
      supplier: z.object({ documentId: z.string(), name: z.string().nullable() }).nullable(),
      supplierOption: z.string().nullable(),
    })
  );

const itemSchema = (z) =>
  z.object({ documentId: z.string(), name: z.string().nullable(), state: z.string().nullable(), supplier: z.string().nullable() });

// The link and own stock tools need the update permission on supplier items and on the product in every locale.
const guardedHandler = (strapi, context, verb, run) => async ({ args }) => {
  if (!allows(context, SUPPLIER_ITEM_UID)) {
    return failure(`Nothing was ${verb}: this needs the update permission on supplier items.`);
  }
  try {
    if (!(await canUpdateProductDocument(strapi, context?.userAbility, args.product))) {
      return failure(`Nothing was ${verb}: this token cannot update product ${args.product} in every locale.`);
    }
    return await run(args);
  } catch (error) {
    const refused = error instanceof LinkRefusal || error instanceof OwnStockRefusal;
    const message = refused ? error.message : `Nothing was ${verb}: ${error?.message ?? error}`;
    return failure(message);
  }
};

const linksText = (links) =>
  links.length === 0
    ? "It has no supplier links now."
    : `Its links now: ${links.map((link) => `${link.supplier?.name ?? "?"} ${link.supplierItem}${link.supplierOption ? ` (${link.supplierOption})` : ""}`).join("; ")}.`;

const buildLinkTool = (z) => ({
  name: LINK_TOOL,
  title: "Link product to supplier item",
  description:
    "Adds a link from a product (every locale, draft and published, nothing is published) to one supplier item, or updates the colour of that link, so the supplier watch keeps its price and stock in sync. A product may be linked to items of several suppliers; links to other items are kept. Only suppliers that are enabled and in apply mode decide, and an item ignored by a person never does: stock is 10 while any of their linked items with fresh data is in stock and 0 only when every one has fresh data and none is; the price is the RRP of the in-stock item of the supplier with the lowest priority number, or, while none is in stock, of the best-ranked item that is not gone. supplierOption names the supplier's colour of this variant (as that supplier writes it); leave it out for products without colours and for suppliers that list every colour as a separate item (refused there). A colour the item does not list right now is still linked, with a warning naming the colours it lists. A supplier item in state new becomes linked. To remove a link use supplier_watch_unlink. Needs the update permission on supplier items and on this product in every locale it has.",
  auth: { policies: [{ action: UPDATE, subject: PRODUCT_UID }] },
  resolveInputSchema: () =>
    z.object({
      product: z.string().min(1).describe("documentId of the product."),
      supplierItem: z.string().min(1).describe("documentId of the supplier item."),
      supplierOption: z.string().nullable().optional().describe("The supplier's colour name of this variant."),
    }),
  resolveOutputSchema: () =>
    z.object({
      ok: z.boolean(),
      message: z.string().optional(),
      product: z.string().optional(),
      rows: z.number().int().optional(),
      created: z.boolean().optional(),
      supplierItem: itemSchema(z).optional(),
      supplierOption: z.string().nullable().optional(),
      previousOption: z.string().nullable().optional(),
      links: linksSchema(z).optional(),
      warning: z
        .object({ code: z.string(), message: z.string(), knownOptions: z.array(z.string()) })
        .nullable()
        .optional(),
    }),
  createHandler: (strapi, context) =>
    guardedHandler(strapi, context, "linked", async (args) => {
      const result = await linkProductToSupplierItem(strapi, args);
      const verb = result.created ? "Linked" : "Updated the link of";
      const text = `${verb} ${result.rows} rows of product ${result.product} to supplier item ${result.supplierItem.documentId} (${result.supplierItem.state}). ${linksText(result.links)}`;
      const warning = result.warning ? ` Warning: ${result.warning.message}` : "";
      return { content: [{ type: "text", text: `${text}${warning}` }], structuredContent: result };
    }),
});

const buildUnlinkTool = (z) => ({
  name: UNLINK_TOOL,
  title: "Unlink product from supplier item",
  description:
    "Removes the link from a product to one supplier item; its links to other supplier items stay. A product without any link is no longer touched by the supplier watch. Removing a link that does not exist changes nothing and returns removed false. Needs the update permission on supplier items and on this product in every locale it has.",
  auth: { policies: [{ action: UPDATE, subject: PRODUCT_UID }] },
  resolveInputSchema: () =>
    z.object({
      product: z.string().min(1).describe("documentId of the product."),
      supplierItem: z.string().min(1).describe("documentId of the supplier item to unlink."),
    }),
  resolveOutputSchema: () =>
    z.object({
      ok: z.boolean(),
      message: z.string().optional(),
      product: z.string().optional(),
      removed: z.boolean().optional(),
      supplierItem: itemSchema(z).optional(),
      links: linksSchema(z).optional(),
    }),
  createHandler: (strapi, context) =>
    guardedHandler(strapi, context, "unlinked", async (args) => {
      const result = await unlinkProductFromSupplierItem(strapi, args);
      const text = result.removed
        ? `Unlinked product ${result.product} from supplier item ${result.supplierItem.documentId}.`
        : `Product ${result.product} was not linked to supplier item ${result.supplierItem.documentId}.`;
      return { content: [{ type: "text", text: `${text} ${linksText(result.links)}` }], structuredContent: result };
    }),
});

const ownStockText = (result) => {
  const name = result.productName ? ` (${result.productName})` : "";
  const links = result.links.length === 0 ? "" : ` Its ${result.links.length} supplier links stay${result.ownStock ? " and are ignored" : ""}.`;
  if (result.ownStock) {
    const status = result.changed ? "is now marked" : "was already marked";
    return `Product ${result.product}${name} ${status} as our own stock: the supplier watch no longer changes its price or stock, and a supplier item linked only to own stock is never offered as new.${links}`;
  }
  const status = result.changed ? "is back under supplier control from the next run" : "was not marked as our own stock";
  return `Product ${result.product}${name} ${status}.${links}`;
};

const buildOwnStockTool = (z) => ({
  name: OWN_STOCK_TOOL,
  title: "Mark product as own stock",
  description:
    "Marks a product (every locale, draft and published, nothing is published) as our own stock, which we check and update ourselves: no supplier watch run changes its price or stock, whatever its supplier links say (they stay and are ignored), it does not count toward a supplier's safety valve, and the report only counts it. ownStock false returns it to supplier control; the next run decides its price and stock again, nothing is written now. note is an optional reason kept with the mark. Read the marks with list_supplier-own-stock. Needs the update permission on supplier items and on this product in every locale it has.",
  auth: { policies: [{ action: UPDATE, subject: PRODUCT_UID }] },
  resolveInputSchema: () =>
    z.object({
      product: z.string().min(1).describe("documentId of the product."),
      ownStock: z.boolean().describe("true to mark the product as our own stock, false to return it to supplier control."),
      note: z.string().nullable().optional().describe("Why the product is our own stock; null clears it."),
    }),
  resolveOutputSchema: () =>
    z.object({
      ok: z.boolean(),
      message: z.string().optional(),
      product: z.string().optional(),
      productName: z.string().nullable().optional(),
      ownStock: z.boolean().optional(),
      changed: z.boolean().optional(),
      rows: z.number().int().optional(),
      note: z.string().nullable().optional(),
      links: linksSchema(z).optional(),
    }),
  createHandler: (strapi, context) =>
    guardedHandler(strapi, context, "changed", async (args) => {
      const result = await setOwnStock(strapi, args);
      return { content: [{ type: "text", text: ownStockText(result) }], structuredContent: result };
    }),
});

const registerSupplierWatchMcpTools = (strapi, { zod, deps } = {}) => [
  registerMcpTool(strapi, RUN_TOOL, (z) => buildRunTool(z, deps), zod),
  registerMcpTool(strapi, LINK_TOOL, buildLinkTool, zod),
  registerMcpTool(strapi, UNLINK_TOOL, buildUnlinkTool, zod),
  registerMcpTool(strapi, OWN_STOCK_TOOL, buildOwnStockTool, zod),
];

module.exports = {
  LINK_TOOL,
  MCP_LIST_CAP,
  OWN_STOCK_TOOL,
  RUN_TOOL,
  UNLINK_TOOL,
  buildLinkTool,
  buildOwnStockTool,
  buildRunTool,
  buildUnlinkTool,
  capLists,
  registerSupplierWatchMcpTools,
};
