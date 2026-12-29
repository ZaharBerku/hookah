"use client";

import { useEffect, useState } from "react";

import type { DeliveryType } from "@/lib/delivery";
import type { DeliveryRange } from "@/lib/deliveryEstimate";

type FetchRange = (
  cityRef: string,
  type: DeliveryType,
  signal: AbortSignal
) => Promise<DeliveryRange>;

const keyOf = (cityRef: string, type: DeliveryType) => `${cityRef}:${type}`;

const useDeliveryEstimate = (
  fetchRange: FetchRange,
  cityRef: string | null,
  type: DeliveryType
): DeliveryRange | null => {
  const [loaded, setLoaded] = useState<{
    key: string;
    range: DeliveryRange;
  } | null>(null);
  useEffect(() => {
    if (!cityRef) return;
    const controller = new AbortController();
    fetchRange(cityRef, type, controller.signal)
      .then((range) => {
        if (!controller.signal.aborted)
          setLoaded({ key: keyOf(cityRef, type), range });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoaded(null);
      });
    return () => {
      controller.abort();
      setLoaded(null);
    };
  }, [fetchRange, cityRef, type]);

  return cityRef && loaded?.key === keyOf(cityRef, type) ? loaded.range : null;
};

export { useDeliveryEstimate };
