"use strict";

const { LOSS_SET } = require("./order-uk");
const { tableOf } = require("./order-stock");

const MAX_DELIVERY_LOSS = 10_000;
const LOSS_ACTIONS = ["loss", "unloss", "invalid-loss"];

const isDeliveryLoss = (command) => command?.type === "payment" && LOSS_ACTIONS.includes(command.action);

const applyDeliveryLoss = async ({ trx, orders }, order, { action, amount }) => {
  const refused = (refusal) => ({ outcome: "rejected", statusSet: "rejected", refusal });
  if (action === "invalid-loss") return refused("invalid");
  if (!Object.hasOwn(LOSS_SET, action)) throw new TypeError("Unknown delivery loss command");
  const recorded = action === "loss" ? amount : null;
  if (recorded > MAX_DELIVERY_LOSS) return refused("tooMuch");
  // The order's update time proves the order of cancellation reason changes, so this write leaves it alone.
  const updated = await tableOf(trx, orders).where("id", order.id).update({ [orders.columns.deliveryLoss]: recorded });
  if (updated !== 1) throw new Error("The delivery loss was not saved");
  return { outcome: "payment", statusSet: LOSS_SET[action], amount: recorded, noStatus: !order.orderStatus };
};

module.exports = { MAX_DELIVERY_LOSS, applyDeliveryLoss, isDeliveryLoss };
