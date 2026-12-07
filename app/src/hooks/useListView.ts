"use client";

import { useSyncExternalStore } from "react";

import {
  LIST_VIEW_EVENT,
  type ListView,
  currentListView
} from "@/lib/listView";

const subscribe = (onChange: () => void) => {
  window.addEventListener(LIST_VIEW_EVENT, onChange);
  return () => window.removeEventListener(LIST_VIEW_EVENT, onChange);
};

export const useListView = (): ListView =>
  useSyncExternalStore(subscribe, currentListView, () => "grid");
