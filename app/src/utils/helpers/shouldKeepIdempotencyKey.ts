import { RESERVATION_WINDOW_MS } from "./stock";

const DEFINITIVE_STATUSES = [400, 409, 422];
const RESOLVED_ORDERS = [
  "ORDER_CANCELLED",
  "ORDER_COMPLETED",
  "ORDER_ALREADY_ACCEPTED",
  "ORDER_FAILED",
  "IDEMPOTENCY_CONFLICT"
];

export const isCreateRefusal = (status: number, error?: string) =>
  (status === 409 &&
    (error === "PROMOCODE_CHANGED" || error === "OUT_OF_STOCK")) ||
  (status === 422 && error === "PROMOCODE_INVALID") ||
  (status === 400 && error === "INVALID_ORDER");

export const isOrderBlocked = (status: number, error?: string) =>
  (status === 429 && (error === "RATE_LIMITED" || error === "ORDER_LIMIT")) ||
  (status === 503 && (error === "ORDERS_PAUSED" || error === "STOCK_BUSY"));

export const shouldKeepIdempotencyKey = (
  status: number,
  error?: string,
  ageAtLookupMs = 0,
  recovering = false
) => {
  if (status >= 200 && status < 300) return false;
  if (
    error &&
    [
      "ORDER_IN_PROGRESS",
      "ORDERS_PAUSED",
      "SESSION_CHANGED",
      "ATTEMPT_CHANGED",
      "ORDER_ACCESS",
      "COOKIES_REQUIRED"
    ].includes(error)
  )
    return true;
  if (status === 409 && error === "ORDER_NOT_FOUND")
    return ageAtLookupMs <= RESERVATION_WINDOW_MS;
  if (recovering)
    return status !== 409 || !RESOLVED_ORDERS.includes(error ?? "");
  return !DEFINITIVE_STATUSES.includes(status);
};
