"use strict";

const { afterOrderCommit } = require("../api/order/utils/order-events");
const { orderReportClient } = require("./settings");
const { syncOrderToSheet } = require("./sheet-sync");

const sheetSink = (client) => ({
  name: "sheet",
  run: (strapi, orderId) => syncOrderToSheet(strapi, client, orderId),
});

const orderReportSinks = (strapi) => {
  const client = orderReportClient(strapi);
  return [...(client ? [sheetSink(client)] : []), ...(strapi.orderReportSinks ?? [])];
};

const queues = new WeakMap();

const queueOf = (strapi) => {
  let byOrder = queues.get(strapi);
  if (!byOrder) queues.set(strapi, (byOrder = new Map()));
  return byOrder;
};

// A run that has not started yet reads the order when it starts, so it also covers later changes.
const scheduleRun = (strapi, orderId, work) => {
  const byOrder = queueOf(strapi);
  const key = String(orderId);
  const entry = byOrder.get(key) ?? { waiting: false, tail: Promise.resolve() };
  if (entry.waiting) return;
  entry.waiting = true;
  byOrder.set(key, entry);
  const tail = entry.tail
    .then(() => {
      entry.waiting = false;
      return work();
    })
    .catch(() => {});
  entry.tail = tail;
  tail.then(() => {
    if (entry.tail === tail) byOrder.delete(key);
  });
};

const queuedOrderReports = (strapi) => [...queueOf(strapi).keys()];

const messageOf = (error) => String(error?.message ?? error);

const scrubbedMessage = (sink, error) => {
  const text = messageOf(error);
  if (typeof sink.scrub !== "function") return text;
  try {
    return String(sink.scrub(text));
  } catch {
    return "the error message could not be scrubbed";
  }
};

const runSinks = async (strapi, orderId) => {
  for (const sink of orderReportSinks(strapi)) {
    try {
      await sink.run(strapi, orderId);
    } catch (error) {
      strapi.log.error(`Order ${orderId} was not reported to ${sink.name}: ${scrubbedMessage(sink, error)}`);
    }
  }
};

const queueOrderReport = (strapi, orderId) => {
  const failed = (error) => strapi.log.error(`Order ${orderId} report was not queued: ${messageOf(error)}`);
  try {
    if (orderId == null || orderReportSinks(strapi).length === 0) return;
    const run = () => {
      try {
        scheduleRun(strapi, orderId, () => runSinks(strapi, orderId).catch(failed));
      } catch (error) {
        failed(error);
      }
    };
    strapi.db.transaction((context) => afterOrderCommit(context, run)).catch(failed);
  } catch (error) {
    failed(error);
  }
};

module.exports = { orderReportSinks, queueOrderReport, queuedOrderReports };
