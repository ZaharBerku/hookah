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

export type PendingOrder = {
  key: string;
  identity?: OrderIdentity;
  startedAt?: number;
  replayOnly?: boolean;
};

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

const pendingOrder = ({
  key,
  identity,
  startedAt,
  replayOnly
}: PendingOrder): PendingOrder => ({
  key,
  identity: orderIdentity(identity),
  ...(typeof startedAt === "number" &&
    Number.isSafeInteger(startedAt) &&
    startedAt >= 0 && { startedAt }),
  ...(replayOnly === true && { replayOnly })
});

export const readPendingOrder = (): PendingOrder | null =>
  withStorage<PendingOrder | null>(() => {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw);
    if (typeof value?.key === "string") return pendingOrder(value);
    window.sessionStorage.removeItem(STORAGE_KEY);
    return null;
  }, null);

export const readPendingOrderKey = () => readPendingOrder()?.key ?? null;

export const savePendingOrder = (attempt: PendingOrder) =>
  withStorage(
    () =>
      window.sessionStorage.setItem(
        STORAGE_KEY,
        JSON.stringify(pendingOrder(attempt))
      ),
    undefined
  );

export const savePendingOrderKey = (key: string, identity?: OrderIdentity) =>
  savePendingOrder({ key, identity });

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
