import { tryBrowser } from "@/lib/analyticsStartup";
import { createIdempotencyKey } from "@/utils/helpers/createIdempotencyKey";

const prefix = "hookah.purchase.pending.";
const attempts = new WeakMap<Window, Map<string, string>>();

export function purchaseAttempt(purchaseId: string, claimed: boolean) {
  const page = window;
  const key = prefix + purchaseId;
  const pending = attempts.get(page) ?? new Map<string, string>();
  const retry =
    pending.get(key) ?? tryBrowser(() => page.sessionStorage.getItem(key));
  if (claimed && !retry) return;
  const actionId = retry ?? createIdempotencyKey();
  attempts.set(page, pending);
  pending.set(key, actionId);
  tryBrowser(() => page.sessionStorage.setItem(key, actionId));
  return {
    actionId,
    finish() {
      if (attempts.get(page)?.get(key) !== actionId) return;
      pending.delete(key);
      tryBrowser(() => page.sessionStorage.removeItem(key));
    }
  };
}

export function clearPurchaseAttempts(page: Window) {
  attempts.delete(page);
  tryBrowser(() => {
    const storage = page.sessionStorage;
    for (let i = storage.length - 1; i >= 0; i--) {
      const key = storage.key(i);
      if (key?.startsWith(prefix)) storage.removeItem(key);
    }
  });
}
