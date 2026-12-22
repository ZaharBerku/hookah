"use client";

import debounce from "debounce";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

interface AsyncListOptions<T> {
  initialQuery?: any;
  asyncFunction: (query: any) => any;
}

interface AsyncListReturn<T> {
  data: T[];
  isLoading: boolean;
  isPending: boolean;
  error: Error | null;
  fetch: (query: any) => void;
  cancel: () => void;
}

const useAsyncList = <T,>({
  initialQuery = {},
  asyncFunction
}: AsyncListOptions<T>): AsyncListReturn<T> => {
  const [data, setData] = useState<T[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const latest = useRef(0);

  const debouncedFetch = useMemo(
    () =>
      debounce(async (query: any, id: number) => {
        setIsLoading(true);
        try {
          const data = await asyncFunction({ ...initialQuery, ...query });
          if (id !== latest.current) return;
          setData(data);
          setError(null);
        } catch (err) {
          if (id === latest.current) setError(err as Error);
        } finally {
          if (id === latest.current) {
            setIsLoading(false);
            setIsPending(false);
          }
        }
      }, 700),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useEffect(() => () => debouncedFetch.clear(), [debouncedFetch]);

  // debounce throws when one pending call is reached through different `this` values,
  // and callers invoke `list.fetch()` on a new object every render.
  const fetch = useCallback(
    (query: any) => {
      setIsPending(true);
      debouncedFetch(query, ++latest.current);
    },
    [debouncedFetch]
  );

  const cancel = useCallback(() => {
    latest.current += 1;
    debouncedFetch.clear();
    setIsLoading(false);
    setIsPending(false);
  }, [debouncedFetch]);

  return {
    data,
    isLoading,
    isPending,
    error,
    fetch,
    cancel
  };
};
export { useAsyncList };
