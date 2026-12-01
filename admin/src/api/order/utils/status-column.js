"use strict";

const { ORDER_UID } = require("./order-stock");

const STATUS_COLUMN = "status";

const assertStatusColumnKept = async (strapi) => {
  const { tableName, attributes } = strapi.db.metadata.get(ORDER_UID);
  if (attributes.orderStatus.columnName === STATUS_COLUMN) return;
  if (
    await strapi.db.getSchemaConnection().hasColumn(tableName, STATUS_COLUMN)
  ) {
    throw new Error(
      `Refusing to start: the orderStatus attribute no longer maps to ${tableName}.${STATUS_COLUMN}, so schema sync would drop that column and every stored order status. Keep "columnName": "${STATUS_COLUMN}" on orderStatus in the order schema.`
    );
  }
};

module.exports = { STATUS_COLUMN, assertStatusColumnKept };
