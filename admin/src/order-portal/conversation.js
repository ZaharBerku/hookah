"use strict";

const { STATUS } = require("../api/order/utils/order-domain");
const { hash } = require("./types");

const statuses = new Map(Object.entries(STATUS).map(([key, label]) => [label, key]));
const sources = new Set(["admin", "carrier", "command", "checkout", "guest", "system"]);
const publicKinds = new Set(["created", "status", "payment", "items"]);

const instant = (value) => {
  const date = value == null ? NaN : new Date(value).getTime();
  return Number.isFinite(date) ? new Date(date).toISOString() : null;
};

function timelineOf(order) {
  const events = new Map();
  const add = (id, kind, date, actor, details = {}) => {
    const at = instant(date);
    if (!at || !id || events.has(id)) return;
    const eventId = hash(String(id));
    events.set(id, { eventId, kind, at, source: sources.has(actor) ? actor : null,
      ...details, ...(details.status && { statusCode: statuses.get(details.status) }) });
  };
  const changes = order.changes ?? [];
  for (const event of order.events ?? []) {
    const { kind, actor, orderStatus } = event;
    if (!publicKinds.has(kind)) continue;
    if (kind === "items" && actor === "command" && changes.length) continue;
    const status = (kind === "status" || kind === "created") && statuses.has(orderStatus) ? orderStatus : null;
    if (kind === "status" && !status) continue;
    add(event.eventId ?? event.eventKey, kind, event.createdAt, actor, status ? { status } : {});
  }
  const recorded = [...events.values()];
  if (!recorded.some((event) => event.kind === "created")) add("created", "created", order.createdAt);
  add("collecting", "collecting", order.takenAt);
  if (statuses.has(order.orderStatus) && !recorded.some(({ status }) => status === order.orderStatus)) {
    add("last-status:" + order.statusChangedAt, "status", order.statusChangedAt, null, { status: order.orderStatus });
  }
  for (const change of changes) {
    if (!["added", "removed", "restored"].includes(change.action)) continue;
    add("line:" + change.id, change.action, change.changedAt, "command", {
      name: typeof change.name === "string" ? change.name : null, quantity: change.quantity,
    });
  }
  return [...events.values()].sort((a, b) => a.at.localeCompare(b.at));
}

module.exports = { instant, timelineOf };
