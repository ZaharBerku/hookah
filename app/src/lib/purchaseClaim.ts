import { requestOrder } from "@/lib/orderClient";
import { createIdempotencyKey } from "@/utils/helpers/createIdempotencyKey";

export async function claimCheckoutPurchase(
  ref: string,
  purchaseId: string,
  sessionVersion: string | undefined,
  current: () => boolean
) {
  const command = {
    kind: "claimPurchase",
    ref,
    purchaseId,
    actionId: createIdempotencyKey(),
    sessionVersion
  };
  for (let attempt = 0; attempt < 2 && current(); attempt++) {
    const signal = AbortSignal.timeout(5000);
    const reply = await requestOrder<{ purchase: boolean }>(
      "action",
      { command },
      signal
    );
    if (reply && "data" in reply)
      return current() && reply.data.purchase === true;
    if (reply && reply.error !== "failed") return false;
  }
  return false;
}
