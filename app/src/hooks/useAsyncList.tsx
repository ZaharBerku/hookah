"use client";

import debounce from "debounce";
import { useCallback, useEffect, useMemo, useState } from "react";

interface AsyncListOptions<T> {
  initialQuery?: any;
  asyncFunction: (query: any) => any;
}

interface AsyncListReturn<T> {
  data: T[];
  isLoading: boolean;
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
  const [error, setError] = useState<Error | null>(null);

  const debouncedFetch = useMemo(
    () =>
      debounce(async (query: any) => {
        setIsLoading(true);
        try {
          const data = await asyncFunction({ ...initialQuery, ...query });
          setData(data);
          setError(null);
        } catch (err) {
          setError(err as Error);
        } finally {
          setIsLoading(false);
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
      debouncedFetch(query);
    },
    [debouncedFetch]
  );

  const cancel = useCallback(() => debouncedFetch.clear(), [debouncedFetch]);

  return {
    data,
    isLoading,
    error,
    fetch,
    cancel
  };
};
export { useAsyncList };
