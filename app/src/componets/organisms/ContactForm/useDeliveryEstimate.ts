"use client";

import { useEffect, useRef, useState } from "react";

import type { DeliveryType } from "@/lib/delivery";
import type { DeliveryRange } from "@/lib/deliveryEstimate";

type FetchRange = (
  cityRef: string,
  type: DeliveryType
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
  const fetcher = useRef(fetchRange);
  fetcher.current = fetchRange;

  useEffect(() => {
    if (!cityRef) return;
    let current = true;
    fetcher
      .current(cityRef, type)
      .then((range) => {
        if (current) setLoaded({ key: keyOf(cityRef, type), range });
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [cityRef, type]);

  return cityRef && loaded?.key === keyOf(cityRef, type) ? loaded.range : null;
};

export { useDeliveryEstimate };
