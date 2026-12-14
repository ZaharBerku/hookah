import { buildStoredOrderMessages } from "@/lib/placeOrder";
import type { SentPost } from "@/lib/telegram";

const OPEN_STATUSES = new Set(["В обробці", "V_obrobczi"]);
const BUDGET_MS = 60_000;
const MIN_TIME_TO_START_MS = 10_000;

export type RepostResult =
  | { id: string; orderId?: string; outcome: "sent" }
  | { id: string; orderId?: string; outcome: "skipped"; reason: string }
  | {
      id: string;
      orderId?: string;
      outcome: "failed";
      reason: string;
      messageIds?: number[];
    };

export type RepostDeps = {
  loadOrder: (
    documentId: string
  ) => Promise<{ id: unknown; attributes: any } | null>;
  send: (messages: string[]) => Promise<SentPost[]>;
  markPosted: (orderId: string, posts: SentPost[]) => Promise<void>;
  pauseMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
};

export const repostOrders = async (
  documentIds: string[],
  deps: RepostDeps
): Promise<RepostResult[]> => {
  const startedAt = deps.now();
  const results: RepostResult[] = [];
  let pauseBeforeNext = false;

  for (const id of documentIds) {
    if (pauseBeforeNext) {
      await deps.sleep(deps.pauseMs);
      pauseBeforeNext = false;
    }
    if (BUDGET_MS - (deps.now() - startedAt) < MIN_TIME_TO_START_MS) {
      results.push({ id, outcome: "skipped", reason: "TIME" });
      continue;
    }

    let stored: Awaited<ReturnType<RepostDeps["loadOrder"]>>;
    try {
      stored = await deps.loadOrder(id);
    } catch (error) {
      console.error(`Order ${id} not reposted: lookup failed`, error);
      results.push({ id, outcome: "failed", reason: "LOOKUP" });
      continue;
    }
    if (!stored) {
      results.push({ id, outcome: "skipped", reason: "NOT_FOUND" });
      continue;
    }
    const orderId = String(stored.id);
    if (!OPEN_STATUSES.has(stored.attributes.status)) {
      results.push({ id, orderId, outcome: "skipped", reason: "NOT_OPEN" });
      continue;
    }
    if (stored.attributes.postedAt) {
      results.push({
        id,
        orderId,
        outcome: "skipped",
        reason: "ALREADY_POSTED"
      });
      continue;
    }

    pauseBeforeNext = true;
    let posts: SentPost[];
    try {
      posts = await deps.send(
        buildStoredOrderMessages(
          stored.attributes,
          orderId,
          stored.attributes.createdAt
        )
      );
    } catch (error) {
      console.error(
        `Order ${orderId} not reposted: Telegram send failed`,
        error
      );
      results.push({ id, orderId, outcome: "failed", reason: "SEND" });
      continue;
    }
    try {
      await deps.markPosted(orderId, posts);
    } catch (error) {
      console.error(
        `Order ${orderId} was reposted to Telegram but the posts were not registered`,
        error
      );
      results.push({
        id,
        orderId,
        outcome: "failed",
        reason: "MARK",
        messageIds: posts.map((post) => post.messageId)
      });
      continue;
    }
    results.push({ id, orderId, outcome: "sent" });
  }
  return results;
};
