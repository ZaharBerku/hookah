"use strict";

const { errors } = require("@strapi/utils");
const { readPublishedParts } = require("./read");
const { PRODUCT, eligibleProduct } = require("./rules");

async function compatibleParts(strapi, { compositeId, locale }) {
  if (!compositeId) return [];
  const parts = await readPublishedParts(strapi, { compositeId }, locale);
  if (!parts.length) return [];

  const canonical =
    locale === "uk"
      ? parts.map(({ target }) => target)
      : await strapi.documents(PRODUCT).findMany({
          locale: "uk",
          status: "published",
          filters: {
            documentId: { $in: parts.map(({ target }) => target.documentId) },
          },
          limit: parts.length,
          fields: ["compositeId"],
          populate: {
            category: { fields: ["name"] },
            brand: { fields: ["slug"] },
            type: { fields: ["slugType"] },
          },
        });

  return parts.flatMap(({ target, fit }) => {
    const route = canonical.find((row) => row.documentId === target.documentId);
    if (
      !eligibleProduct(route) ||
      !target.name ||
      !target.compositeId ||
      route.compositeId !== target.compositeId ||
      route.category.name !== target.category?.name ||
      !route.brand?.slug ||
      route.brand.slug !== target.brand?.slug
    )
      return [];
    const category = route.category.name;
    const typeSlug = route.type?.slugType;
    if (category !== "hookah" && (!typeSlug || typeSlug !== target.type?.slugType)) return [];
    const image = target.previewImage;
    return [
      {
        name: target.name,
        fit,
        inStock: target.numberOf > 0,
        imageUrl: image?.formats?.thumbnail?.webp?.url || image?.formats?.thumbnail?.url || image?.url,
        compositeId: route.compositeId,
        category,
        brandSlug: route.brand.slug,
        typeSlug,
      },
    ];
  });
}

module.exports = (strapi) => ({
  typeDefs: `
    type CompatiblePart {
      name: String!
      fit: String!
      inStock: Boolean!
      imageUrl: String
      compositeId: String!
      category: String!
      brandSlug: String!
      typeSlug: String
    }
    extend type Query {
      compatibleParts(compositeId: String!, locale: I18NLocaleCode!): [CompatiblePart!]!
    }
  `,
  resolvers: {
    Query: {
      compatibleParts(_, args, { state }) {
        if (state.auth?.strategy?.name !== "content-api-token")
          throw new errors.ForbiddenError();
        return compatibleParts(strapi, args);
      },
    },
  },
  resolversConfig: {
    "Query.compatibleParts": {
      auth: { scope: ["api::product.product.find"] },
    },
  },
});
