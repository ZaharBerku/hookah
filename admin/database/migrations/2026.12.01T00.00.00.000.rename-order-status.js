"use strict";

// The column stays orders.status (columnName in the order schema); this carries
// the rename into the saved Content Manager layouts and admin field permissions.
module.exports = {
  async up(knex, db) {
    await db.schema.applyAttributeRenames(knex, {
      renames: { "api::order.order": { status: "orderStatus" } },
    });
  },
  async down() {},
};
