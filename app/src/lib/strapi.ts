import type { DocumentNode } from "graphql";
import { getOperationAST, print } from "graphql";

import type { RenderedOrderPost } from "@/lib/orderMessage";
import type { PromoRequest } from "@/lib/promoQuote";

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
  timeoutMs: number,
  token = process.env.API_TOKEN
) => {
  const strapiUrl = process.env.STRAPI_URL || "http://127.0.0.1:1337";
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

export const orderPortalEnabled = () =>
  process.env.ORDER_PORTAL_ENABLED === "true" &&
  Boolean(process.env.ORDER_PORTAL_API_TOKEN?.trim());

export const accountConfigured = () =>
  process.env.CUSTOMER_ACCOUNT_ENABLED === "true" &&
  Boolean(process.env.CUSTOMER_ACCOUNT_API_TOKEN?.trim());

export const accountEnabled = () => accountConfigured() && orderPortalEnabled();

export const strapiAccount = (operation: string, body: unknown) => {
  const token = process.env.CUSTOMER_ACCOUNT_API_TOKEN?.trim();
  const logout = operation === "auth/logout" || operation === "auth/logoutAll";
  if (
    !token ||
    (!logout && !accountEnabled()) ||
    !/^[a-z]+(?:\/[a-zA-Z]+)*$/.test(operation)
  ) {
    throw new Error("Customer API unavailable");
  }
  return strapiFetch(
    `/api/customer/${operation}`,
    { method: "POST", body: JSON.stringify(body), redirect: "error" },
    10_000,
    token
  );
};

export type OrderOperation =
  | "session"
  | "query"
  | "action"
  | "restore"
  | "submit";

export const strapiOrderPortal = (operation: OrderOperation, body: unknown) => {
  const token = process.env.ORDER_PORTAL_API_TOKEN?.trim();
  if (
    !token ||
    !["session", "query", "action", "restore", "submit"].includes(operation)
  )
    throw new Error("Order API unavailable");
  return strapiFetch(
    "/api/orders/portal/" + operation,
    { method: "POST", body: JSON.stringify(body), redirect: "error" },
    5500,
    token
  );
};

const MAX_BUSY_RETRIES = 2;
const MIN_QUERY_MS = 300;
export const MIN_MUTATION_MS = 1500;

const busyWaitMs = (retryAfter: string) =>
  /^\d+(\.\d+)?$/.test(retryAfter)
    ? Math.min(Math.max(Number(retryAfter) * 1000, 200), 1000)
    : 500;

export const strapiPromoQuote = async (
  input: PromoRequest,
  timeoutMs = 5000
) => {
  if (!process.env.API_TOKEN)
    throw new Error("Promo checks require a server token");
  const deadline = Date.now() + timeoutMs;
  const init = {
    method: "POST",
    body: JSON.stringify(input),
    redirect: "error" as const
  };
  const send = (budget: number) =>
    strapiFetch("/api/orders/promo-quote", init, budget);
  const response = await send(timeoutMs);
  const after = response.headers.get("retry-after");
  if (
    response.status !== 503 ||
    response.headers.get("x-request-not-started") !== "1" ||
    after === null
  )
    return response;
  const wait = busyWaitMs(after);
  if (Date.now() + wait + MIN_QUERY_MS > deadline) return response;
  response.body?.cancel().catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, wait));
  return send(Math.max(deadline - Date.now(), 1));
};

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

const DELIVERY_VERSION = 1;

/** What a sender has to do next with the order it asked about. */
export type DeliveryStep =
  | {
      state: "next";
      id: string;
      part: number;
      total: number;
      attempt: string;
      text: string;
    }
  | { state: "done"; posts: number }
  | { state: "uncertain"; part: number; attempt: string }
  | { state: "paused" | "busy" | "none" };

export type DeliveryClaim = {
  owner: string;
  parts?: RenderedOrderPost[];
  repost?: boolean;
  resolve?: PartDecision;
};

/** An operator's answer about one attempt to send a part: its message ID, or null when it is not in the channel. */
export type PartDecision = {
  part: number;
  attempt: string;
  messageId: number | null;
};

export type PartOutcome =
  | { owner: string; outcome: "not-sent" }
  | {
      owner: string;
      id: string;
      part: number;
      outcome: "sent" | "unknown";
      messageId?: number;
      more: boolean;
    };

export type NotificationClaim = {
  notified: boolean;
  /** Null when the CMS does not know the delivery protocol. */
  delivery: DeliveryStep | null;
};

export class StrapiHttpError extends Error {
  constructor(
    readonly status: number,
    action: string,
    readonly code?: string
  ) {
    super(`Strapi answered ${status} to ${action}${code ? ` (${code})` : ""}`);
    this.name = "StrapiHttpError";
  }
}

const errorCode = async (response: Response): Promise<string | undefined> => {
  const body = await response.json().catch((error) => {
    if (error instanceof SyntaxError) return null;
    throw error;
  });
  const code = body?.error?.details?.code;
  return code === "PARTS_INVALID" ||
    code === "DELIVERY_CONFLICT" ||
    code === "ORDER_NOT_FOUND"
    ? code
    : undefined;
};

const isText = (value: unknown) => typeof value === "string" && value !== "";
const isCount = (value: unknown) =>
  Number.isSafeInteger(value) && Number(value) > 0;
const isAttempt = (value: unknown) =>
  typeof value === "string" && /^[a-f0-9]{24}$/.test(value);

const readStep = (step: any): DeliveryStep => {
  const known =
    step?.state === "next"
      ? isText(step.id) &&
        isAttempt(step.attempt) &&
        isText(step.text) &&
        [step.part, step.total].every(isCount)
      : step?.state === "uncertain"
        ? isCount(step.part) && isAttempt(step.attempt)
        : ["done", "paused", "busy", "none"].includes(step?.state);
  if (!known) throw new Error("Strapi gave an unknown answer to a delivery");
  return step;
};

// An older CMS marks the order as notified on any call to "mark-notified", so outcomes go here as well.
const callDelivery = async (
  orderId: string,
  delivery: DeliveryClaim | PartOutcome,
  timeoutMs: number
) => {
  const action = "claim-notification";
  const response = await strapiFetch(
    `/api/orders/${encodeURIComponent(orderId)}/${action}`,
    {
      method: "POST",
      body: JSON.stringify({
        delivery: { version: DELIVERY_VERSION, ...delivery }
      })
    },
    timeoutMs
  );
  if (!response.ok) {
    throw new StrapiHttpError(
      response.status,
      action,
      await errorCode(response)
    );
  }
  const body = await response.json().catch((error) => {
    if (!(error instanceof SyntaxError)) throw error;
    // The error quotes the answer, and that can be the text of a post.
    throw new Error("Strapi answered a delivery with invalid JSON");
  });
  return body?.data;
};

export const claimOrderNotification = async (
  orderId: string,
  claim: DeliveryClaim,
  timeoutMs = 2000
): Promise<NotificationClaim> => {
  try {
    const data = await callDelivery(orderId, claim, timeoutMs);
    return {
      notified: data?.notified === true,
      delivery: data?.delivery == null ? null : readStep(data.delivery)
    };
  } catch (error) {
    if (
      error instanceof StrapiHttpError &&
      error.status === 404 &&
      error.code === "ORDER_NOT_FOUND"
    ) {
      return { notified: false, delivery: { state: "none" } };
    }
    throw error;
  }
};

export const recordOrderPart = async (
  orderId: string,
  outcome: PartOutcome,
  timeoutMs = 2000
): Promise<DeliveryStep> =>
  readStep((await callDelivery(orderId, outcome, timeoutMs))?.delivery);
