"use strict";

const { env } = require("@strapi/utils");
const knex = require("knex");
const databaseConfig = require("../../config/database");

const TABLES = {
  products: ["id", "document_id", "locale", "published_at", "name", "od_id", "product_od_id"],
  products_cmps: ["entity_id", "cmp_id", "component_type", "field"],
  products_brand_lnk: ["product_id", "brand_id"],
  brands: ["id", "document_id", "name"],
  components_products_tobaccos: ["id"],
  components_products_tobaccos_tobacco_lnk: ["id", "tobacco_id", "inv_tobacco_id"],
  components_products_tobaccos_weight_lnk: ["id", "tobacco_id", "weight_id"],
  components_products_hookahs_tobacco_lnk: ["hookah_id", "tobacco_id"],
  tobaccos: ["id", "document_id", "locale", "published_at", "name", "taste_chart", "strength"],
  tobaccos_weights_lnk: ["tobacco_id", "weight_id"],
  tobaccos_tastes_lnk: ["tobacco_id", "taste_id"],
  weights: ["id", "document_id", "published_at", "size"],
  tastes: ["id", "document_id"],
};

const TOBACCO_COMPONENT = "products.tobacco";
const PRODUCT_LOCK_KEY = 815_200_401;

const describeTarget = ({ connectionString, host, port, database, schema } = {}) => {
  if (connectionString) {
    const url = new URL(connectionString);
    host = url.hostname;
    port = url.port || port;
    database = decodeURIComponent(url.pathname.slice(1)) || database;
  }
  return `${host}:${port}/${database} (schema ${schema || "public"})`;
};

/** Opens the database from the same DATABASE_* variables Strapi uses; Postgres only. */
const connect = () => {
  const { connection } = databaseConfig({ env });
  if (connection.client !== "postgres") {
    throw new Error(`Only Postgres is supported, got ${connection.client}`);
  }
  const schema = connection.connection?.schema;
  console.log(`database: ${describeTarget(connection.connection)}`);
  return { db: knex(connection), schema };
};

const tablesOf = (schema) =>
  Object.fromEntries(Object.keys(TABLES).map((name) => [name, schema ? `${schema}.${name}` : name]));

const assertTables = async (db, schema) => {
  const missing = [];
  for (const [table, columns] of Object.entries(TABLES)) {
    for (const column of columns) {
      const builder = schema ? db.schema.withSchema(schema) : db.schema;
      if (!(await builder.hasColumn(table, column))) {
        missing.push(`${table}.${column}`);
      }
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `The database does not have the expected Strapi 5 tables (missing ${missing.join(", ")}); deploy the schema first`
    );
  }
};

module.exports = { TABLES, TOBACCO_COMPONENT, PRODUCT_LOCK_KEY, connect, tablesOf, assertTables, describeTarget };
