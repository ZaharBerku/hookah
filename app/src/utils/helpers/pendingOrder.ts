import type { PromoItem } from "@/lib/promoQuote";

import { createIdempotencyKey } from "./createIdempotencyKey";

const STORAGE_KEY = "pendingOrderKey";

function withStorage<T>(action: () => T, fallback: T): T {
  try {
    return action();
  } catch {
    return fallback;
  }
}

export type OrderIdentity = {
  items: PromoItem[];
  promocode?: string;
  promoQuoteId?: string;
};

export type PendingOrder = { key: string; identity?: OrderIdentity };

const orderIdentity = (value?: OrderIdentity): OrderIdentity | undefined => {
  if (!Array.isArray(value?.items)) return;
  return {
    items: value.items.map((item) => ({
      compositeId: item?.compositeId,
      quantity: item?.quantity
    })),
    promocode: value.promocode,
    promoQuoteId: value.promoQuoteId
  };
};

export const readPendingOrder = (): PendingOrder | null =>
  withStorage<PendingOrder | null>(() => {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const { key, identity } = JSON.parse(raw);
    if (typeof key === "string")
      return { key, identity: orderIdentity(identity) };
    window.sessionStorage.removeItem(STORAGE_KEY);
    return null;
  }, null);

export const readPendingOrderKey = () => readPendingOrder()?.key ?? null;

export const savePendingOrderKey = (key: string, identity?: OrderIdentity) =>
  withStorage(
    () =>
      window.sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ key, identity: orderIdentity(identity) })
      ),
    undefined
  );

export const clearPendingOrderKey = () =>
  withStorage(() => window.sessionStorage.removeItem(STORAGE_KEY), undefined);

export const prepareOrderAttempt = async ({
  current,
  checkStock,
  createKey = createIdempotencyKey
}: {
  current: string | null;
  checkStock: () => Promise<boolean>;
  createKey?: () => string;
}): Promise<string | null> => {
  const pending = current ?? readPendingOrderKey();
  if (pending === null && !(await checkStock())) return null;
  const key = pending ?? createKey();
  if (readPendingOrderKey() !== key) savePendingOrderKey(key);
  return key;
};
