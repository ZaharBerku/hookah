import { RESERVATION_WINDOW_MS } from "./stock";

const DEFINITIVE_STATUSES = [400, 409, 422];

export const shouldKeepIdempotencyKey = (
  status: number,
  error?: string,
  ageAtLookupMs = 0
) => {
  if (status >= 200 && status < 300) return false;
  if (status === 409 && error === "ORDER_NOT_FOUND")
    return ageAtLookupMs <= RESERVATION_WINDOW_MS;
  if (error === "ORDER_IN_PROGRESS" || error === "ORDERS_PAUSED") return true;
  return !DEFINITIVE_STATUSES.includes(status);
};
