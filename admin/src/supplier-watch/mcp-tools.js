"use strict";

const { SUPPLIER_ITEM_UID, SUPPLIER_UID } = require("./content-types");
const { LinkRefusal, linkProductToSupplierItem } = require("./link");
const { formatRunReport } = require("./report");
const { runAndReport } = require("./run");
const { registerMcpTool } = require("../storefront/mcp-tool");

const RUN_TOOL = "supplier_watch_run";
const LINK_TOOL = "supplier_watch_link";
const PRODUCT_UID = "api::product.product";
const UPDATE = "plugin::content-manager.explorer.update";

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

// Checks every locale's draft the way the Content Manager does, so role conditions and locale limits apply.
const canUpdateProductDocument = async (strapi, userAbility, documentId) => {
  const contentManager = strapi.plugin("content-manager");
  const checker = contentManager.service("permission-checker").create({ userAbility, model: PRODUCT_UID });
  if (checker.cannot.update()) return false;
  const rows = await strapi.db.query(PRODUCT_UID).findMany({ select: ["locale"], where: { documentId } });
  for (const locale of new Set(rows.map((row) => row.locale))) {
    const permissionQuery = await checker.sanitizedQuery.update({ locale });
    const populate = await contentManager.service("populate-builder")(PRODUCT_UID).populateFromQuery(permissionQuery).build();
    const version = await contentManager.service("document-manager").findOne(documentId, PRODUCT_UID, { populate, locale, status: "draft" });
    if (!version || checker.cannot.update(version)) return false;
  }
  return true;
};

const failure = (message) => ({
  content: [{ type: "text", text: message }],
  structuredContent: { ok: false, message },
  isError: true,
});

const buildRunTool = (z, deps = {}) => ({
  name: RUN_TOOL,
  title: "Run supplier watch",
  description:
    "Crawls one supplier now: records its listed items (new, changed, gone) and, when the supplier's mode is apply, writes the price and stock changes of linked products and refreshes the storefront once. Sends the Telegram report and returns the run result; every list in it holds at most 50 entries and \"truncated\" counts what was left out. mode \"report\" only reports; a run can never be raised from report to apply. watchDocumentIds limits the run to some watches (gone items are not counted then). A manual run never moves the supplier's night schedule. May take minutes on a large supplier. Needs the update permission on suppliers, and on products unless mode is \"report\".",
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

const buildLinkTool = (z) => ({
  name: LINK_TOOL,
  title: "Link product to supplier item",
  description:
    "Links a product (every locale, draft and published, nothing is published) to a supplier item so the supplier watch keeps its price and stock in sync, or unlinks it with supplierItem null. supplierOption names the supplier's colour of this variant (as the supplier writes it); leave it out for products without colours. A colour the item does not list right now is still linked, with a warning naming the colours it lists. A supplier item in state new becomes linked. update_product cannot write these fields; use this tool. Needs the update permission on this product in every locale it has.",
  auth: { policies: [{ action: UPDATE, subject: PRODUCT_UID }] },
  resolveInputSchema: () =>
    z.object({
      product: z.string().min(1).describe("documentId of the product."),
      supplierItem: z.string().min(1).nullable().describe("documentId of the supplier item, or null to unlink."),
      supplierOption: z.string().nullable().optional().describe("The supplier's colour name of this variant."),
    }),
  resolveOutputSchema: () =>
    z.object({
      ok: z.boolean(),
      message: z.string().optional(),
      product: z.string().optional(),
      rows: z.number().int().optional(),
      supplierItem: z.object({ documentId: z.string(), name: z.string().nullable(), state: z.string().nullable() }).nullable().optional(),
      supplierOption: z.string().nullable().optional(),
      previousSupplierItems: z.array(z.string()).optional(),
      warning: z
        .object({ code: z.string(), message: z.string(), knownOptions: z.array(z.string()) })
        .nullable()
        .optional(),
    }),
  createHandler: (strapi, context) => async ({ args }) => {
    if (args.supplierItem !== null && !allows(context, SUPPLIER_ITEM_UID)) {
      return failure("Nothing was linked: linking needs the update permission on supplier items.");
    }
    try {
      if (!(await canUpdateProductDocument(strapi, context?.userAbility, args.product))) {
        return failure(`Nothing was linked: this token cannot update product ${args.product} in every locale.`);
      }
      const result = await linkProductToSupplierItem(strapi, args);
      const text = result.supplierItem
        ? `Linked ${result.rows} rows of product ${result.product} to supplier item ${result.supplierItem.documentId} (${result.supplierItem.state}).`
        : `Unlinked ${result.rows} rows of product ${result.product}.`;
      const warning = result.warning ? ` Warning: ${result.warning.message}` : "";
      return { content: [{ type: "text", text: `${text}${warning}` }], structuredContent: result };
    } catch (error) {
      const message = error instanceof LinkRefusal ? error.message : `Nothing was linked: ${error?.message ?? error}`;
      return failure(message);
    }
  },
});

const registerSupplierWatchMcpTools = (strapi, { zod, deps } = {}) => [
  registerMcpTool(strapi, RUN_TOOL, (z) => buildRunTool(z, deps), zod),
  registerMcpTool(strapi, LINK_TOOL, buildLinkTool, zod),
];

module.exports = { LINK_TOOL, MCP_LIST_CAP, RUN_TOOL, buildLinkTool, buildRunTool, capLists, registerSupplierWatchMcpTools };
