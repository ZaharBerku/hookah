"use strict";

const BEFORE_SYNC = "strapi::content-types.beforeSync";

const publishOrdersWithoutPublishedAt = async (knex, schema) => {
  const builder = () => (schema ? knex.schema.withSchema(schema) : knex.schema);
  if (!(await builder().hasTable("orders"))) return 0;
  if (await builder().hasColumn("orders", "document_id")) return 0;
  if (!(await builder().hasColumn("orders", "published_at"))) return 0;
  const orders = schema ? knex("orders").withSchema(schema) : knex("orders");
  return orders
    .whereNull("published_at")
    .update({ published_at: knex.raw("coalesce(created_at, updated_at, now())") });
};

/**
 * On its first start on a Strapi 4 database, Strapi 5 deletes the rows of a type without draft
 * and publish whose published_at is empty, in this hook and before any migration. The handlers
 * already on the hook now wait until the orders are filled.
 */
const keepUnpublishedOrders = (strapi) => {
  const hook = strapi.hook(BEFORE_SYNC);
  const handlers = [...hook.getHandlers()];
  for (const handler of handlers) hook.delete(handler);
  hook.register(async (context) => {
    const published = await publishOrdersWithoutPublishedAt(strapi.db.connection, strapi.db.getSchemaName?.());
    if (published > 0) {
      strapi.log.info(`Filled published_at of ${published} order(s) before the Strapi 5 migration`);
    }
    await Promise.all(handlers.map((handler) => handler(context)));
  });
};

module.exports = { keepUnpublishedOrders, publishOrdersWithoutPublishedAt };
