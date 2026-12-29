export const MAX_ITEM_QUANTITY = 20;
export const MAX_ORDER_ITEMS = 20;
export const RESERVATION_WINDOW_MS = 2 * 60_000;

export const isInStock = (numberOf?: number | string | null) =>
  Number(numberOf) > 0;

export const getAvailableQuantity = (numberOf?: number | string | null) =>
  isInStock(numberOf) ? Math.floor(Number(numberOf)) : 0;
