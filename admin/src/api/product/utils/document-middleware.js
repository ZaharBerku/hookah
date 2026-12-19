"use strict";

const { mirrorLegacyLink } = require("../../../supplier-watch/legacy-links");

const {
  asInteger,
  assertStockAllowed,
  lockDocumentRows,
  currentStock,
  decideStock,
  setStockData,
  applyStock,
  clearRestockHold,
  patchStock,
  busyError,
  isBusyError,
} = require("./stock");
const { fillSlugFromName } = require("./slug");
const { assertPublishedPreview } = require("./preview-image");
const { assertBongFields } = require("./bong-fields");
const { assertPodFields } = require("./pod-fields");
const { NON_GROUP_TARGETS } = require("./group-key");
const { sharePackLock, syncPackWeights, patchPackWeights } = require("./pack-weight");

const PRODUCT_UID = "api::product.product";
const DYNAMIC_ZONE = "product";
const LOCK_KEY = 815_200_401;
const COUNTERS = { type: "api", name: "product" };

const isEmpty = (value) => value === undefined || value === null || value === "";

const dropDerivedFields = (data) => {
  delete data.restockHeldUntil;
  delete data.packWeight;
};

const refreshPackWeights = async (strapi, trx, documentId, entries) => {
  await syncPackWeights(strapi, { trx, documentId });
  await patchPackWeights(strapi, { trx, documentId }, entries);
};

const dropReviewFields = (data) => {
  delete data.ratingAverage;
  delete data.ratingCount;
};

const takeLock = async (strapi, trx) => {
  if (strapi.db.dialect.client === "postgres") {
    await strapi.db.connection.raw("select pg_advisory_xact_lock(?)", [LOCK_KEY]).transacting(trx);
  }
};

const nextNumber = async (strapi, attribute) => {
  const [latest] = await strapi.db.query(PRODUCT_UID).findMany({
    select: [attribute],
    where: { [attribute]: { $notNull: true } },
    orderBy: { [attribute]: "desc" },
    limit: 1,
  });
  const key = `last-${attribute}`;
  const issued = Number(await strapi.store.get({ ...COUNTERS, key })) || 0;
  const next = Math.max(issued, Number(latest?.[attribute]) || 0) + 1;
  await strapi.store.set({ ...COUNTERS, key, value: next });
  return next;
};

const compositeIdOf = (odId, slug) => (isEmpty(slug) ? String(odId) : `${odId}-${slug}`);

const relationFields = (strapi, componentUid) =>
  Object.entries(strapi.components[componentUid].attributes)
    .filter(([, attribute]) => attribute.type === "relation" && !NON_GROUP_TARGETS.has(attribute.target))
    .map(([name, attribute]) => ({ name, target: attribute.target }));

const dynamicZonePopulate = (strapi) => {
  const { components } = strapi.contentType(PRODUCT_UID).attributes[DYNAMIC_ZONE];
  return {
    on: Object.fromEntries(
      components.map((uid) => [
        uid,
        {
          populate: Object.fromEntries(
            relationFields(strapi, uid).map(({ name }) => [name, { select: ["documentId"] }])
          ),
        },
      ])
    ),
  };
};

const findGroupTarget = async (strapi, documentId, locale) => {
  const rows = await strapi.db.query(PRODUCT_UID).findMany({
    where: { documentId, locale },
    orderBy: { publishedAt: "desc" },
    populate: { category: { select: ["name"] }, [DYNAMIC_ZONE]: dynamicZonePopulate(strapi) },
  });
  const row = rows.find((entry) => entry.publishedAt === null) ?? rows[0];
  const component = row?.[DYNAMIC_ZONE]?.[0];
  if (!component) {
    return null;
  }
  const fields = relationFields(strapi, component.__component);
  const byCategory = fields.find(({ name }) => name === row.category?.name && component[name]);
  const field = byCategory ?? fields.find(({ name }) => component[name]);
  if (!field) {
    return null;
  }
  return {
    component: component.__component,
    field: field.name,
    uid: field.target,
    documentId: component[field.name].documentId,
  };
};

