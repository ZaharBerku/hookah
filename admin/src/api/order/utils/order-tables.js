"use strict";

const getTable = (strapi, uid, attributes) => {
  const meta = strapi.db.metadata.get(uid);
  return {
    name: meta.tableName,
    schema: strapi.db.getSchemaName?.(),
    columns: Object.fromEntries(
      attributes.map((attribute) => [
        attribute,
        meta.attributes[attribute].columnName,
      ])
    ),
  };
};

const tableOf = (db, table) =>
  table.schema ? db(table.name).withSchema(table.schema) : db(table.name);

module.exports = { getTable, tableOf };
