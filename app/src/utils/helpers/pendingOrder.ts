import { createIdempotencyKey } from "./createIdempotencyKey";

const STORAGE_KEY = "pendingOrderKey";

function withStorage<T>(action: () => T, fallback: T): T {
  try {
    return action();
  } catch {
    return fallback;
  }
}

export const readPendingOrderKey = (): string | null =>
  withStorage<string | null>(() => {
    const raw = window.sessionStorage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const { key } = JSON.parse(raw);
    if (typeof key === "string") return key;
    window.sessionStorage.removeItem(STORAGE_KEY);
    return null;
  }, null);

export const savePendingOrderKey = (key: string) =>
  withStorage(
    () => window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify({ key })),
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
  createKey?: () => string | Promise<string | null>;
}): Promise<string | null> => {
  const pending = current ?? readPendingOrderKey();
  if (pending === null && !(await checkStock())) return null;
  const key = pending ?? (await createKey());
  if (!key) return null;
  savePendingOrderKey(key);
  return key;
};
