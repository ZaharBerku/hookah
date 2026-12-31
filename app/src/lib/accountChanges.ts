import type { Dispatch } from "react";
import { flushSync } from "react-dom";

import { clearPurchaseAttempts } from "@/lib/purchaseAttempts";

export type AccountChange = "login" | "logout" | "refresh" | "hide";
type CheckoutChange = AccountChange | "guestLogout";
type Page = Window & typeof globalThis;
type Listener = Dispatch<CheckoutChange>;

// Only checkout in the initiating tab can keep an unauthenticated draft.
const sessionChange = (change: CheckoutChange) =>
  change === "guestLogout" ? "logout" : change;

const channel = "customer-session-change";
const pages = new WeakMap<Page, ReturnType<typeof observe>>();

/** Drops private requests and screens in this tab only. */
export const applyAccountChange = (
  change: CheckoutChange,
  page: Page = window
) => {
  if (change === "login" || sessionChange(change) === "logout")
    clearPurchaseAttempts(page);
  pages.get(page)?.listeners.forEach((listener) => listener(change));
};

function observe(page: Page) {
  const listeners = new Set<Listener>();
  // A page kept for the Back button is painted before its scripts can check the session.
  const hidden = () => flushSync(() => applyAccountChange("hide", page));
  const restored = (event: PageTransitionEvent) => {
    if (event.persisted) applyAccountChange("refresh", page);
  };
  const receive = (value: unknown) => {
    if (value === "logout" || value === "login" || value === "refresh")
      applyAccountChange(value, page);
  };
  const stored = (event: StorageEvent) => {
    if (event.key === channel) receive(event.newValue);
  };
  const receiver = page.BroadcastChannel && new page.BroadcastChannel(channel);
  if (receiver) receiver.onmessage = (event) => receive(event.data);
  else page.addEventListener("storage", stored);
  page.addEventListener("pagehide", hidden);
  page.addEventListener("pageshow", restored);
  return {
    listeners,
    receiver,
    dispose() {
      receiver?.close();
      page.removeEventListener("storage", stored);
      page.removeEventListener("pagehide", hidden);
      page.removeEventListener("pageshow", restored);
      pages.delete(page);
    }
  };
}

export function notifyAccountChange(
  event: CheckoutChange,
  page: Page = window
) {
  const change = sessionChange(event);
  const receiver = pages.get(page)?.receiver;
  if (page.BroadcastChannel) {
    const sender = receiver ?? new page.BroadcastChannel(channel);
    sender.postMessage(change);
    if (!receiver) sender.close();
  } else {
    try {
      page.localStorage.setItem(channel, change);
      page.localStorage.removeItem(channel);
    } catch {
      // Storage may be blocked by the browser.
    }
  }
  applyAccountChange(event, page);
}

export function subscribeAccountChange(
  listener: Dispatch<AccountChange>,
  page: Page = window
) {
  return subscribeCheckoutChange(
    (event) => listener(sessionChange(event)),
    page
  );
}

export function subscribeCheckoutChange(
  listener: Listener,
  page: Page = window
) {
  const subscription = pages.get(page) ?? observe(page);
  pages.set(page, subscription);
  subscription.listeners.add(listener);
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    subscription.listeners.delete(listener);
    if (!subscription.listeners.size) subscription.dispose();
  };
}
