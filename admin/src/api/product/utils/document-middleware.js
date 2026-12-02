"use strict";

const {
  asInteger,
  assertStockAllowed,
  lockDocumentRows,
  currentStock,
  decideStock,
  setStockData,
  applyStock,
  patchStock,
  busyError,
  isBusyError,
} = require("./stock");
const { fillSlugFromName } = require("./slug");
const { assertPublishedPreview } = require("./preview-image");
const { groupFieldsOf, pickGroupField, mostCommonKey } = require("./group-key");

const PRODUCT_UID = "api::product.product";
const DYNAMIC_ZONE = "product";
const LOCK_KEY = 815_200_401;
const COUNTERS = { type: "api", name: "product" };

const isEmpty = (value) => value === undefined || value === null || value === "";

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

const groupFields = (strapi, componentUid) => groupFieldsOf(strapi.components[componentUid]);

const dynamicZonePopulate = (strapi) => {
  const { components } = strapi.contentType(PRODUCT_UID).attributes[DYNAMIC_ZONE];
  return {
    on: Object.fromEntries(
      components.map((uid) => [
        uid,
        {
          populate: Object.fromEntries(
            groupFields(strapi, uid).map(({ name }) => [name, { select: ["documentId"] }])
          ),
        },
      ])
    ),
  };
};

const targetOf = (strapi, row) => {
  const component = row?.[DYNAMIC_ZONE]?.[0];
  if (!component) {
    return null;
  }
  const field = pickGroupField(groupFields(strapi, component.__component), component, row.category?.name);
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

const rowTargets = async (strapi, documentId, locale) => {
  const rows = await strapi.db.query(PRODUCT_UID).findMany({
    where: { documentId, locale },
    orderBy: { id: "asc" },
    populate: { category: { select: ["name"] }, [DYNAMIC_ZONE]: dynamicZonePopulate(strapi) },
  });
  return rows.map((row) => ({
    id: row.id,
    published: row.publishedAt !== null,
    productOdId: row.productOdId,
    target: targetOf(strapi, row),
  }));
};

const draftOf = (rows) => rows.find((row) => !row.published) ?? rows[0];

const sameTarget = (a, b) =>
  (a === null && b === null) ||
  (a !== null && b !== null && a.component === b.component && a.field === b.field && a.documentId === b.documentId);

// Rows of the same status are preferred because a pending draft may point elsewhere than its published row.
const findSiblingKey = async (strapi, trx, { documentId, locale, target, published }) => {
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
    .distinct({
      key: column("productOdId"),
      doc: column("documentId"),
      published: strapi.db.connection.raw(`${column("publishedAt")} is not null`),
    });

  const keyOf = (status) => mostCommonKey(rows.filter((row) => Boolean(row.published) === status).map(({ key }) => key));
  return keyOf(published) ?? keyOf(!published);
};

// Each row's key belongs to that row's own target: rows sharing the draft's target get its key.
// `before` is the draft before an update; an unchanged target keeps the key it had.
const assignGroupKey = async (strapi, trx, { documentId, locale, before }) => {
  const rows = await rowTargets(strapi, documentId, locale);
  if (rows.length === 0) {
    return undefined;
  }
  const draft = draftOf(rows);
  const kept = before?.target && sameTarget(before.target, draft.target) && !isEmpty(before.productOdId);
  let key = kept ? Number(before.productOdId) : null;
  if (!kept && draft.target) {
    await takeLock(strapi, trx);
    key =
      (await findSiblingKey(strapi, trx, { documentId, locale, target: draft.target, published: draft.published })) ??
      (await nextNumber(strapi, "productOdId"));
  }
  const ids = rows
    .filter((row) => sameTarget(row.target, draft.target) && (isEmpty(row.productOdId) ? key !== null : Number(row.productOdId) !== key))
    .map((row) => row.id);
  if (ids.length > 0) {
    await strapi.db.query(PRODUCT_UID).updateMany({ where: { id: { $in: ids } }, data: { productOdId: key } });
  }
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
      }
      const productOdId = await assignGroupKey(strapi, trx, {
        documentId: result.documentId,
        locale: result.locale ?? locale,
      });
      patch(result, { productOdId });
      await keepStockEqual(strapi, trx, result.documentId, stock, [result]);
    }
    return result;
  });

const sourceStock = async (strapi, documentId) => {
  const rows = await strapi.db.query(PRODUCT_UID).findMany({ select: ["numberOf"], where: { documentId } });
  return rows.length > 0 ? Math.min(...rows.map((row) => Number(row.numberOf) || 0)) : undefined;
};

const onClone = (strapi) => async (context, next) =>
  strapi.db.transaction(async ({ trx }) => {
    const requested = asInteger(context.params.data?.numberOf);
    if (requested !== undefined && requested < 0) {
      assertStockAllowed(requested, await sourceStock(strapi, context.params.documentId));
    }
    const result = await next();
    if (!result?.documentId) {
      return result;
    }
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
      });
      for (const entry of result.entries ?? []) {
        patch(entry, { odId, compositeId });
        if (entry.locale === locale) {
          patch(entry, { productOdId });
        }
      }
    }
    await keepStockEqual(strapi, trx, result.documentId, requested, result.entries ?? []);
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
    const hadLocale = rows.some((row) => row.locale === locale);
    const before = hadLocale ? draftOf(await rowTargets(strapi, documentId, locale)) : undefined;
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
    }
    if (ids && compositeId !== ids.compositeId) {
      await strapi.db.query(PRODUCT_UID).updateMany({ where: { documentId }, data: { compositeId } });
      patch(result, { compositeId });
    }
    if (result && rows.length > 0) {
      const productOdId = await assignGroupKey(strapi, trx, { documentId, locale, before });
      patch(result, { productOdId });
    }
    if (stock !== undefined) {
      await applyStock(strapi, trx, documentId, stock);
      patchStock(result, stock);
    }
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
      await assertPublishedPreview(strapi, documentId, context.params.locale ?? (await defaultLocale(strapi)));
    }
    if (locked.length > 0 && context.action !== "delete") {
      const stock = currentStock(locked);
      await applyStock(strapi, trx, documentId, stock);
      for (const entry of result?.entries ?? []) {
        patchStock(entry, stock);
      }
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
      return await handler(context, next);
    } catch (error) {
      throw isBusyError(error) ? busyError() : error;
    }
  };
};

module.exports = { productDocumentMiddleware };
