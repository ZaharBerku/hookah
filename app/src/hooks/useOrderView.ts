import { useCallback, useEffect, useRef, useState } from "react";

import { subscribeAccountChange } from "@/lib/accountChanges";
import { requestOrder } from "@/lib/orderClient";
import type { OrderFilter, OrderList, OrderView } from "@/lib/orderView";
import { claimSettledPurchase } from "@/lib/purchaseClaim";

type Reading = OrderView | OrderList;
type State<T> = {
  key: string;
  data?: T;
  checkedAt?: number;
  loading: boolean;
  error?: "denied" | "failed";
};

function versionOf(order: Reading) {
  if (!("ref" in order)) return;
  const {
    active,
    revision,
    contentRevision,
    updatedAt,
    trackingVersion,
    trackingCheckedAt
  } = order;
  return {
    active,
    revision,
    contentRevision,
    updatedAt,
    trackingVersion,
    trackingCheckedAt
  };
}

function older(previous: ReturnType<typeof versionOf>, next: Reading) {
  if (!previous || !("ref" in next)) return false;
  if (
    (next.revision ?? 0) < (previous.revision ?? 0) ||
    (next.contentRevision ?? 0) < (previous.contentRevision ?? 0)
  )
    return true;
  if (
    next.revision !== previous.revision ||
    next.updatedAt !== previous.updatedAt
  )
    return Boolean(
      previous.updatedAt &&
        next.updatedAt &&
        next.updatedAt < previous.updatedAt
    );
  if (next.trackingVersion !== previous.trackingVersion)
    return next.trackingVersion < previous.trackingVersion;
  return Boolean(
    previous.trackingCheckedAt &&
      next.trackingCheckedAt &&
      next.trackingCheckedAt < previous.trackingCheckedAt
  );
}

function useOrderRead<T extends Reading>(input: object | null) {
  const key = JSON.stringify(input);
  const [state, setState] = useState<State<T>>({ key, loading: true });
  const controls = useRef<{ read: () => void; deny: () => void } | null>(null);
  const reload = useCallback(() => controls.current?.read(), []);
  const deny = useCallback(() => controls.current?.deny(), []);

  useEffect(() => {
    const query = JSON.parse(key);
    let current: State<T> = { key, loading: true };
    let version: ReturnType<typeof versionOf>;
    let pending: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function show(next: State<T>) {
      current = next;
      setState(next);
    }
    function clear(denied = false) {
      pending?.abort();
      pending = undefined;
      clearTimeout(timer);
      if (denied) version = undefined;
      show({
        key,
        loading: !denied,
        checkedAt: version ? current.checkedAt : undefined,
        error: denied ? "denied" : undefined
      });
    }
    async function read() {
      if (!query || pending || document.visibilityState === "hidden") return;
      clearTimeout(timer);
      const request = new AbortController();
      pending = request;
      show({ ...current, loading: true });
      const result = await requestOrder<T>("query", query, request.signal);
      if (!result || request.signal.aborted) return;
      pending = undefined;
      if ("error" in result) {
        if (result.error !== "failed") return clear(true);
        show({ ...current, loading: false, error: "failed" });
      } else if ("ref" in result.data && query.ref !== result.data.ref) {
        return clear(true);
      } else if (older(version, result.data)) {
        show({ ...current, loading: false, error: "failed" });
      } else {
        version = versionOf(result.data);
        const { data } = result;
        show({ key, loading: false, data, checkedAt: Date.now() });
        if (query.kind === "detail" && "ref" in data && data.settledPurchase) {
          void claimSettledPurchase(
            data.ref,
            data.settledPurchase,
            () => current.data === data && controls.current?.read === read
          ).catch(() => {});
        }
      }
      if (version?.active) timer = setTimeout(read, 60_000);
    }
    function returnToPage() {
      if (document.visibilityState === "hidden") return clear();
      if (pending && !current.data) return;
      clear();
      void read();
    }
    controls.current = { read, deny: () => clear(true) };
    show(current);
    if (!query) return;
    const stop = subscribeAccountChange((event) => {
      clear(event === "logout" || event === "login");
      if (event === "refresh" || (!query.ref && event !== "hide")) void read();
    });
    document.addEventListener("visibilitychange", returnToPage);
    window.addEventListener("focus", returnToPage);
    void read();
    return () => {
      controls.current = null;
      clearTimeout(timer);
      pending?.abort();
      stop();
      document.removeEventListener("visibilitychange", returnToPage);
      window.removeEventListener("focus", returnToPage);
    };
  }, [key]);
  return {
    ...(state.key === key ? state : ({ key, loading: true } as State<T>)),
    reload,
    deny
  };
}

export const useOrderView = (ref: string, sessionVersion?: string) =>
  useOrderRead<OrderView>({ kind: "detail", ref, sessionVersion });

export const useOrderList = (
  input: {
    kind: "overview" | "list";
    sessionVersion?: string;
    filter?: OrderFilter;
    cursor?: string;
    limit?: number;
  } | null
) => useOrderRead<OrderList>(input);
