"use strict";

const { errors } = require("@strapi/utils");
const { readPublishedParts } = require("./read");
const { canonicalRouteProblem, readCanonicalRoutes } = require("./canonical-route");

async function compatibleParts(strapi, { compositeId, locale }) {
  if (!compositeId) return [];
  const parts = await readPublishedParts(strapi, { compositeId }, locale);
  if (!parts.length) return [];

  const canonical =
    locale === "uk"
      ? parts.map(({ target }) => target)
      : await readCanonicalRoutes(strapi, parts.map(({ target }) => target.documentId));

  return parts.flatMap(({ target, fit }) => {
    const route = canonical.find((row) => row.documentId === target.documentId);
    if (canonicalRouteProblem(target, route)) return [];
    const category = route.category.name;
    const typeSlug = route.type?.slugType;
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
        price: Number(target.price ?? 0),
        discount: target.discount == null ? null : Number(target.discount),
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
      price: Float!
      discount: Float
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
