import type { PricingConsent } from "@/lib/customerQuote";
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
  consent?: PricingConsent;
  startedAt?: number;
  replayOnly?: boolean;
  refused?: boolean;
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
  replayOnly,
  refused
}: PendingOrder): PendingOrder =>
  key.startsWith("v2.")
    ? { key }
    : {
        key,
        identity: orderIdentity(identity),
        ...(typeof startedAt === "number" &&
          Number.isSafeInteger(startedAt) &&
          startedAt >= 0 && { startedAt }),
        ...(replayOnly === true && { replayOnly }),
        ...(refused === true && { refused })
      };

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

export const unresolvedOrder = (saved = readPendingOrder()) =>
  saved?.refused ? null : saved;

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
  current: string | PendingOrder | null;
  checkStock: () => Promise<boolean>;
  createKey?: () => string | Promise<string | null>;
}): Promise<string | null> => {
  const saved =
    typeof current === "string"
      ? { key: current }
      : current ?? readPendingOrder();
  if (!unresolvedOrder(saved) && !(await checkStock())) return null;
  const key = saved?.key ?? (await createKey());
  if (!key) return null;
  const stored = readPendingOrderKey();
  if (stored && stored !== key) return null;
  if (!stored) savePendingOrderKey(key);
  return key;
};
