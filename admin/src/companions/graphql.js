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

const CANDIDATE_BATCH = 8;
const sku = (product) => product.odId ?? product.documentId;

function kindFilters(kind) {
  if (kind === "hookah-full" || kind === "hookah-shaft") return { category: { name: "hookah" } };
  if (kind === "tobacco" || kind === "coal") return { category: { name: kind } };
  const slug = kindTypeSlug(kind);
  return slug ? { category: { name: "accessory" }, type: { slugType: slug } } : null;
}

// Most profitable in-stock products of a kind that are published in the locale, best first.
async function bestOfKind(strapi, kind, locale) {
  const filters = kindFilters(kind);
  if (!filters) return [];
  const query = {
    status: "published",
    filters: { ...filters, numberOf: { $gt: 0 }, purchasePrice: { $notNull: true } },
    sort: ["odId:asc", "documentId:asc"],
    limit: 10000,
  };
  const [rows, localized] = await Promise.all([
    strapi.documents(PRODUCT).findMany({
      ...query,
      locale: "uk",
      fields: ["name", "odId", "price", "discount", "purchasePrice"],
      populate: { category: { fields: ["name"] }, type: { fields: ["slugType"] } },
    }),
    locale === "uk" ? null : strapi.documents(PRODUCT).findMany({ ...query, locale, fields: ["odId"] }),
  ]);
  const inLocale = localized && new Set(localized.map((row) => row.documentId));
  return rows
    .filter((row) => productKind(row) === kind && marginShare(row) != null)
    .filter((row) => !inLocale || inLocale.has(row.documentId))
    .sort((a, b) => marginShare(b) - marginShare(a))
    .map((row) => row.documentId);
}

function readKindSamples(strapi, ids, status) {
  if (!ids.length) return [];
  return strapi.documents(PRODUCT).findMany({
    locale: "uk",
    status,
    filters: { documentId: { $in: ids } },
    limit: ids.length,
    fields: ["name"],
    populate: { category: { fields: ["name"] }, type: { fields: ["slugType"] } },
  });
}

// Each pick names a kind; its slot offers the best products of that kind, then the pick itself.
async function slotsOf(strapi, picks, source, locale, excluded) {
  const published = await readKindSamples(strapi, picks, "published");
  const known = new Set(published.map((row) => row.documentId));
  const drafts = await readKindSamples(strapi, picks.filter((id) => !known.has(id)), "draft");
  const samples = [...published, ...drafts];
  const kinds = picks.map((id) => productKind(samples.find((row) => row.documentId === id)));
  const best = new Map(
    await Promise.all(
      [...new Set(kinds.filter(Boolean))].map(async (kind) => [kind, await bestOfKind(strapi, kind, locale)])
    )
  );
  return picks.map((pick, index) => ({
    pick,
    candidates: (best.get(kinds[index]) ?? []).filter((id) => id !== source.documentId && !excluded.has(id)),
  }));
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

const targetIds = (list) => [...new Set((list ?? []).map((pick) => pick.targetDocumentId).filter(Boolean))];

async function companionList(strapi, kind) {
  const list = await strapi.documents(COMPANIONS).findFirst({
    status: "published",
    populate: {
      rules: { populate: { products: { fields: ["targetDocumentId"] } } },
      excluded: { fields: ["targetDocumentId"] },
    },
  });
  const rule = list?.rules?.find((entry) => entry.kind === kind);
  return { picks: targetIds(rule?.products), excluded: new Set(targetIds(list?.excluded)) };
}

async function companionProducts(strapi, { compositeId, locale, includeSoldOut = false }) {
  if (!compositeId || !["uk", "ru"].includes(locale)) return [];
  const found = await sourceKind(strapi, compositeId, locale);
  if (!found?.kind) return [];
  const { source, kind } = found;
  const { picks, excluded } = await companionList(strapi, kind);
  if (!picks.length) return [];
  const slots = await slotsOf(strapi, picks, source, locale, excluded);

  const loaded = new Map();
  const load = async (wanted) => {
    const ids = wanted.filter((id) => !loaded.has(id));
    if (!ids.length) return;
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
    for (const id of ids) {
      const target = targets.find((product) => product.documentId === id);
      const route = canonical.find((row) => row.documentId === id);
      const valid = target && target.price != null && !canonicalRouteProblem(target, route, routable);
      loaded.set(id, valid ? { target, route } : null);
    }
  };

  const seen = new Set(source.odId == null ? [] : [source.odId]);
  const offer = async (ids) => {
    for (let start = 0; start < ids.length; start += CANDIDATE_BATCH) {
      const batch = ids.slice(start, start + CANDIDATE_BATCH);
      await load(batch);
      const found = batch
        .map((id) => loaded.get(id))
        .find((option) => option && option.target.numberOf > 0 && !seen.has(sku(option.target)));
      if (found) return found;
    }
    return null;
  };

  const row = ({ target, route }, inStock) => ({
    name: target.name,
    inStock,
    imageUrl: thumbnailUrl(target.previewImage),
    compositeId: route.compositeId,
    category: route.category.name,
    brandSlug: route.brand.slug,
    typeSlug: route.type?.slugType,
    price: Number(target.price),
    discount: target.discount == null ? null : Number(target.discount),
  });

  await load(picks);
  const result = [];
  for (const { pick, candidates } of slots.slice(0, MAX_COMPANIONS)) {
    const sample = pick === source.documentId || excluded.has(pick) ? null : loaded.get(pick);
    const offered = await offer(sample ? [...candidates, pick] : candidates);
    // A sold-out pick takes no place among the ones shown.
    if (includeSoldOut && sample && !(sample.target.numberOf > 0)) result.push(row(sample, false));
    if (!offered) continue;
    seen.add(sku(offered.target));
    result.push(row(offered, true));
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
