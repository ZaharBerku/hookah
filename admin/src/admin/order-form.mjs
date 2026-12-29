const managed = new Set([
  "statusChangedAt", "statusChangedBy", "statusCommentId", "stockReserved", "originalItems",
  "paid", "refund", "refundAmount", "notifyClaimedAt", "notifiedAt", "postedAt",
]);

export function orderPatch(initial, data) {
  const patch = Object.fromEntries(Object.entries(data).filter(([field, value]) =>
    !managed.has(field) && JSON.stringify(value) !== JSON.stringify(initial[field])
  ));
  if (initial.revision != null) patch.orderRevision = initial.revision;
  if (["orderStatus", "cancelReason", "order"].some((field) => Object.hasOwn(patch, field))) {
    patch.orderStatusVersion = {
      at: initial.statusChangedAt ?? null,
      status: initial.orderStatus ?? null,
      reason: initial.cancelReason ?? null,
    };
  }
  return patch;
}
