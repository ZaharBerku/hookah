"use strict";

// Run once on the Strapi 4 database before the first Strapi 5 start: Strapi 5
// deletes orders without published_at when draft and publish is turned off.

const { env } = require("@strapi/utils");
const knex = require("knex");
const databaseConfig = require("../config/database");

const dryRun = process.argv.includes("--dry-run");

const describeTarget = ({ connectionString, host, port, database, schema } = {}) => {
  if (connectionString) {
    const url = new URL(connectionString);
    host = url.hostname;
    port = url.port || port;
    database = decodeURIComponent(url.pathname.slice(1)) || database;
  }
  return `${host}:${port}/${database} (schema ${schema || "public"})`;
};

const main = async () => {
  const { connection } = databaseConfig({ env });
  const schema = connection.connection?.schema;
  const db = knex(connection);
  console.log(`database: ${describeTarget(connection.connection)}`);
  const orders = (query) => (schema ? query.withSchema(schema) : query).table("orders");
  const countUnpublished = async (query) => {
    const [{ count }] = await orders(query)
      .whereNull("published_at")
      .count({ count: "*" });
    return Number(count);
  };

  try {
    const schemaBuilder = schema ? db.schema.withSchema(schema) : db.schema;
    if (await schemaBuilder.hasColumn("orders", "document_id")) {
      console.error(
        "This database is already on Strapi 5 (orders.document_id exists); this step must run before the first Strapi 5 start."
      );
      process.exitCode = 1;
      return;
    }
    await db.transaction(async (trx) => {
      const before = await countUnpublished(trx);
      console.log(`orders without published_at before: ${before}`);
      if (dryRun) return;
      const updated = await orders(trx)
        .whereNull("published_at")
        .update({
          published_at: trx.raw("coalesce(created_at, updated_at, now())"),
        });
      const after = await countUnpublished(trx);
      console.log(`orders updated: ${updated}`);
      console.log(`orders without published_at after: ${after}`);
      if (after !== 0) {
        throw new Error("Some orders still have no published_at");
      }
    });
  } finally {
    await db.destroy();
  }
};

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
