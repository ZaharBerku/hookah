import { tryBrowser } from "@/lib/analyticsStartup";
import { trackPurchase } from "@/lib/cartAnalytics";
import { requestOrder } from "@/lib/orderClient";
import type { OrderReceipt } from "@/lib/orderReceipt";
import type { OrderView } from "@/lib/orderView";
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
    if (reply && reply.error !== "failed") return { purchase: false };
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

const pending = new Map<string, string>();

export async function claimSettledPurchase(
  ref: string,
  {
    purchaseId,
    sessionVersion,
    claimed
  }: NonNullable<OrderView["settledPurchase"]>,
  current: () => boolean
) {
  const key = "hookah.purchase.pending." + purchaseId;
  const retry =
    pending.get(key) ?? tryBrowser(() => window.sessionStorage.getItem(key));
  if (claimed && !retry) return;
  const action = retry ?? createIdempotencyKey();
  pending.set(key, action);
  tryBrowser(() => window.sessionStorage.setItem(key, action));
  const reply = await requestClaim(
    ref,
    purchaseId,
    sessionVersion,
    current,
    action
  );
  if (!reply || !current()) return;
  if (reply.purchase === true && reply.receipt?.transaction_id === purchaseId)
    trackPurchase(reply.receipt, { cart: [], selectedProducts: {} });
  pending.delete(key);
  tryBrowser(() => window.sessionStorage.removeItem(key));
}
