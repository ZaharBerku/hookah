import { trackPurchase } from "@/lib/cartAnalytics";
import { requestOrder } from "@/lib/orderClient";
import type { OrderReceipt } from "@/lib/orderReceipt";
import type { OrderView } from "@/lib/orderView";
import { purchaseAttempt } from "@/lib/purchaseAttempts";
import { createIdempotencyKey } from "@/utils/helpers/createIdempotencyKey";

async function requestClaim(
  ref: string,
  purchaseId: string,
  sessionVersion: string | undefined,
  current: () => boolean,
  actionId = createIdempotencyKey()
) {
  const command = {
    kind: "claimPurchase",
    ref,
    purchaseId,
    actionId,
    sessionVersion
  };
  for (let attempt = 0; attempt < 2 && current(); attempt++) {
    const signal = AbortSignal.timeout(5000);
    const reply = await requestOrder<{
      purchase: boolean;
      receipt?: OrderReceipt;
    }>("action", { command }, signal);
    if (!current()) return;
    if (reply && "data" in reply) return reply.data;
    if (reply && reply.error !== "failed") return;
  }
}

export async function claimCheckoutPurchase(
  ref: string,
  purchaseId: string,
  sessionVersion: string | undefined,
  current: () => boolean
) {
  const reply = await requestClaim(ref, purchaseId, sessionVersion, current);
  return reply?.purchase === true;
}

export async function claimSettledPurchase(
  ref: string,
  {
    purchaseId,
    sessionVersion,
    claimed
  }: NonNullable<OrderView["settledPurchase"]>,
  current: () => boolean
) {
  const attempt = purchaseAttempt(purchaseId, claimed);
  if (!attempt) return;
  const reply = await requestClaim(
    ref,
    purchaseId,
    sessionVersion,
    current,
    attempt.actionId
  );
  if (!reply || !current()) return;
  if (reply.purchase === true) {
    if (reply.receipt?.transaction_id !== purchaseId) return;
    trackPurchase(reply.receipt, { cart: [], selectedProducts: {} });
  }
  attempt.finish();
}
