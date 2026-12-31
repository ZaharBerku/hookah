"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { OptionsType } from "@/utils/types";

export interface WarehouseQuery {
  settlementRef: string;
  search: string;
}

export type WarehouseStatus = "idle" | "loading" | "ready" | "error";

interface WarehouseState {
  status: WarehouseStatus;
  options: OptionsType[];
  query: WarehouseQuery | null;
}

const IDLE: WarehouseState = { status: "idle", options: [], query: null };
export const WAREHOUSE_SEARCH_DELAY = 400;

const useWarehouses = (
  fetchWarehouses: (
    query: WarehouseQuery,
    signal: AbortSignal
  ) => Promise<OptionsType[]>
) => {
  const [state, setState] = useState<WarehouseState>(IDLE);
  const latest = useRef(0);
  const pending = useRef<AbortController | null>(null);
  const timeout = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastQuery = useRef<WarehouseQuery | null>(null);
  const fetcher = useRef(fetchWarehouses);
  useEffect(() => {
    fetcher.current = fetchWarehouses;
  }, [fetchWarehouses]);

  const run = useCallback(async (query: WarehouseQuery, id: number) => {
    try {
      pending.current = new AbortController();
      const options = await fetcher.current(query, pending.current.signal);
      if (id === latest.current) setState({ status: "ready", options, query });
    } catch {
      if (id === latest.current) {
        setState({ status: "error", options: [], query });
      }
    }
  }, []);

  const cancel = useCallback(() => {
    pending.current?.abort();
    if (timeout.current !== null) clearTimeout(timeout.current);
    timeout.current = null;
  }, []);

  useEffect(
    () => () => {
      latest.current += 1;
      cancel();
    },
    [cancel]
  );

  const load = useCallback(
    (settlementRef: string, search = "") => {
      const query = { settlementRef, search: search.trim() };
      const id = ++latest.current;
      lastQuery.current = query;
      cancel();
      setState((previous) => ({
        status: "loading",
        options: previous.options,
        query
      }));
      if (query.search)
        timeout.current = setTimeout(
          () => void run(query, id),
          WAREHOUSE_SEARCH_DELAY
        );
      else void run(query, id);
    },
    [run, cancel]
  );

  const reset = useCallback(() => {
    latest.current += 1;
    lastQuery.current = null;
    cancel();
    setState(IDLE);
  }, [cancel]);

  const retry = useCallback(() => {
    const query = lastQuery.current;
    if (query) load(query.settlementRef, query.search);
  }, [load]);

  return { ...state, load, reset, retry };
};

export { useWarehouses };
