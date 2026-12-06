"use strict";

const { z } = require("@strapi/utils");
const {
  ASSIGNMENT_FIELD,
  assignmentChecker,
  checkCatalogWrite,
  catalogDrafts,
} = require("./assignment-permissions");
const { checkProductAction } = require("./editor-permissions");
const { productVersions } = require("./document-middleware");
const { lockDocumentRows } = require("../api/product/utils/stock");

async function readableResult(instance, documentId, result, { checker, requested }) {
  const body = result.structuredContent;
  if (!body?.data) return result;
  const drafts = await catalogDrafts(instance, documentId ?? body.data.documentId, checker, "read");
  const readable = new Set(drafts.filter((draft) => checker.can.read(draft)).map((draft) => draft.locale));
  let output = { data: null };
  if (readable.has(requested)) {
    output = body;
    if (body.meta?.availableLocales) {
      body.meta.availableLocales = body.meta.availableLocales.filter((entry) => readable.has(entry.locale));
    }
    if (Array.isArray(body.data.localizations)) {
      body.data.localizations = body.data.localizations.filter((entry) => readable.has(entry.locale));
    }
  }
  return { ...result, structuredContent: output, content: [{ type: "text", text: JSON.stringify(output) }] };
}

function registerCatalogAssignmentInput(strapi) {
  const mcp = strapi.ai?.mcp;
  if (!mcp?.isEnabled()) return;
  const register = mcp.registerTool.bind(mcp);
  let createSchema;
  const locale = z
    .string()
    .refine(async (code) => {
      const locales = await strapi.localization.getLocales();
      return locales.some((entry) => entry.code === code);
    }, "Choose an installed locale.")
    .optional()
    .describe("Installed locale code. Defaults to the default locale.");
  mcp.registerTool = (tool) => {
    if (["publish_product", "unpublish_product", "discard_product_draft"].includes(tool.name)) {
      return register({
        ...tool,
        createHandler(instance, context) {
          const handle = tool.createHandler(instance, context);
          return (request) => instance.db.transaction(async ({ trx }) => {
            const { documentId, locale, discardDraft } = request.args;
            await lockDocumentRows(instance, trx, documentId);
            if (tool.name !== "unpublish_product" || discardDraft) {
              const action = tool.name === "publish_product" ? "publish" : "discardDraft";
              await checkProductAction(instance, context, { action, params: request.args }, await productVersions(instance, documentId));
            }
            return readableResult(instance, documentId, await handle(request), {
              checker: assignmentChecker(instance, context.userAbility),
              requested: locale ?? await instance.localization.getDefaultLocale(),
            });
          });
        },
      });
    }
    if (tool.name !== "create_product" && tool.name !== "update_product") return register(tool);
    const update = tool.name === "update_product";
    if (!update) createSchema = tool.resolveInputSchema;
    return register({
      ...tool,
      resolveInputSchema(context) {
        const schema = tool.resolveInputSchema(context);
        const checker = assignmentChecker(strapi, context.userAbility);
        let data = schema.shape.data;
        if (update) {
          data = data.extend(createSchema(context).shape.data.shape).partial();
        }
        if (
          checker.can.create(undefined, ASSIGNMENT_FIELD) ||
          (update && checker.can.update(undefined, ASSIGNMENT_FIELD))
        ) {
          data = data.extend({ [ASSIGNMENT_FIELD]: z.string().nullish() });
        }
        return schema.extend(update ? { data, locale } : { data });
      },
      createHandler(instance, context) {
        const handle = tool.createHandler(instance, context);
        return async (request) => {
          const { documentId, data } = request.args;
          if (!update && !Object.hasOwn(data, ASSIGNMENT_FIELD)) return handle(request);
          return instance.db.transaction(async ({ trx }) => {
            if (documentId) await lockDocumentRows(instance, trx, documentId);
            const access = await checkCatalogWrite(instance, context, request.args);
            return readableResult(instance, documentId, await handle(request), access);
          });
        };
      },
    });
  };
}

module.exports = { registerCatalogAssignmentInput };
