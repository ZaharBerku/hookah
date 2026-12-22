"use client";

import debounce from "debounce";
import { useEffect, useMemo, useState } from "react";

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

  const requests = useMemo(
    () => {
      const calls = { latest: 0 };
      const send = debounce(async (query: any, id: number) => {
        setIsLoading(true);
        try {
          const data = await asyncFunction({ ...initialQuery, ...query });
          if (id !== calls.latest) return;
          setData(data);
          setError(null);
        } catch (err) {
          if (id === calls.latest) setError(err as Error);
        } finally {
          if (id === calls.latest) {
            setIsLoading(false);
            setIsPending(false);
          }
        }
      }, 700);
      return {
        fetch: (query: any) => {
          setIsPending(true);
          send(query, ++calls.latest);
        },
        cancel: () => {
          calls.latest += 1;
          send.clear();
          setIsLoading(false);
          setIsPending(false);
        },
        clear: () => send.clear()
      };
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );

  useEffect(() => () => requests.clear(), [requests]);

  return {
    data,
    isLoading,
    isPending,
    error,
    fetch: requests.fetch,
    cancel: requests.cancel
  };
};
export { useAsyncList };
