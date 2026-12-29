"use strict";

const { ORDER_UID } = require("./order-stock");

const CHECK_TIMEOUT_MS = 5000;

const FIND_UNIQUE_INDEX = `
  select 1
  from pg_index i
  join pg_class t on t.oid = i.indrelid
  join pg_namespace n on n.oid = t.relnamespace
  join pg_attribute a on a.attrelid = t.oid and a.attnum = i.indkey[0]
  where n.nspname = coalesce(?, current_schema()) and t.relname = ? and a.attname = ?
    and i.indisunique and i.indisvalid and i.indnkeyatts = 1 and i.indpred is null
  limit 1`;

/** Logs an error when the database itself does not keep order keys unique. Never throws. */
const reportMissingOrderKeyIndex = async (strapi) => {
  try {
    const { db } = strapi;
    if (db.dialect.client !== "postgres") return;
    const { tableName, attributes } = db.metadata.get(ORDER_UID);
    const { columnName } = attributes.idempotencyKey;
    const { rows } = await db.connection
      .raw(FIND_UNIQUE_INDEX, [db.getSchemaName() ?? null, tableName, columnName])
      .timeout(CHECK_TIMEOUT_MS);
    if (rows.length > 0) return;
    strapi.log.error(
      `Order key index missing: ${tableName}.${columnName} has no full unique index in the database, so repeated order submissions can create duplicate orders`
    );
  } catch (error) {
    strapi.log.warn(`Order key index not checked: ${error?.code ?? error?.name}`);
  }
};

module.exports = { reportMissingOrderKeyIndex };
