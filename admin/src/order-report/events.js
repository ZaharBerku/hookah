"use strict";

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

const chains = new WeakMap();

const serializePerOrder = (strapi, orderId, work) => {
  let byOrder = chains.get(strapi);
  if (!byOrder) chains.set(strapi, (byOrder = new Map()));
  const key = String(orderId);
  const run = (byOrder.get(key) ?? Promise.resolve()).then(work);
  const tail = run.catch(() => {});
  byOrder.set(key, tail);
  tail.then(() => {
    if (byOrder.get(key) === tail) byOrder.delete(key);
  });
  return run;
};

const messageOf = (error) => String(error?.message ?? error);

const runSinks = async (strapi, orderId) => {
  for (const sink of orderReportSinks(strapi)) {
    try {
      await sink.run(strapi, orderId);
    } catch (error) {
      strapi.log.error(`Order ${orderId} was not reported to ${sink.name}: ${messageOf(error)}`);
    }
  }
};

const queueOrderReport = (strapi, orderId) => {
  const failed = (error) => strapi.log.error(`Order ${orderId} report was not queued: ${messageOf(error)}`);
  try {
    if (orderId == null || orderReportSinks(strapi).length === 0) return;
    const run = () => serializePerOrder(strapi, orderId, () => runSinks(strapi, orderId)).catch(failed);
    strapi.db.transaction(({ onCommit }) => onCommit(run)).catch(failed);
  } catch (error) {
    failed(error);
  }
};

module.exports = { orderReportSinks, queueOrderReport };
