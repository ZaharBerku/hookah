import type { toOrderContact } from "@/lib/checkoutForm";
import type { PricingConsent } from "@/lib/customerQuote";
import {
  type OrderIdentity,
  type PendingOrder,
  clearPendingOrderKey,
  readPendingOrderKey,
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
  mode: "submit" | "lookup" | "temporaryLookup";
  recoveryOnly?: boolean;
  portal?: {
    version: 2;
    contactMode: "call" | "noCall";
    paymentMethod?: "cod" | "transfer";
  } & ({ expectedTotal: number } | PricingConsent);
  remember: (attempt: PendingOrder | null) => void;
};

export async function submitOrder({
  key,
  order,
  contact,
  locale,
  pending,
  mode,
  recoveryOnly,
  portal,
  remember
}: Submission) {
  const previousStart = pending?.startedAt ?? Date.now();
  const save = (attempt: PendingOrder | null) => {
    remember(attempt);
    const stored = readPendingOrderKey();
    if (stored && stored !== key) return;
    if (attempt) savePendingOrder(attempt);
    else clearPendingOrderKey();
  };
  const lookup = (sentAt: number) => ({
    key,
    identity: portal ? pending?.identity : order,
    startedAt: Math.min(previousStart, sentAt),
    replayOnly: true
  });
  const send = async (action: Submission["mode"]) => {
    const sentAt = Date.now();
    const attempt =
      action === "submit"
        ? { key, identity: order, startedAt: sentAt }
        : action === "temporaryLookup" && pending
          ? { ...pending, startedAt: previousStart }
          : lookup(sentAt);
    save(
      portal && "pricingVersion" in portal
        ? { ...attempt, consent: portal }
        : attempt
    );
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25_000);
    try {
      const response = await fetch("/api/sendOrder", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(portal && { "x-customer-action": "1" }),
          ...(recoveryOnly && { "x-order-recovery": "1" })
        },
        body: JSON.stringify({
          ...contact,
          ...portal,
          idempotencyKey: key,
          locale,
          ...order,
          ...(action !== "submit" && { replayOnly: true })
        }),
        signal: controller.signal
      });
      const result = (await response.json().catch(() => null)) ?? {};
      return { response, result, age: sentAt - attempt.startedAt };
    } finally {
      clearTimeout(timeout);
    }
  };

  let reply = await send(mode);
  if (portal) {
    const { response, result } = reply;
    const finished =
      (response.ok && result.ok === true) ||
      (response.status === 409 &&
        [
          "ATTEMPT_UNUSED",
          "TOTAL_CHANGED",
          "OUT_OF_STOCK",
          "PROMOCODE_CHANGED"
        ].includes(result.error)) ||
      (response.status === 422 && result.error === "PROMOCODE_INVALID");
    if (finished) save(null);
    return { response, result, keepKey: !finished };
  }
  // A refusal rules out this write, but the earlier one may have committed during it.
  if (
    pending &&
    mode === "submit" &&
    isCreateRefusal(reply.response.status, reply.result.error)
  ) {
    reply = await send("lookup");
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
