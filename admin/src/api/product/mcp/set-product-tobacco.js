"use strict";

const { errors } = require("@strapi/utils");
const { lockDocumentRows } = require("../utils/stock");
const { registerMcpTool } = require("../../../storefront/mcp-tool");

const TOOL_NAME = "set_product_tobacco";
const PRODUCT_UID = "api::product.product";
const TOBACCO_UID = "api::tobacco.tobacco";
const WEIGHT_UID = "api::weight.weight";
const COMPONENT = "products.tobacco";
const UPDATE = "plugin::content-manager.explorer.update";
const PUBLISH = "plugin::content-manager.explorer.publish";

class Refusal extends Error {}

const zonePopulate = (strapi) => ({
  product: {
    on: Object.fromEntries(
      strapi
        .contentType(PRODUCT_UID)
        .attributes.product.components.map((uid) => [
          uid,
          uid === COMPONENT
            ? { populate: { tobacco: { fields: ["documentId"] }, weight: { fields: ["documentId", "size"] } } }
            : true,
        ])
    ),
  },
});

const versionOf = (strapi, documentId, locale, status) =>
  strapi.documents(PRODUCT_UID).findOne({ documentId, locale, status, populate: zonePopulate(strapi) });

const stateOf = (version) => {
  const component = version?.product?.[0];
  return {
    tobacco: component?.tobacco?.documentId ?? null,
    weightDocumentId: component?.weight?.documentId ?? null,
    weight: component?.weight?.size ?? null,
    productOdId: version?.productOdId ?? null,
  };
};

const isTobaccoOnly = (version) => version?.product?.length === 1 && version.product[0].__component === COMPONENT;

const publicState = ({ tobacco, weight, productOdId }) => ({ tobacco, weight, productOdId });

const plan = async (strapi, { productDocumentId, tobaccoDocumentId, weightDocumentId }) => {
  const rows = await strapi.db.query(PRODUCT_UID).findMany({
    select: ["locale"],
    where: { documentId: productDocumentId, publishedAt: null },
    orderBy: { locale: "asc" },
  });
  if (rows.length === 0) {
    throw new Refusal(`Product ${productDocumentId} not found.`);
  }
  const locales = [];
  for (const { locale } of rows) {
    const draft = await versionOf(strapi, productDocumentId, locale, "draft");
    const published = await versionOf(strapi, productDocumentId, locale, "published");
    if (!isTobaccoOnly(draft) || (published && !isTobaccoOnly(published))) {
      throw new Refusal(`Product ${productDocumentId} (${locale}) is not a tobacco product with exactly one tobacco component.`);
    }
    if (published && new Date(draft.updatedAt).getTime() > new Date(published.updatedAt).getTime()) {
      throw new Refusal(
        `Product ${productDocumentId} (${locale}) has unpublished changes. Publish or discard them in the admin first.`
      );
    }
    const before = stateOf(draft);
    const weight = weightDocumentId ?? before.weightDocumentId;
    if (!weight) {
      throw new Refusal(`Product ${productDocumentId} (${locale}) has no weight; pass weightDocumentId.`);
    }
    const tobacco = await strapi.documents(TOBACCO_UID).findOne({ documentId: tobaccoDocumentId, locale, status: "published" });
    if (!tobacco) {
      throw new Refusal(`Tobacco ${tobaccoDocumentId} has no published ${locale} version.`);
    }
    const target = await strapi.documents(WEIGHT_UID).findOne({ documentId: weight, status: "published", fields: ["size"] });
    if (!target) {
      throw new Refusal(`Weight ${weight} has no published version.`);
    }
    const unchanged = [draft, published]
      .filter(Boolean)
      .every((version) => {
        const state = stateOf(version);
        return state.tobacco === tobaccoDocumentId && state.weightDocumentId === weight;
      });
    locales.push({ locale, published: Boolean(published), before, weight, unchanged });
  }
  return locales;
};

