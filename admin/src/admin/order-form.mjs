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

export function orderAmountKop(input) {
  const parts = /^(0|[1-9]\d*)(?:[,.](\d{1,2}))?$/.exec(input.trim());
  if (!parts) return null;
  const value = Number(parts[1] + (parts[2] ?? "").padEnd(2, "0"));
  return Number.isSafeInteger(value) ? value : null;
}

export function paymentIssue(error) {
  const status = error?.status ?? error?.response?.status;
  if (status === 403 || status === 404) return "hidden";
  if (status === 409) return "stale";
  return status === 400 ? "invalid" : "error";
}
