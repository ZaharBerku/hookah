"use strict";

const { errors } = require("@strapi/utils");
const { PRODUCT, eligibleProduct } = require("./rules");

const { colorKeys, packKeys } = require("./translations/variant-labels");

const GROUP_TYPES = ["hookah", "accessory", "coal"];
const PAGE = 25;
const validId = (id) => typeof id === "string" && /^[a-z0-9]{24}$/.test(id);
function requireId(id) {
  if (!validId(id)) throw new errors.ValidationError("Invalid document.");
  return id;
}

async function editorReader(strapi, state, model) {
  const cm = strapi.plugin("content-manager");
  const checker = cm.service("permission-checker").create({ userAbility: state.userAbility, model });
  const scope = await checker.sanitizedQuery.read({});
  const conditions = await cm.service("populate-builder")(model).populateFromQuery(scope).build();
  const product = model === PRODUCT;
  const fields = [
    "documentId",
    "name",
    "updatedAt",
    ...(product ? ["odId", "productOdId", "compatibilitySetRef", "details"] : []),
  ];
  async function rows(filters, { locale, status = "draft", limit, populate } = {}) {
    return strapi.documents(model).findMany({
      filters: { $and: [scope.filters ?? {}, filters] },
      ...(product && { locale }),
      status,
      limit,
      ...(!checker.requiresEntity("plugin::content-manager.explorer.read") && { fields }),
      sort: ["documentId:asc"],
      populate: { ...conditions, ...populate },
    });
  }
  const can = (row, field) => checker.can.read(row, field);
  const visible = (row) => row && can(row, "name") && (!product || eligibleProduct(row));
  const base = product ? {
    category: { fields: ["name"] },
    previewImage: { fields: ["url"] },
    additionalInfo: { on: { "additional.color": { populate: { colors: { fields: ["documentId"] } } } } },
  } : {};
  async function one(id, locale, extra) {
    const [row] = await rows(
      { documentId: requireId(id) },
      { locale, limit: 1, populate: { ...base, ...extra } }
    );
    return visible(row) ? row : null;
  }
  async function readableNames(ids) {
    const unique = [...new Set(ids.filter(Boolean))];
    const entries = unique.length ? await rows({ documentId: { $in: unique } }) : [];
    return new Map(entries.filter((row) => can(row, "name")).map((row) => [row.documentId, row.name]));
  }
  async function cards(entries, locale, sets) {
    if (!entries.length) return [];
    const live = await rows(
      { documentId: { $in: entries.map((x) => x.documentId) } },
      { locale, status: "published" }
    );
    const versions = new Map(live.filter((x) => can(x, "name")).map((x) => [x.documentId, x]));
    const safeRows = await Promise.all(entries.map((row) => checker.sanitizeOutput(row)));
    const colorIds = safeRows.map((row) => row.additionalInfo?.[0]?.colors?.[0]?.documentId);
    let colors = new Map();
    if (colorIds.some(Boolean)) {
      const reader = await editorReader(strapi, state, "api::color.color");
      colors = await reader.readableNames(colorIds);
    }
    const setNames = sets && await sets.readableNames(safeRows.map((row) => row.compatibilitySetRef));
    return entries.map((row, index) => {
      const published = versions.get(row.documentId);
      const safe = safeRows[index];
      const details = Array.isArray(safe.details) ? safe.details : [];
      const color = details.find((d) => colorKeys.has(d?.key))?.value || colors.get(colorIds[index]);
      const pack = details.find((d) => packKeys.has(d?.key))?.value;
      return {
        documentId: row.documentId,
        name: row.name,
        status: !published
          ? "draft"
          : new Date(row.updatedAt) > new Date(published.updatedAt)
            ? "modified"
            : "published",
        ...(product && {
          sku: safe.odId ?? null,
          image: safe.previewImage?.url ?? null,
          variant: [color, pack].filter(Boolean).join(" · ") || null,
        }),
        ...(sets && can(row, "compatibilitySetRef") && {
          assigned: Boolean(safe.compatibilitySetRef),
          current: setNames.get(safe.compatibilitySetRef) ?? null,
        }),
      };
    });
  }
  async function search({ q = "", locale, after, group, exclude, sets }) {
    if (typeof q !== "string" || q.length > 120) throw new errors.ValidationError("Invalid search.");
    const term = q.trim();
    const sku = product && /^\d+$/.test(term);
    if (sku && Number(term) > 2147483647) return { results: [], next: null };
    const filter = {
      ...(sku ? { odId: Number(term) } : { name: { $containsi: term } }),
      ...(product && { category: { name: { $in: GROUP_TYPES } } }),
      ...(group && { productOdId: group.productOdId }),
    };
    const found = [];
    let cursor = after && requireId(after);
    do {
      const batch = await rows(
        { ...filter, ...(cursor && { documentId: { $gt: cursor } }) },
        {
          locale,
          limit: PAGE + 1,
          populate: { ...base, ...(group && groupPopulate) },
        }
      );
      for (const row of batch) {
        if (row.documentId === exclude || !visible(row) || (sku && !can(row, "odId"))) continue;
        if (group && (!can(row, "productOdId") || groupIdentity(row) !== groupIdentity(group))) continue;
        found.push(row);
        if (found.length > PAGE) break;
      }
      cursor = batch.at(-1)?.documentId;
      if (batch.length <= PAGE || found.length > PAGE) break;
    } while (cursor);
    return {
      results: await cards(found.slice(0, PAGE), locale, sets),
      next: found.length > PAGE ? found[PAGE - 1].documentId : null,
    };
  }
  return { rows, can, one, cards, search, readableNames, checker };
}

const groupPopulate = {
  product: {
    on: Object.fromEntries(
      GROUP_TYPES.map((key) => ["products." + key, { populate: { [key]: { fields: ["documentId"] } } }])
    ),
  },
};
function groupIdentity(row) {
  const kind = row.category?.name;
  return row.product?.length === 1 && row.product[0][kind]?.documentId;
}

module.exports = { PAGE, editorReader, requireId, groupPopulate, groupIdentity };
