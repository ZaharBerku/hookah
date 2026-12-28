import { randomUUID } from "node:crypto";

import type { RenderedOrderPost } from "@/lib/orderMessage";
import {
  claimOrderNotification,
  recordOrderPart,
  type DeliveryClaim,
  type DeliveryStep,
  type NotificationClaim,
  type PartDecision,
  type PartOutcome
} from "@/lib/strapi";
import { NOTIFY_TIMEOUT_MS, sendTelegramMessage } from "@/lib/telegram";

const CALL_ATTEMPTS = 2;
export const MIN_SEND_MS = 4000;
const RECONCILE_HINT =
  'Look for it in the channel, then call /api/cron/repost-orders with "resolve"';

export type DeliveryDeps = {
  claimNotification: (
    orderId: string,
    claim: DeliveryClaim
  ) => Promise<NotificationClaim>;
  sendPart: (text: string, timeoutMs: number) => Promise<number>;
  recordPart: (orderId: string, outcome: PartOutcome) => Promise<DeliveryStep>;
  /** The longest one call to the CMS can take. */
  callMs: number;
  timeLeft: () => number;
};

export const deliveryDeps = (
  callMs: number,
  deadline: number
): DeliveryDeps => ({
  claimNotification: (orderId, claim) =>
    claimOrderNotification(orderId, claim, callMs),
  sendPart: sendTelegramMessage,
  recordPart: (orderId, outcome) => recordOrderPart(orderId, outcome, callMs),
  callMs,
  timeLeft: () => deadline - Date.now()
});

/** The time a claim, one send and the record of its outcome can take together. */
export const deliveryTimeMs = (callMs: number) =>
  2 * CALL_ATTEMPTS * callMs + MIN_SEND_MS;

export type DeliveryResult =
  | { outcome: "sent" }
  | {
      outcome: "skipped";
      reason: "TIME" | "CLAIMED" | "NOTIFIED" | "NOTHING";
    }
  | {
      outcome: "failed";
      reason:
        | "CLAIM"
        | "CONFLICT"
        | "DATA"
        | "SEND"
        | "MARK"
        | "UNCERTAIN"
        | "INCOMPLETE";
      part?: number;
      messageIds?: number[];
    };

const REFUSAL_REASONS: Record<string, "CONFLICT" | "DATA" | undefined> = {
  DELIVERY_CONFLICT: "CONFLICT",
  PARTS_INVALID: "DATA"
};

const statusOf = (error: unknown) => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" ? status : 0;
};

const isRefusal = (error: unknown) => {
  const status = statusOf(error);
  return status >= 400 && status < 500;
};

const describeRefusal = (error: unknown, action: string, name: string) => {
  const status = statusOf(error);
  return [403, 404, 405].includes(status)
    ? `${action} answered ${status}, so the Strapi API token lacks the Order "${name}" permission or the route is not deployed`
    : `${action} failed`;
};

// Every call to the CMS can be repeated: the same question of the same owner gets the same answer.
const repeatable = async <T>(call: () => Promise<T>): Promise<T> => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await call();
    } catch (error) {
      if (attempt === CALL_ATTEMPTS || isRefusal(error)) throw error;
    }
  }
};

/**
 * Sends the parts of one order that are not in the channel yet. The CMS decides which part is next and keeps its
 * text, so a part is sent only after the CMS has recorded that this sender is about to send it.
 */
