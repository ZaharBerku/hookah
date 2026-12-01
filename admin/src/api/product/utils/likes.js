"use strict";

const { errors } = require("@strapi/utils");

const PRODUCT_UID = "api::product.product";
const MAX_LIKES = 1000000;

const isObject = (value) =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const parseOdId = (value) => {
  const odId = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return Number.isSafeInteger(odId) ? odId : null;
};

const parseLikesData = (data) => {
  if (!isObject(data)) return null;
  const keys = Object.keys(data);
  if (keys.length !== 1 || keys[0] !== "likes") return null;
  const { likes } = data;
  return Number.isInteger(likes) && likes >= 0 && likes <= MAX_LIKES
    ? { likes }
    : null;
};

const parseLikesDelta = (value) => (value === 1 || value === -1 ? value : null);

/**
 * Locks the rows of the product in id order, the order orders and product writes use. The
 * update after it is a new statement, so it also reaches rows a publish created meanwhile.
 */
const withLockedProductRows = (strapi, odId, work) =>
  strapi.db.transaction(async ({ trx }) => {
    const meta = strapi.db.metadata.get(PRODUCT_UID);
    const columns = {
      odId: meta.attributes.odId.columnName,
      likes: meta.attributes.likes.columnName,
    };
    const schema = strapi.db.getSchemaName?.();
    const table = () => {
      const query = strapi.db.connection(meta.tableName).transacting(trx);
      return schema ? query.withSchema(schema) : query;
    };
    const rowsOfProduct = () => table().where(columns.odId, odId);
    const rows = await rowsOfProduct().orderBy("id").forNoKeyUpdate().select("id");
    return rows.length === 0 ? null : work({ rowsOfProduct, columns, trx });
  });

const updateLikesByOdId = async (strapi, odId, { likes }) => {
  const count = await withLockedProductRows(strapi, odId, ({ rowsOfProduct, columns }) =>
    rowsOfProduct().update({ [columns.likes]: likes })
  );
  return { count: count ?? 0 };
};

const changeLikesByOdId = (strapi, odId, delta) =>
  withLockedProductRows(strapi, odId, async ({ rowsOfProduct, columns, trx }) => {
    const { likes } = columns;
    const next = trx.raw(
      "CASE WHEN COALESCE(??, 0) + ? < 0 THEN 0 WHEN COALESCE(??, 0) + ? > ? THEN ? ELSE COALESCE(??, 0) + ? END",
      [likes, delta, likes, delta, MAX_LIKES, MAX_LIKES, likes, delta]
    );
    const rows = await rowsOfProduct().update({ [likes]: next }, [likes]);
    return Math.max(...rows.map((row) => Math.round(Number(row[likes]))));
  });

const resolveUpdateLikes = async (strapi, { odId, data: input, locale }) => {
  const id = parseOdId(odId);
  const data = parseLikesData(input);
  if (id === null || data === null) {
    throw new errors.ValidationError(
      `Only a likes integer between 0 and ${MAX_LIKES} can be updated`
    );
  }
  const { count } = await updateLikesByOdId(strapi, id, data);
  if (count === 0) {
    return { data: null };
  }
  const [row] = await strapi.db.query(PRODUCT_UID).findMany({
    where: {
      odId: id,
      locale: locale ?? (await strapi.plugin("i18n").service("locales").getDefaultLocale()),
    },
    orderBy: { publishedAt: "asc" },
    limit: 1,
  });
  return { data: row ?? null };
};

const resolveChangeLikes = async (strapi, { odId, delta }) => {
  const id = parseOdId(odId);
  const change = parseLikesDelta(delta);
  if (id === null || change === null) {
    throw new errors.ValidationError("Likes can only change by 1 or -1");
  }
  const likes = await changeLikesByOdId(strapi, id, change);
  if (likes === null) throw new errors.NotFoundError("Product not found");
  return { likes };
};

module.exports = {
  MAX_LIKES,
  changeLikesByOdId,
  parseLikesData,
  parseLikesDelta,
  parseOdId,
  resolveChangeLikes,
  resolveUpdateLikes,
  updateLikesByOdId,
};
