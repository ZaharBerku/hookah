"use strict";

const { errors } = require("@strapi/utils");
const { PRODUCT } = require("../compatibility/rules");
const { canonicalRouteProblem, readCanonicalRoutes, routePopulate } = require("../compatibility/canonical-route");
const { COMPANIONS, MAX_COMPANIONS, productKind, kindTypeSlug } = require("./kind");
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

const SPARE_CANDIDATES = 2;
const sku = (product) => product.odId ?? product.documentId;

function kindFilters(kind) {
  if (kind === "hookah-full" || kind === "hookah-shaft") return { category: { name: "hookah" } };
  if (kind === "tobacco" || kind === "coal") return { category: { name: kind } };
  const slug = kindTypeSlug(kind);
  return slug ? { category: { name: "accessory" }, type: { slugType: slug } } : null;
}

// Most profitable in-stock products of a kind, one per SKU, best first.
async function bestOfKind(strapi, kind, count, excludedSku) {
  const filters = kindFilters(kind);
  if (!filters) return [];
  const rows = await strapi.documents(PRODUCT).findMany({
    locale: "uk",
    status: "published",
    filters: { ...filters, numberOf: { $gt: 0 }, purchasePrice: { $notNull: true } },
    fields: ["name", "odId", "price", "discount", "purchasePrice"],
    populate: { category: { fields: ["name"] }, type: { fields: ["slugType"] } },
    sort: ["odId:asc", "documentId:asc"],
    limit: 10000,
  });
  const ranked = rows
    .filter((row) => productKind(row) === kind && marginShare(row) != null)
    .sort((a, b) => marginShare(b) - marginShare(a));
  const seen = new Set(excludedSku == null ? [] : [excludedSku]);
  const best = [];
  for (const row of ranked) {
    if (best.length === count) break;
    if (seen.has(sku(row))) continue;
    seen.add(sku(row));
    best.push(row.documentId);
  }
  return best;
}

// Each pick names a kind; its slot offers the best products of that kind, then the pick itself.
async function slotOptions(strapi, picks, source) {
  const samples = await strapi.documents(PRODUCT).findMany({
    locale: "uk",
    status: "published",
    filters: { documentId: { $in: picks } },
    limit: picks.length,
    fields: ["name"],
    populate: { category: { fields: ["name"] }, type: { fields: ["slugType"] } },
  });
  const kinds = picks.map((id) => productKind(samples.find((row) => row.documentId === id)));
  const wanted = new Map();
  for (const kind of kinds) if (kind) wanted.set(kind, (wanted.get(kind) ?? 0) + 1);
  const best = new Map(
    await Promise.all(
      [...wanted].map(async ([kind, count]) => [
        kind,
        await bestOfKind(strapi, kind, count + SPARE_CANDIDATES, source.odId),
      ])
    )
  );
  return picks.map((id, index) => [...new Set([...(best.get(kinds[index]) ?? []), id])]);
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
  const picks = (await companionIds(strapi, kind)).filter((id) => id !== source.documentId);
  if (!picks.length) return [];
  const slots = await slotOptions(strapi, picks, source);
  const ids = [...new Set(slots.flat())].filter((id) => id !== source.documentId);

  const targets = await strapi.documents(PRODUCT).findMany({
    locale,
    status: "published",
    filters: { documentId: { $in: ids } },
    limit: ids.length,
    fields: ["name", "odId", "compositeId", "numberOf", "price", "discount"],
    populate: {
      ...routePopulate,
      previewImage: { fields: ["url", "alternativeText", "formats"] },
    },
  });
  const canonical = locale === "uk" ? targets : await readCanonicalRoutes(strapi, ids);
  const usable = (id) => {
    const target = targets.find((product) => product.documentId === id);
    const route = canonical.find((row) => row.documentId === id);
    if (!target || target.price == null || canonicalRouteProblem(target, route, routable)) return null;
    return { target, route };
  };

  const seen = new Set(source.odId == null ? [] : [source.odId]);
  const result = [];
  for (const options of slots.slice(0, MAX_COMPANIONS)) {
    const offered = options
      .map(usable)
      .find((option) => option && option.target.numberOf > 0 && !seen.has(sku(option.target)));
    // A sold-out pick takes no place among the ones shown.
    const chosen = offered ?? (includeSoldOut ? usable(options.at(-1)) : null);
    if (!chosen || (!offered && chosen.target.numberOf > 0)) continue;
    const { target, route } = chosen;
    const inStock = Boolean(offered);
    if (inStock) seen.add(sku(target));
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