export const deliverOrder = async (
  orderId: string,
  {
    render,
    repost,
    resolve
  }: {
    /** Absent when the order must not be posted anew and only a started delivery may be finished. */
    render?: () => RenderedOrderPost[];
    repost?: boolean;
    resolve?: PartDecision;
  },
  deps: DeliveryDeps
): Promise<DeliveryResult> => {
  const hasTime = () => deps.timeLeft() >= deliveryTimeMs(deps.callMs);
  if (!hasTime()) return { outcome: "skipped", reason: "TIME" };

  const owner = randomUUID();
  let parts: RenderedOrderPost[] | undefined;
  let unusable = false;
  try {
    parts = render?.();
  } catch (error) {
    unusable = true;
    console.error(
      `Order ${orderId} cannot be turned into a message, its stored data is not valid`,
      error
    );
  }

  let claim: NotificationClaim;
  try {
    claim = await repeatable(() =>
      deps.claimNotification(orderId, { owner, parts, repost, resolve })
    );
  } catch (error) {
    const reason = REFUSAL_REASONS[(error as { code?: string }).code ?? ""];
    if (reason) {
      console.error(`Order ${orderId} not notified: ${reason}`, error);
      return { outcome: "failed", reason };
    }
    console.error(
      `Order ${orderId} not notified: ${describeRefusal(error, "claim-notification", "claimNotification")}. Nothing was sent, a later sweep tries again.`,
      error
    );
    if (!isRefusal(error)) {
      await deps
        .recordPart(orderId, { owner, outcome: "not-sent" })
        .catch(() => {});
    }
    return { outcome: "failed", reason: "CLAIM" };
  }
  if (!claim.delivery) {
    console.error(
      `Order ${orderId} not notified: the CMS does not record deliveries by part. Nothing was sent, deploy the CMS first.`
    );
    return { outcome: "failed", reason: "CLAIM" };
  }

  let step = claim.delivery;
  let lastPart = 0;
  while (step.state === "next" && step.part > lastPart) {
    const { id, part, text } = step;
    lastPart = part;
    const sendMs = deps.timeLeft() - CALL_ATTEMPTS * deps.callMs;
    let outcome: PartOutcome;
    let failure: unknown;
    let messageId: number | undefined;
    try {
      if (sendMs < MIN_SEND_MS) {
        throw Object.assign(new Error("No time left to send and record it"), {
          notSent: true
        });
      }
      messageId = await deps.sendPart(
        text,
        Math.min(sendMs, NOTIFY_TIMEOUT_MS)
      );
      outcome = { owner, id, part, outcome: "sent", messageId, more: true };
    } catch (error) {
      failure = error;
      outcome =
        (error as { notSent?: unknown }).notSent === true
          ? { owner, outcome: "not-sent" }
          : { owner, id, part, outcome: "unknown", more: true };
      console.error(
        `Order ${orderId}: part ${part} was not delivered to Telegram`,
        error
      );
    }
    if ("more" in outcome) outcome.more = hasTime();
    try {
      const recorded = outcome;
      step = await repeatable(() => deps.recordPart(orderId, recorded));
    } catch (error) {
      const found =
        messageId === undefined ? "" : ` It is message ${messageId}.`;
      console.error(
        `Order ${orderId}: ${describeRefusal(error, "mark-notified", "markNotified")}, so the outcome of part ${part} is not saved.${found}`,
        error
      );
      return failure
        ? { outcome: "failed", reason: "SEND", part }
        : {
            outcome: "failed",
            reason: "MARK",
            part,
            messageIds: [messageId as number]
          };
    }
    if (outcome.outcome === "not-sent") {
      return { outcome: "failed", reason: "SEND", part };
    }
  }

  switch (step.state) {
    case "done":
      return { outcome: "sent" };
    case "busy":
      return { outcome: "skipped", reason: "CLAIMED" };
    case "paused":
    case "next":
      return { outcome: "failed", reason: "INCOMPLETE" };
    case "uncertain":
      console.error(
        `Order ${orderId}: it is not known whether part ${step.part} is in the channel, so it is not sent again. ${RECONCILE_HINT}.`
      );
      return { outcome: "failed", reason: "UNCERTAIN", part: step.part };
    default:
      if (unusable) return { outcome: "failed", reason: "DATA" };
      return {
        outcome: "skipped",
        reason: claim.notified ? "NOTIFIED" : "NOTHING"
      };
  }
};
