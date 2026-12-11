"use strict";

const DELIVERY_FIELDS = ["deliveryType", "street", "house", "apartment"];

module.exports = {
  async up(knex) {
    if (!(await knex.schema.hasTable("admin_permissions"))) return;
    const permissions = await knex("admin_permissions")
      .where("subject", "api::order.order")
      .select("id", "properties");
    for (const { id, properties } of permissions) {
      const parsed = typeof properties === "string" ? JSON.parse(properties) : properties;
      const fields = parsed?.fields;
      if (!Array.isArray(fields) || !fields.includes("department")) continue;
      const missing = DELIVERY_FIELDS.filter((field) => !fields.includes(field));
      if (missing.length === 0) continue;
      await knex("admin_permissions")
        .where("id", id)
        .update({ properties: JSON.stringify({ ...parsed, fields: [...fields, ...missing] }) });
    }
  },
  async down() {},
};
