import {
  deliverOrder,
  deliveryTimeMs,
  type DeliveryDeps
} from "@/lib/orderDelivery";
import { describeFailure, isOrderId } from "@/lib/orderDiagnostics";
import { buildStoredOrderPosts, isOpenOrder } from "@/lib/orderNotifier";
import type { PartDecision } from "@/lib/strapi";

export type RepostResult =
  | { id: string; orderId?: string; outcome: "sent" }
  | { id: string; orderId?: string; outcome: "skipped"; reason: string }
  | {
      id: string;
      orderId?: string;
      outcome: "failed";
      reason: string;
      part?: number;
      attempt?: string;
      messageIds?: number[];
    };

export type RepostDeps = {
  loadOrder: (
    documentId: string
  ) => Promise<{ id: unknown; attributes: any } | null>;
  delivery: DeliveryDeps;
  pauseMs: number;
  sleep: (ms: number) => Promise<void>;
};

const closedReason = ({ status, stockReserved }: any) => {
  if (!isOpenOrder(status)) return "NOT_OPEN";
  return stockReserved === false ? "NOT_RESERVED" : null;
};

export const repostOrders = async (
  documentIds: string[],
  deps: RepostDeps,
  resolve?: PartDecision
): Promise<RepostResult[]> => {
  const { callMs, timeLeft } = deps.delivery;
  const results: RepostResult[] = [];
  let pauseBeforeNext = false;
  const delivery: DeliveryDeps = {
    ...deps.delivery,
    sendPart: (text, timeoutMs) => {
      pauseBeforeNext = true;
      return deps.delivery.sendPart(text, timeoutMs);
    }
  };

  const fits = (pauseMs = 0) =>
    timeLeft() >= pauseMs + callMs + deliveryTimeMs(callMs);

  for (const id of documentIds) {
    if (pauseBeforeNext && fits(deps.pauseMs)) {
      await deps.sleep(deps.pauseMs);
      pauseBeforeNext = false;
    }
    if (pauseBeforeNext || !fits()) {
      results.push({ id, outcome: "skipped", reason: "TIME" });
      continue;
    }

    let stored: Awaited<ReturnType<RepostDeps["loadOrder"]>>;
    try {
      stored = await deps.loadOrder(id);
    } catch (error) {
      console.error(
        `Order ${id} not reposted: lookup failed`,
        describeFailure(error)
      );
      results.push({ id, outcome: "failed", reason: "LOOKUP" });
      continue;
    }
    if (!stored) {
      results.push({ id, outcome: "skipped", reason: "NOT_FOUND" });
      continue;
    }
    if (!isOrderId(stored.id)) {
      results.push({ id, outcome: "failed", reason: "DATA" });
      continue;
    }
    const orderId = String(stored.id);
    const { attributes } = stored;
    if (attributes.postedAt) {
      results.push({
        id,
        orderId,
        outcome: "skipped",
        reason: "ALREADY_POSTED"
      });
      continue;
    }

    // A closed order is not posted anew, but the parts of it that are already in the channel need the rest.
    const closed = closedReason(attributes);
    const result = await deliverOrder(
      orderId,
      {
        render: closed
          ? undefined
          : () =>
              buildStoredOrderPosts(attributes, orderId, attributes.createdAt),
        repost: true,
        resolve
      },
      delivery
    );
    results.push(
      closed && result.outcome === "skipped" && result.reason !== "CLAIMED"
        ? { id, orderId, outcome: "skipped", reason: closed }
        : { id, orderId, ...result }
    );
  }
  return results;
};
