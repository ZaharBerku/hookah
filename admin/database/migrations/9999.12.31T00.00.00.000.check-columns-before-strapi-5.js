"use strict";

const { contentTypes } = require("@strapi/utils");

// Named to run after every other user migration and before the internal Strapi 5 ones,
// whose draft cloning copies each of these columns and fails halfway when one is missing.
const ADDED_BY_STRAPI_5 = new Set(["document_id", "locale", "published_at"]);

const copiedColumns = (meta) =>
  Object.values(meta.attributes).flatMap((attribute) => {
    if (contentTypes.isScalarAttribute(attribute)) return [attribute.columnName];
    if (attribute.type === "relation" && !attribute.unstable_virtual && attribute.joinColumn && !attribute.joinTable) {
      return [attribute.joinColumn.name];
    }
    return [];
  });

module.exports = {
  async up(knex, db) {
    const missing = [];
    for (const [uid, model] of Object.entries(strapi.contentTypes)) {
      if (!contentTypes.hasDraftAndPublish(model)) continue;
      const meta = db.metadata.get(uid);
      if (!(await knex.schema.hasTable(meta.tableName))) continue;
      if (await knex.schema.hasColumn(meta.tableName, "document_id")) continue;
      for (const column of new Set(copiedColumns(meta))) {
        if (!column || column === "id" || ADDED_BY_STRAPI_5.has(column)) continue;
        if (!(await knex.schema.hasColumn(meta.tableName, column))) {
          missing.push(`${meta.tableName}.${column}`);
        }
      }
    }
    if (missing.length > 0) {
      throw new Error(
        `The Strapi 4 database lacks columns the Strapi 5 data migration copies: ${missing.join(", ")}. ` +
          "The Strapi 5 data migrations have not started. Add a migration that creates these columns, then start again."
      );
    }
  },
  async down() {},
};
