"use strict";

const { SHIPMENTS, recipientKey, trackingConfig } = require("./store");

const collectedPositions = async (strapi, db, order) => {
  const live = trackingConfig(strapi).mode === "live";
  if (!(await db.schema.hasTable(SHIPMENTS))) return { live, positions: [] };
  const lists = await db(SHIPMENTS).where({ order_id: order.id, collected_for: recipientKey(order) })
    .whereNotNull("positions").pluck("positions");
  const positions = new Set(lists.flatMap((list) => JSON.parse(list)));
  return { live, positions: [...positions].sort((a, b) => a - b) };
};

module.exports = { collectedPositions };
