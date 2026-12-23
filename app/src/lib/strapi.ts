import type { DocumentNode } from "graphql";
import { getOperationAST, print } from "graphql";

import type { SentPost } from "@/lib/telegram";

export type StrapiGraphqlError = {
  message: string;
  extensions?: { code?: string; error?: { details?: unknown } };
};

export type StrapiGraphqlResponse<T = any> = {
  data?: T | null;
  errors?: StrapiGraphqlError[];
};

const strapiFetch = (
  path: string,
  init: NonNullable<Parameters<typeof fetch>[1]>,
  timeoutMs: number
) => {
  const strapiUrl = process.env.STRAPI_URL || "http://127.0.0.1:1337";
  const token = process.env.API_TOKEN;
  return fetch(`${strapiUrl}${path}`, {
    ...init,
    cache: "no-store",
    signal: AbortSignal.timeout(timeoutMs),
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {})
    }
  });
};

const MAX_BUSY_RETRIES = 2;
const MIN_QUERY_MS = 300;
export const MIN_MUTATION_MS = 1500;

const busyWaitMs = (retryAfter: string) =>
  /^\d+(\.\d+)?$/.test(retryAfter)
    ? Math.min(Math.max(Number(retryAfter) * 1000, 200), 1000)
    : 500;

// `retryUntil` (epoch ms) lets a 503 with Retry-After be sent again. A mutation is sent again
// only when the CMS also says that it never started.
export const strapiGraphql = async <T = any>(
  query: DocumentNode,
  variables: Record<string, unknown>,
  timeoutMs = 3000,
  retryUntil?: number,
  onRetry?: () => void
): Promise<StrapiGraphqlResponse<T>> => {
  const init = {
    method: "POST",
    body: JSON.stringify({ query: print(query), variables })
  };
  let response = await strapiFetch("/graphql", init, timeoutMs);
  if (retryUntil === undefined) return response.json();
  // Undefined for a document without exactly one operation, which then follows the mutation rule.
  const isMutation = getOperationAST(query)?.operation !== "query";
  const minCallMs = isMutation ? MIN_MUTATION_MS : MIN_QUERY_MS;
  for (let retry = 0; retry < MAX_BUSY_RETRIES; retry += 1) {
    const retryAfter = response.headers.get("retry-after");
    if (response.status !== 503 || retryAfter === null) break;
    if (isMutation && response.headers.get("x-request-not-started") !== "1") {
      console.warn(
        "Strapi refused a mutation without the not-started marker, it was not sent again",
        response.status
      );
      break;
    }
    const waitMs = busyWaitMs(retryAfter);
    if (Date.now() + waitMs + minCallMs > retryUntil) break;
    onRetry?.();
    response.body?.cancel().catch(() => {});
    await new Promise((resolve) => setTimeout(resolve, waitMs));
    response = await strapiFetch(
      "/graphql",
      init,
      Math.min(timeoutMs, Math.max(retryUntil - Date.now(), 1))
    );
  }
  return response.json();
};

export const markOrderNotified = async (
  orderId: string,
  posts: SentPost[],
  timeoutMs = 2000
) => {
  const response = await strapiFetch(
    `/api/orders/${encodeURIComponent(orderId)}/mark-notified`,
    { method: "POST", body: JSON.stringify({ posts }) },
    timeoutMs
  );
  if (!response.ok) {
    throw new Error(`Strapi answered ${response.status} to mark-notified`);
  }
};

export type NotificationClaim = { claimed: boolean; notified: boolean };

export class StrapiHttpError extends Error {
  constructor(
    readonly status: number,
    action: string
  ) {
    super(`Strapi answered ${status} to ${action}`);
    this.name = "StrapiHttpError";
  }
}

const isMissingOrder = async (response: Response) => {
  const body = await response.json().catch((error) => {
    if (error instanceof SyntaxError) return null;
    throw error;
  });
  return body?.error?.details?.code === "ORDER_NOT_FOUND";
};

export const claimOrderNotification = async (
  orderId: string,
  timeoutMs = 2000
): Promise<NotificationClaim> => {
  const response = await strapiFetch(
    `/api/orders/${encodeURIComponent(orderId)}/claim-notification`,
    { method: "POST" },
    timeoutMs
  );
  if (response.status === 404 && (await isMissingOrder(response))) {
    return { claimed: false, notified: false };
  }
  if (!response.ok) {
    throw new StrapiHttpError(response.status, "claim-notification");
  }
  const { data } = await response.json();
  return { claimed: data?.claimed === true, notified: data?.notified === true };
};
