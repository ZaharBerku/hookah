"use strict";

const { ORDER_UID } = require("../api/order/utils/order-stock");
const { ORDER_POST_UID } = require("./content-types");

// Strapi turns off the JSON parser of the driver, so raw queries return text.
const parseJson = (value) => (typeof value === "string" ? JSON.parse(value) : value);

const getPostTables = (strapi) => {
  const meta = strapi.db.metadata.get(ORDER_POST_UID);
  const orderMeta = strapi.db.metadata.get(ORDER_UID);
  const link = meta.attributes.order.joinTable;
  const schema = strapi.db.getSchemaName?.();
  const open = (db, name) => (schema ? db(name).withSchema(schema) : db(name));
  return {
    columns: Object.fromEntries(
      [
        "channelMessageId",
        "threadMessageId",
        "part",
        "text",
        "baseText",
        "snapshotVersion",
        "snapshot",
        "deliveryId",
        "header",
        "createdAt",
        "updatedAt",
        "publishedAt",
      ].map((attribute) => [attribute, meta.attributes[attribute].columnName])
    ),
    documentId: meta.attributes.documentId.columnName,
    link: {
      post: link.joinColumn.name,
      order: link.inverseJoinColumn.name,
      position: link.inverseOrderColumnName,
    },
    order: Object.fromEntries(
      ["orderStatus", "stockReserved", "notifiedAt", "notifyClaimedAt", "postedAt", "notifyDelivery"].map(
        (attribute) => [attribute, orderMeta.attributes[attribute].columnName]
      )
    ),
    posts: (db) => open(db, meta.tableName),
    links: (db) => open(db, link.name),
    orders: (db) => open(db, orderMeta.tableName),
  };
};

module.exports = { getPostTables, parseJson };
