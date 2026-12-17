"use client";

import debounce from "debounce";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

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
  fetchWarehouses: (query: WarehouseQuery) => Promise<OptionsType[]>
) => {
  const [state, setState] = useState<WarehouseState>(IDLE);
  const latest = useRef(0);
  const lastQuery = useRef<WarehouseQuery | null>(null);
  const fetcher = useRef(fetchWarehouses);
  fetcher.current = fetchWarehouses;

  const run = useCallback(async (query: WarehouseQuery, id: number) => {
    try {
      const options = await fetcher.current(query);
      if (id === latest.current) setState({ status: "ready", options, query });
    } catch {
      if (id === latest.current) {
        setState({ status: "error", options: [], query });
      }
    }
  }, []);

  const runLater = useMemo(() => debounce(run, WAREHOUSE_SEARCH_DELAY), [run]);

  useEffect(
    () => () => {
      latest.current += 1;
      runLater.clear();
    },
    [runLater]
  );

  const load = useCallback(
    (settlementRef: string, search = "") => {
      const query = { settlementRef, search: search.trim() };
      const id = ++latest.current;
      lastQuery.current = query;
      runLater.clear();
      setState((previous) => ({
        status: "loading",
        options: previous.options,
        query
      }));
      if (query.search) runLater(query, id);
      else void run(query, id);
    },
    [run, runLater]
  );

  const reset = useCallback(() => {
    latest.current += 1;
    lastQuery.current = null;
    runLater.clear();
    setState(IDLE);
  }, [runLater]);

  const retry = useCallback(() => {
    const query = lastQuery.current;
    if (query) load(query.settlementRef, query.search);
  }, [load]);

  return { ...state, load, reset, retry };
};

export { useWarehouses };
