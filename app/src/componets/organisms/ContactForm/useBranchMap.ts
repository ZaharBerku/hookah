"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { BRANCH_MAP_SDK, type MapDivision, sameCity } from "@/lib/branchMap";

export type BranchMapStatus = "idle" | "loading" | "ready" | "error";

interface BranchMapWidget {
  show: () => void;
  hide: () => void;
  destroy: () => void;
  updateParams: (params: { city?: string | null }) => void;
}

interface BranchMapSdk {
  NovaPostWidget: new (config: Record<string, unknown>) => BranchMapWidget;
}

interface BranchMapHandlers {
  onSelect: (division: MapDivision) => void;
  onClear: () => void;
  onClose: () => void;
}

let sdk: Promise<BranchMapSdk> | null = null;

const readSdk = () =>
  (window as unknown as { NovaPostWidget?: BranchMapSdk }).NovaPostWidget;

const loadSdk = () => {
  sdk ??= new Promise<BranchMapSdk>((resolve, reject) => {
    const script = document.createElement("script");
    const fail = () => {
      script.remove();
      sdk = null;
      reject(new Error("Branch map failed to load"));
    };
    script.src = BRANCH_MAP_SDK;
    script.async = true;
    script.onload = () => {
      const loaded = readSdk();
      if (loaded?.NovaPostWidget) resolve(loaded);
      else fail();
    };
    script.onerror = fail;
    document.head.appendChild(script);
  });
  return sdk;
};

const useBranchMap = (city: string | null, handlers: BranchMapHandlers) => {
  const [status, setStatus] = useState<BranchMapStatus>("idle");
  const widget = useRef<BranchMapWidget | null>(null);
  const loading = useRef(false);
  const mounted = useRef(true);
  const latest = useRef({ city, handlers });
  const pickedCity = useRef("");

  useEffect(() => {
    latest.current = { city, handlers };
  });

  useEffect(() => {
    if (!city || sameCity(city, pickedCity.current)) return;
    widget.current?.updateParams({ city });
  }, [city]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      widget.current?.destroy();
      widget.current = null;
    };
  }, []);

  const open = useCallback(async () => {
    if (widget.current) {
      setStatus("ready");
      widget.current.show();
      return;
    }
    if (loading.current) return;
    loading.current = true;
    setStatus("loading");
    try {
      const { NovaPostWidget } = await loadSdk();
      if (!mounted.current) return;
      widget.current = new NovaPostWidget({
        container: document.createElement("div"),
        variant: "widget",
        viewMode: "popup",
        country: "UA",
        locale: "uk",
        theme: "light",
        ...(latest.current.city && { city: latest.current.city }),
        onSelect: (division: MapDivision) => {
          pickedCity.current = division.addressParts?.city ?? "";
          latest.current.handlers.onSelect(division);
        },
        onClear: () => latest.current.handlers.onClear(),
        onClose: () => latest.current.handlers.onClose(),
        onError: () => {
          widget.current?.hide();
          setStatus("error");
        }
      });
      widget.current.show();
      setStatus("ready");
    } catch {
      if (mounted.current) setStatus("error");
    } finally {
      loading.current = false;
    }
  }, []);

  return { status, open };
};

export { useBranchMap };
