"use strict";

// User migrations run before the internal Strapi 5 ones, whose draft cloning copies
// every column of the new product schema and fails while stock_base is missing.
module.exports = {
  async up(knex) {
    if (!(await knex.schema.hasTable("products"))) return;
    if (!(await knex.schema.hasColumn("products", "stock_base"))) {
      await knex.schema.alterTable("products", (table) => {
        table.integer("stock_base");
      });
    }
    await knex("products").whereNull("stock_base").update({ stock_base: knex.ref("number_of") });

    if (!(await knex.schema.hasTable("admin_permissions"))) return;
    const permissions = await knex("admin_permissions")
      .where("subject", "api::product.product")
      .select("id", "properties");
    for (const { id, properties } of permissions) {
      const parsed = typeof properties === "string" ? JSON.parse(properties) : properties;
      const fields = parsed?.fields;
      if (Array.isArray(fields) && fields.includes("numberOf") && !fields.includes("stockBase")) {
        await knex("admin_permissions")
          .where("id", id)
          .update({ properties: JSON.stringify({ ...parsed, fields: [...fields, "stockBase"] }) });
      }
    }
  },
  async down() {},
};
