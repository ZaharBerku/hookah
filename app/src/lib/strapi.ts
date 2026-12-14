import type { DocumentNode } from "graphql";
import { print } from "graphql";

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

export const strapiGraphql = async <T = any>(
  query: DocumentNode,
  variables: Record<string, unknown>,
  timeoutMs = 3000
): Promise<StrapiGraphqlResponse<T>> => {
  const response = await strapiFetch(
    "/graphql",
    {
      method: "POST",
      body: JSON.stringify({ query: print(query), variables })
    },
    timeoutMs
  );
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
