"use strict";

const { errors } = require("@strapi/utils");
const { PRODUCT } = require("../compatibility/rules");
const { canonicalRouteProblem, readCanonicalRoutes, routePopulate } = require("../compatibility/canonical-route");
const { COMPANIONS, MAX_COMPANIONS, productKind } = require("./kind");
const { thumbnailUrl } = require("../media/thumbnail-url");

const routeCategories = new Set(["accessory", "hookah", "coal", "tobacco", "bong"]);
const routable = (product) => routeCategories.has(product?.category?.name);

function marginShare(product) {
  if (product?.purchasePrice == null) return null;
  const discount = Number(product.discount) || 0;
  const price = Number(product.price);
  const sale = discount ? Math.floor(price - price * (discount / 100)) : price;
  const cost = Number(product.purchasePrice);
  return sale > 0 && Number.isFinite(cost) ? (sale - cost) / sale : null;
}

// Stable: products without a purchase price keep the editor's order after the ones that have it.
function byMargin(ids, targets) {
  const share = new Map(targets.map((product) => [product.documentId, marginShare(product) ?? -Infinity]));
  const rank = (id) => share.get(id) ?? -Infinity;
  return [...ids].sort((a, b) => (rank(a) === rank(b) ? 0 : rank(b) - rank(a)));
}

async function sourceKind(strapi, compositeId, locale) {
  const source = await strapi.documents(PRODUCT).findFirst({
    filters: { compositeId },
    locale,
    status: "published",
    fields: ["name", "odId"],
    populate: { category: { fields: ["name"] }, type: { fields: ["slugType"] } },
  });
  if (!source) return null;
  if (locale === "uk") return { source, kind: productKind(source) };
  const uk = await strapi.documents(PRODUCT).findOne({
    documentId: source.documentId,
    locale: "uk",
    status: "published",
    fields: ["name"],
  });
  return uk ? { source, kind: productKind({ ...source, name: uk.name }) } : null;
}

async function companionIds(strapi, kind) {
  const list = await strapi.documents(COMPANIONS).findFirst({
    status: "published",
    populate: { rules: { populate: { products: { fields: ["targetDocumentId"] } } } },
  });
  const rule = list?.rules?.find((entry) => entry.kind === kind);
  return [...new Set((rule?.products ?? []).map((pick) => pick.targetDocumentId).filter(Boolean))];
}

async function companionProducts(strapi, { compositeId, locale, includeSoldOut = false }) {
  if (!compositeId || !["uk", "ru"].includes(locale)) return [];
  const found = await sourceKind(strapi, compositeId, locale);
  if (!found?.kind) return [];
  const { source, kind } = found;
  const ids = (await companionIds(strapi, kind)).filter((id) => id !== source.documentId);
  if (!ids.length) return [];

  const targets = await strapi.documents(PRODUCT).findMany({
    locale,
    status: "published",
    filters: { documentId: { $in: ids } },
    limit: ids.length,
    fields: ["name", "odId", "compositeId", "numberOf", "price", "discount", "purchasePrice"],
    populate: {
      ...routePopulate,
      previewImage: { fields: ["url", "alternativeText", "formats"] },
    },
  });
  const canonical = locale === "uk" ? targets : await readCanonicalRoutes(strapi, ids);

  const seen = new Set(source.odId == null ? [] : [source.odId]);
  const result = [];
  let shown = 0;
  for (const id of byMargin(ids, targets)) {
    if (shown === MAX_COMPANIONS) break;
    const target = targets.find((product) => product.documentId === id);
    const route = canonical.find((row) => row.documentId === id);
    const inStock = target?.numberOf > 0;
    if (!target || (!inStock && !includeSoldOut) || target.price == null) continue;
    if (canonicalRouteProblem(target, route, routable)) continue;
    // A sold-out companion takes no place among the ones shown.
    if (inStock) {
      const sku = target.odId ?? target.documentId;
      if (seen.has(sku)) continue;
      seen.add(sku);
      shown++;
    }
    const image = target.previewImage;
    result.push({
      name: target.name,
      inStock,
      imageUrl: thumbnailUrl(image),
      compositeId: route.compositeId,
      category: route.category.name,
      brandSlug: route.brand.slug,
      typeSlug: route.type?.slugType,
      price: Number(target.price),
      discount: target.discount == null ? null : Number(target.discount),
    });
  }
  return result;
}

module.exports = (strapi) => ({
  typeDefs: `
    type CompanionProduct {
      name: String!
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
      companionProducts(compositeId: String!, locale: I18NLocaleCode!, includeSoldOut: Boolean = false): [CompanionProduct!]!
    }
  `,
  resolvers: {
    Query: {
      companionProducts(_, args, { state }) {
        if (state.auth?.strategy?.name !== "content-api-token")
          throw new errors.ForbiddenError();
        return companionProducts(strapi, args);
      },
    },
  },
  resolversConfig: {
    "Query.companionProducts": {
      auth: { scope: ["api::product.product.find"] },
    },
  },
});

module.exports.companionProducts = companionProducts;
module.exports.routable = routable;
module.exports.marginShare = marginShare;
module.exports.byMargin = byMargin;
