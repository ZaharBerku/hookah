"use client";

import { useSyncExternalStore } from "react";

const createMenuStore = () => {
  let open = false;
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
      if (!listeners.size) open = false;
    };
  };
  const setOpen = (next: boolean) => {
    if (open === next) return;
    open = next;
    listeners.forEach((notify) => notify());
  };
  const getSnapshot = () => open;
  return function useMenuOpen() {
    return [
      useSyncExternalStore(subscribe, getSnapshot, () => false),
      setOpen
    ] as const;
  };
};

export const useCatalogOpen = createMenuStore();
export const useSidebarOpen = createMenuStore();
