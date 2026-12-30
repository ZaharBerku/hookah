import type { StrapiGraphqlResponse } from "@/lib/strapi";

const NETWORK_CODES = new Set([
  "EAI_AGAIN",
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "ENOTFOUND",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET"
]);
const FAILURE_NAMES = new Set([
  "AbortError",
  "SyntaxError",
  "TimeoutError",
  "TypeError"
]);
const GRAPHQL_CODES = new Set([
  "BAD_USER_INPUT",
  "FORBIDDEN",
  "GRAPHQL_VALIDATION_FAILED",
  "INTERNAL_SERVER_ERROR",
  "UNAUTHENTICATED"
]);

export const isOrderId = (id: unknown) =>
  (typeof id === "number" ||
    (typeof id === "string" && /^[1-9]\d*$/.test(id))) &&
  Number.isSafeInteger(Number(id)) &&
  Number(id) > 0;

export const statusOf = (error: unknown) => {
  const status = (error as { status?: unknown } | null)?.status;
  return typeof status === "number" &&
    Number.isInteger(status) &&
    status >= 100 &&
    status <= 599
    ? status
    : 0;
};

export const networkCode = (error: unknown) => {
  const nested = (error as { cause?: { code?: string } } | null)?.cause?.code;
  return nested && NETWORK_CODES.has(nested) ? nested : undefined;
};

// Upstream errors, including names, codes and nested causes, can quote the order.
export const describeFailure = (error: unknown): string => {
  const status = statusOf(error);
  if (status) return `HTTP ${status}`;
  const { name, code } = Object(error) as { name?: string; code?: string };
  if (
    code &&
    (NETWORK_CODES.has(code) || code === "NOT_CONFIGURED" || code === "TIMEOUT")
  )
    return code;
  const nested = networkCode(error);
  if (nested) return nested;
  return name && FAILURE_NAMES.has(name) ? name : "unknown error";
};

export const describeAnswer = (
  { data, errors }: StrapiGraphqlResponse,
  ...lists: string[]
) => ({
  codes: (errors ?? []).map(({ extensions }) => {
    const code = extensions?.code;
    return code && GRAPHQL_CODES.has(code) ? code : "UNKNOWN";
  }),
  ...Object.fromEntries(
    lists.map((list) => [list, Array.isArray(data?.[list]?.data)])
  )
});