const findSiblingKey = async (strapi, trx, { documentId, locale, target }) => {
  const product = strapi.db.metadata.get(PRODUCT_UID);
  const column = (name) => `p.${product.attributes[name].columnName}`;
  const zone = product.attributes[DYNAMIC_ZONE].joinTable;
  const link = strapi.db.metadata.get(target.component).attributes[target.field].joinTable;
  const targetModel = strapi.db.metadata.get(target.uid);

  const rows = await strapi.db
    .connection(`${product.tableName} as p`)
    .transacting(trx)
    .join(`${zone.name} as z`, `z.${zone.joinColumn.name}`, "p.id")
    .join(`${link.name} as l`, `l.${link.joinColumn.name}`, `z.${zone.morphColumn.idColumn.name}`)
    .join(`${targetModel.tableName} as t`, "t.id", `l.${link.inverseJoinColumn.name}`)
    .where("z.field", DYNAMIC_ZONE)
    .where(`z.${zone.morphColumn.typeColumn.name}`, target.component)
    .where(column("locale"), locale)
    .whereNot(column("documentId"), documentId)
    .whereNotNull(column("productOdId"))
    .where(`t.${targetModel.attributes.documentId.columnName}`, target.documentId)
    .distinct({ key: column("productOdId"), doc: column("documentId") });

  const counts = new Map();
  for (const { key } of rows) {
    counts.set(Number(key), (counts.get(Number(key)) ?? 0) + 1);
  }
  const [best] = [...counts.entries()].sort(([a, x], [b, y]) => y - x || a - b);
  return best?.[0] ?? null;
};

/**
 * Colour variants of one hookah (or accessory, ...) share `productOdId` per locale.
 * With `force` the key is derived from the products pointing at the same entry (a new key
 * when there are none, no key while the entry is not chosen); otherwise only an empty key is filled.
 */
const assignGroupKey = async (strapi, trx, { documentId, locale, force }) => {
  const rows = await strapi.db.query(PRODUCT_UID).findMany({
    select: ["id", "productOdId"],
    where: { documentId, locale },
  });
  if (rows.length === 0 || (!force && rows.every((row) => !isEmpty(row.productOdId)))) {
    return undefined;
  }
  const target = await findGroupTarget(strapi, documentId, locale);
  if (!target) {
    if (!force) {
      return undefined;
    }
    if (rows.some((row) => !isEmpty(row.productOdId))) {
      await strapi.db.query(PRODUCT_UID).updateMany({
        where: { documentId, locale },
        data: { productOdId: null },
      });
    }
    return null;
  }
  await takeLock(strapi, trx);
  const key =
    (await findSiblingKey(strapi, trx, { documentId, locale, target })) ??
    (await nextNumber(strapi, "productOdId"));
  await strapi.db.query(PRODUCT_UID).updateMany({
    where: { documentId, locale },
    data: { productOdId: key },
  });
  return key;
};

const patch = (entry, values) => {
  for (const [name, value] of Object.entries(values)) {
    if (entry && value !== undefined) {
      entry[name] = value;
    }
  }
};

const defaultLocale = (strapi) => strapi.plugin("i18n").service("locales").getDefaultLocale();

const keepStockEqual = async (strapi, trx, documentId, requested, entries) => {
  const rows = await lockDocumentRows(strapi, trx, documentId);
  if (rows.length === 0) {
    return;
  }
  const stock = requested ?? currentStock(rows);
  await applyStock(strapi, trx, documentId, stock);
  for (const entry of entries) {
    patchStock(entry, stock);
  }
};

