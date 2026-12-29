export const managedOrderFields = new Set([
  "idempotencyKey", "requestHash", "notifyDelivery",
  "statusChangedAt", "statusChangedBy", "statusCommentId", "stockReserved", "originalItems",
  "paid", "refund", "refundAmount", "notifyClaimedAt", "notifiedAt", "postedAt",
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
