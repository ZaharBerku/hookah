"use strict";

const { errors } = require("@strapi/utils");

const PRODUCT_UID = "api::product.product";
const MAX_LIKES = 1000000;

const parseOdId = (value) => {
  const odId = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
  return Number.isSafeInteger(odId) ? odId : null;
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
    return rows.length === 0 ? null : work({ rowsOfProduct, columns, meta, trx });
  });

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
  parseLikesDelta,
  parseOdId,
  resolveChangeLikes,
  withLockedProductRows,
};
