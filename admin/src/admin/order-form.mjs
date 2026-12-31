export const managedOrderFields = new Set([
  "idempotencyKey", "requestHash", "notifyDelivery",
  "statusChangedAt", "statusChangedBy", "statusCommentId", "stockReserved", "originalItems",
  "paid", "refund", "refundAmount", "deliveryLoss", "deliveryLossChangedAt", "deliveryLossMessageId",
  "notifyClaimedAt", "notifiedAt", "postedAt",
]);

export function orderPatch(initial, data, document) {
  const patch = Object.fromEntries(Object.entries(data).filter(([field, value]) =>
    !managedOrderFields.has(field) && JSON.stringify(value) !== JSON.stringify(initial[field])
  ));
  if (document?.revision != null) patch.orderRevision = document.revision;
  if (["orderStatus", "cancelReason", "order"].some((field) => Object.hasOwn(patch, field))) {
    patch.orderStatusVersion = document?.statusToken ?? {
      at: initial.statusChangedAt ?? null,
      status: initial.orderStatus ?? null,
      reason: initial.cancelReason ?? null,
    };
  }
  return patch;
}

export function orderAmountKop(input) {
  const parts = /^(0|[1-9]\d*)(?:[,.](\d{1,2}))?$/.exec(input.trim());
  if (!parts) return null;
  const value = Number(parts[1] + (parts[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(value) ? value : null;
}

export function refundBalances({ refundChoice, money }, amountKop) {
  if (!refundChoice || !Number.isSafeInteger(amountKop) || amountKop <= 0 || amountKop > money.netReceivedKop) return null;
  return { goods: money.collectibleKop, advance: money.collectibleKop + amountKop };
}

export function paymentIssue(error) {
  const status = error?.status ?? error?.response?.status;
  if (status === 401 || status === 403 || status === 404) return "hidden";
  if (status === 409) return "stale";
  return status === 400 ? "invalid" : "error";
}

export function packingDraft({ lines, parcels }) {
  const initial = parcels.length ? parcels : [{ parcelId: crypto.randomUUID(), allocations: lines, paidBy: "store" }];
  return initial.map(({ parcelId, paidBy, costKop, allocations }) => ({
    parcelId, paidBy, cost: costKop == null ? "" : (costKop / 100).toFixed(2),
    quantities: Object.fromEntries(allocations.map(({ lineId, quantity }) => [lineId, String(quantity)])),
  }));
}

export function packingInput(lines, draft) {
  const remaining = new Map(lines.map(({ lineId, quantity }) => [lineId, quantity]));
  const parcels = [];
  for (const { parcelId, cost, paidBy, quantities } of draft) {
    const costKop = orderAmountKop(cost);
    if (costKop === null) return null;
    const allocations = [];
    for (const { lineId } of lines) {
      const input = quantities[lineId] || "0";
      if (!/^\d+$/.test(input) || Number(input) > remaining.get(lineId)) return null;
      const quantity = Number(input);
      if (quantity) allocations.push({ lineId, quantity });
      remaining.set(lineId, remaining.get(lineId) - quantity);
    }
    if (!allocations.length) return null;
    parcels.push({ parcelId, paidBy, costKop, allocations });
  }
  return [...remaining.values()].some(Boolean) ? null : parcels;
}
