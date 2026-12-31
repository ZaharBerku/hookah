"use strict";

const { ORDER_UID, parseOrderItems } = require("../api/order/utils/order-stock");
const { AUTO_CONFIRMED } = require("../api/order/utils/order-domain");
const { ORDER_POST_UID } = require("./content-types");
const { readOrderTelegramConfig } = require("./settings");

// Strapi turns off the JSON parser of the driver, so raw queries return text.
const parseJson = (value) => (typeof value === "string" ? JSON.parse(value) : value);

const getPostTables = (strapi) => {
  const meta = strapi.db.metadata.get(ORDER_POST_UID);
  const orderMeta = strapi.db.metadata.get(ORDER_UID);
  const link = meta.attributes.order.joinTable;
  const schema = strapi.db.getSchemaName?.();
  const open = (db, name) => (schema ? db(name).withSchema(schema) : db(name));
  return {
    channelId: readOrderTelegramConfig(strapi).channelId,
    postName: meta.tableName,
    columns: Object.fromEntries(
      [
        "channelId",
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
      [...Object.keys(AUTO_CONFIRMED), "stockReserved", "notifiedAt", "notifyClaimedAt", "postedAt", "notifyDelivery", "order", "originalItems"].map(
        (attribute) => [attribute, orderMeta.attributes[attribute].columnName]
      )
    ),
    posts: (db) => open(db, meta.tableName),
    links: (db) => open(db, link.name),
    orders: (db) => open(db, orderMeta.tableName),
  };
};

const registeredChannel = async (trx, t, orderId) => {
  const { channelId } = t.columns;
  const row = await t.posts(trx)
    .whereIn("id", t.links(trx).where(t.link.order, orderId).select(t.link.post))
    .whereNotNull(channelId).orderBy("id").first(channelId);
  return row ? Number(row[channelId]) : null;
};

const inPostChannel = (query, column, channelId) =>
  query.where((q) => q.whereNull(column).orWhere(column, channelId));

const baseItemsOf = (t, row) => parseOrderItems(row?.[t.order.originalItems] ?? row?.[t.order.order]);

module.exports = { baseItemsOf, getPostTables, inPostChannel, parseJson, registeredChannel };