const setProductTobacco = (strapi, args, { canPublish = true } = {}) =>
  strapi.db.transaction(async ({ trx }) => {
    await lockDocumentRows(strapi, trx, args.productDocumentId);
    const locales = await plan(strapi, args);
    const changes = locales.filter((entry) => !entry.unchanged);
    if (changes.some((entry) => entry.published) && !canPublish) {
      throw new Refusal("This token cannot publish products.");
    }
    const products = strapi.documents(PRODUCT_UID);
    for (const { locale, published, weight } of changes) {
      await products.update({
        documentId: args.productDocumentId,
        locale,
        data: {
          product: [{ __component: COMPONENT, tobacco: { documentId: args.tobaccoDocumentId, locale }, weight }],
        },
      });
      if (published) {
        await products.publish({ documentId: args.productDocumentId, locale });
      }
    }
    const result = [];
    for (const entry of locales) {
      const after = stateOf(await versionOf(strapi, args.productDocumentId, entry.locale, "draft"));
      result.push({
        locale: entry.locale,
        published: entry.published,
        before: publicState(entry.before),
        after: publicState(after),
      });
    }
    return {
      ok: true,
      changed: changes.length > 0,
      message:
        changes.length > 0
          ? `Product ${args.productDocumentId} now points at tobacco ${args.tobaccoDocumentId} in ${changes.map((entry) => entry.locale).join(", ")}.`
          : `Product ${args.productDocumentId} already points at tobacco ${args.tobaccoDocumentId} with that weight; nothing changed.`,
      productDocumentId: args.productDocumentId,
      locales: result,
    };
  });

const buildTool = (z) => {
  const state = z.object({
    tobacco: z.string().nullable(),
    weight: z.number().nullable(),
    productOdId: z.number().nullable(),
  });
  return {
    name: TOOL_NAME,
    title: "Set product tobacco",
    description:
      "Points a tobacco product at a tobacco entry (one flavour) and optionally a weight, in every locale of the product, and publishes the locales that were published. Products pointing at the same tobacco entry are shown as weights of one flavour. Refuses products with unpublished changes. Returns, per locale, the tobacco documentId, weight in grams and productOdId before and after.",
    auth: { policies: [{ action: UPDATE, subject: PRODUCT_UID }] },
    resolveInputSchema: () =>
      z.object({
        productDocumentId: z.string().min(1).describe("documentId of the product (one weight of a flavour)."),
        tobaccoDocumentId: z.string().min(1).describe("documentId of the tobacco entry (the flavour) to point at."),
        weightDocumentId: z
          .string()
          .min(1)
          .optional()
          .describe("documentId of the weight entry; leave out to keep the product's current weight."),
      }),
    resolveOutputSchema: () =>
      z.object({
        ok: z.boolean(),
        changed: z.boolean(),
        message: z.string(),
        productDocumentId: z.string().optional(),
        locales: z.array(z.object({ locale: z.string(), published: z.boolean(), before: state, after: state })),
      }),
    createHandler: (strapi, context) => async ({ args }) => {
      try {
        const result = await setProductTobacco(strapi, args, {
          canPublish: context?.userAbility ? context.userAbility.can(PUBLISH, PRODUCT_UID) : true,
        });
        return { content: [{ type: "text", text: result.message }], structuredContent: result };
      } catch (error) {
        if (!(error instanceof Refusal) && !(error instanceof errors.ApplicationError)) {
          throw error;
        }
        const result = { ok: false, changed: false, message: error.message, locales: [] };
        return { content: [{ type: "text", text: error.message }], structuredContent: result, isError: true };
      }
    },
  };
};

const registerSetProductTobaccoTool = (strapi, options = {}) => registerMcpTool(strapi, TOOL_NAME, buildTool, options.zod);

module.exports = { TOOL_NAME, Refusal, setProductTobacco, registerSetProductTobaccoTool };
