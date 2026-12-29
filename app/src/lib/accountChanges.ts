import type { Dispatch } from "react";
import { flushSync } from "react-dom";

export type AccountChange = "login" | "logout" | "refresh" | "hide";
type Page = Window & typeof globalThis;
type Listener = Dispatch<AccountChange>;

const channel = "customer-session-change";
const pages = new WeakMap<Page, ReturnType<typeof observe>>();

/** Drops private requests and screens in this tab only. */
export const applyAccountChange = (
  change: AccountChange,
  page: Page = window
) => pages.get(page)?.listeners.forEach((listener) => listener(change));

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
  change: AccountChange,
  page: Page = window
) {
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
  applyAccountChange(change, page);
}

export function subscribeAccountChange(
  listener: Listener,
  page: Page = window
) {
  const subscription = pages.get(page) ?? observe(page);
  pages.set(page, subscription);
  subscription.listeners.add(listener);
  return () => {
    subscription.listeners.delete(listener);
    if (!subscription.listeners.size) subscription.dispose();
  };
}