const onCreate = (strapi) => async (context, next) =>
  strapi.db.transaction(async ({ trx }) => {
    const data = context.params.data ?? (context.params.data = {});
    dropDerivedFields(data);
    dropReviewFields(data);
    const locale = context.params.locale ?? (await defaultLocale(strapi));
    await takeLock(strapi, trx);
    await fillSlugFromName(strapi, data, locale);
    const odId = await nextNumber(strapi, "odId");
    data.odId = odId;
    data.compositeId = compositeIdOf(odId, data.slug);
    const stock = asInteger(data.numberOf);
    assertStockAllowed(stock);
    if (stock !== undefined) {
      setStockData(data, stock);
    }
    const result = await next();
    if (result?.documentId) {
      if (context.params.status === "published") {
        await assertPublishedPreview(strapi, result.documentId, locale);
        await assertBongFields(strapi, result.documentId, locale);
        await assertPodFields(strapi, result.documentId, locale);
      }
      const productOdId = await assignGroupKey(strapi, trx, {
        documentId: result.documentId,
        locale: result.locale ?? locale,
        force: true,
      });
      patch(result, { productOdId });
      await keepStockEqual(strapi, trx, result.documentId, stock, [result]);
      await refreshPackWeights(strapi, trx, result.documentId, [result]);
    }
    return result;
  });

const sourceStock = async (strapi, documentId) => {
  const rows = await strapi.db.query(PRODUCT_UID).findMany({ select: ["numberOf"], where: { documentId } });
  return rows.length > 0 ? Math.min(...rows.map((row) => Number(row.numberOf) || 0)) : undefined;
};

const onClone = (strapi) => async (context, next) =>
  strapi.db.transaction(async ({ trx }) => {
    if (context.params.data) dropDerivedFields(context.params.data);
    const requested = asInteger(context.params.data?.numberOf);
    if (requested !== undefined && requested < 0) {
      assertStockAllowed(requested, await sourceStock(strapi, context.params.documentId));
    }
    const result = await next();
    if (!result?.documentId) {
      return result;
    }
    await mirrorLegacyLink(strapi, result.documentId);
    await takeLock(strapi, trx);
    const odId = await nextNumber(strapi, "odId");
    const rows = await strapi.db.query(PRODUCT_UID).findMany({
      select: ["locale", "slug"],
      where: { documentId: result.documentId },
    });
    const mainLocale = await defaultLocale(strapi);
    const base = rows.find((row) => row.locale === mainLocale) ?? rows[0];
    const compositeId = compositeIdOf(odId, base?.slug);
    await strapi.db.query(PRODUCT_UID).updateMany({
      where: { documentId: result.documentId },
      data: { odId, compositeId },
    });
    for (const locale of new Set(rows.map((row) => row.locale))) {
      const productOdId = await assignGroupKey(strapi, trx, {
        documentId: result.documentId,
        locale,
        force: true,
      });
      for (const entry of result.entries ?? []) {
        patch(entry, { odId, compositeId });
        if (entry.locale === locale) {
          patch(entry, { productOdId });
        }
      }
    }
    await keepStockEqual(strapi, trx, result.documentId, requested, result.entries ?? []);
    await clearRestockHold(strapi, trx, result.documentId);
    await strapi.db.query(PRODUCT_UID).updateMany({
      where: { documentId: result.documentId },
      data: { ratingAverage: null, ratingCount: 0 },
    });
    for (const entry of result.entries ?? []) {
      patch(entry, { restockHeldUntil: null, ratingAverage: null, ratingCount: 0 });
    }
    await refreshPackWeights(strapi, trx, result.documentId, result.entries ?? []);
    return result;
  });

