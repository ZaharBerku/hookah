"use strict";

const { LOSS_SET } = require("./order-uk");
const { newerMessage } = require("./order-decisions");
const { tableOf } = require("./order-stock");

const MAX_DELIVERY_LOSS = 10_000;
const LOSS_ACTIONS = ["loss", "unloss", "invalid-loss"];

const isDeliveryLoss = (command) => command?.type === "payment" && LOSS_ACTIONS.includes(command.action);

const applyDeliveryLoss = async ({ trx, orders }, order, { action, amount }, messageId) => {
  // The order names the last command applied, so a comment removed later cannot let an older one win.
  if (newerMessage(order.deliveryLossMessageId, messageId)) return { outcome: "stale" };
  const refused = (refusal) => ({ outcome: "rejected", statusSet: "rejected", refusal });
  if (action === "invalid-loss") return refused("invalid");
  if (!Object.hasOwn(LOSS_SET, action)) throw new TypeError("Unknown delivery loss command");
  const recorded = action === "loss" ? amount : null;
  if (recorded > MAX_DELIVERY_LOSS) return refused("tooMuch");
  const { deliveryLoss, deliveryLossChangedAt, deliveryLossMessageId } = orders.columns;
  // The order's update time proves the order of cancellation reason changes, so the loss keeps its own time.
  const updated = await tableOf(trx, orders).where("id", order.id).update({
    [deliveryLoss]: recorded, [deliveryLossChangedAt]: new Date(), [deliveryLossMessageId]: messageId,
  });
  if (updated !== 1) throw new Error("The delivery loss was not saved");
  return { outcome: "payment", statusSet: LOSS_SET[action], amount: recorded, noStatus: !order.orderStatus };
};

module.exports = { MAX_DELIVERY_LOSS, applyDeliveryLoss, isDeliveryLoss };
