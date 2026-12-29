import type { toOrderContact } from "@/lib/checkoutForm";
import {
  type OrderIdentity,
  type PendingOrder,
  clearPendingOrderKey,
  savePendingOrder
} from "@/utils/helpers/pendingOrder";
import {
  isCreateRefusal,
  isOrderBlocked,
  shouldKeepIdempotencyKey
} from "@/utils/helpers/shouldKeepIdempotencyKey";

type Submission = {
  key: string;
  order: OrderIdentity;
  contact: ReturnType<typeof toOrderContact>;
  locale: string;
  pending: PendingOrder | null;
  replayOnly: boolean;
  remember: (attempt: PendingOrder | null) => void;
};

export async function submitOrder({
  key,
  order,
  contact,
  locale,
  pending,
  replayOnly,
  remember
}: Submission) {
  const previousStart = pending?.startedAt ?? Date.now();
  const save = (attempt: PendingOrder | null) => {
    remember(attempt);
    if (attempt) savePendingOrder(attempt);
    else clearPendingOrderKey();
  };
  const lookup = (sentAt: number) => ({
    key,
    identity: order,
    startedAt: Math.min(previousStart, sentAt),
    replayOnly: true
  });
  const send = async (readOnly: boolean) => {
    const sentAt = Date.now();
    const attempt = readOnly
      ? lookup(sentAt)
      : { key, identity: order, startedAt: sentAt };
    save(attempt);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25_000);
    try {
      const response = await fetch("/api/sendOrder", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...contact,
          idempotencyKey: key,
          locale,
          ...order,
          ...(readOnly && { replayOnly: true })
        }),
        signal: controller.signal
      });
      const result = (await response.json().catch(() => null)) ?? {};
      return { response, result, age: sentAt - attempt.startedAt };
    } finally {
      clearTimeout(timeout);
    }
  };

  let reply = await send(replayOnly);
  // A refusal rules out this write, but the earlier one may have committed during it.
  if (
    pending &&
    !replayOnly &&
    isCreateRefusal(reply.response.status, reply.result.error)
  ) {
    reply = await send(true);
  }
  const { response, result, age } = reply;
  const keepKey = shouldKeepIdempotencyKey(
    response.status,
    result.error,
    age,
    Boolean(pending)
  );
  if (!keepKey) save(null);
  else if (isOrderBlocked(response.status, result.error)) {
    save(pending ? lookup(Date.now()) : { key, refused: true });
  }
  return { response, result, keepKey };
}