const onUpdate = (strapi) => async (context, next) =>
  strapi.db.transaction(async ({ trx }) => {
    const { documentId } = context.params;
    const locale = context.params.locale ?? (await defaultLocale(strapi));
    const data = context.params.data;
    if (isEmpty(documentId)) {
      return next();
    }
    if (data) {
      dropDerivedFields(data);
      dropReviewFields(data);
    }
    const locked = await lockDocumentRows(strapi, trx, documentId);
    const stock = locked.length > 0 ? decideStock(locked, data) : undefined;
    if (data && stock !== undefined) {
      setStockData(data, stock);
    }
    const rows = await strapi.db.query(PRODUCT_UID).findMany({
      select: ["locale", "odId", "compositeId", "productOdId", "publishedAt"],
      where: { documentId },
      orderBy: { id: "asc" },
    });
    if (rows.length > 0 && !rows.some((row) => row.locale === locale)) {
      await takeLock(strapi, trx);
      await fillSlugFromName(strapi, data, locale);
    }
    const ids = rows.find((row) => !isEmpty(row.odId));
    let compositeId = ids?.compositeId;
    if (
      ids &&
      compositeId === String(ids.odId) &&
      !isEmpty(data?.slug) &&
      rows.every((row) => row.publishedAt === null)
    ) {
      compositeId = compositeIdOf(ids.odId, data.slug);
    }
    if (data && ids) {
      data.odId = ids.odId;
      data.compositeId = compositeId;
    } else if (data) {
      delete data.odId;
      delete data.compositeId;
    }
    const result = await next();
    if (result && context.params.status === "published") {
      await assertPublishedPreview(strapi, documentId, locale);
      await assertBongFields(strapi, documentId, locale);
      await assertPodFields(strapi, documentId, locale);
    }
    if (ids && compositeId !== ids.compositeId) {
      await strapi.db.query(PRODUCT_UID).updateMany({ where: { documentId }, data: { compositeId } });
      patch(result, { compositeId });
    }
    if (result && rows.length > 0) {
      const hadKey = rows.some((row) => row.locale === locale && !isEmpty(row.productOdId));
      const productOdId = await assignGroupKey(strapi, trx, { documentId, locale, force: !hadKey });
      patch(result, { productOdId });
    }
    if (stock !== undefined) {
      await applyStock(strapi, trx, documentId, stock);
      patchStock(result, stock);
      if (stock !== currentStock(locked)) await clearRestockHold(strapi, trx, documentId);
    }
    if (result) await refreshPackWeights(strapi, trx, documentId, [result]);
    return result;
  });

const onRowsChange = (strapi) => async (context, next) =>
  strapi.db.transaction(async ({ trx }) => {
    const { documentId } = context.params;
    if (isEmpty(documentId)) {
      return next();
    }
    const locked = await lockDocumentRows(strapi, trx, documentId);
    const result = await next();
    if (context.action === "publish") {
      const locale = context.params.locale ?? (await defaultLocale(strapi));
      await assertPublishedPreview(strapi, documentId, locale);
      await assertBongFields(strapi, documentId, locale);
      await assertPodFields(strapi, documentId, locale);
    }
    if (locked.length > 0 && context.action !== "delete") {
      const stock = currentStock(locked);
      await applyStock(strapi, trx, documentId, stock);
      for (const entry of result?.entries ?? []) {
        patchStock(entry, stock);
      }
      await refreshPackWeights(strapi, trx, documentId, result?.entries ?? []);
    }
    return result;
  });

const productDocumentMiddleware = (strapi) => {
  const handlers = {
    create: onCreate(strapi),
    clone: onClone(strapi),
    update: onUpdate(strapi),
    publish: onRowsChange(strapi),
    unpublish: onRowsChange(strapi),
    discardDraft: onRowsChange(strapi),
    delete: onRowsChange(strapi),
  };
  return async (context, next) => {
    const handler = context.uid === PRODUCT_UID ? handlers[context.action] : undefined;
    if (!handler) {
      return next();
    }
    try {
      return await strapi.db.transaction(async ({ trx }) => {
        await sharePackLock(strapi, trx);
        return handler(context, next);
      });
    } catch (error) {
      throw isBusyError(error) ? busyError() : error;
    }
  };
};

module.exports = { productDocumentMiddleware };
