"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { BRANCH_MAP_SDK, type MapDivision } from "@/lib/branchMap";

export type BranchMapStatus = "idle" | "loading" | "ready" | "error";

export const BRANCH_MAP_READY_TIMEOUT = 15000;

export interface BranchMapCity {
  key: string;
  name: string;
  fromMap: boolean;
}

interface BranchMapWidget {
  show: () => void;
  hide: () => void;
  destroy: () => void;
  updateParams: (params: { city?: string | null }) => void;
}

interface BranchMapSdk {
  NovaPostWidget: new (config: Record<string, unknown>) => BranchMapWidget;
}

interface BranchMapOptions {
  enabled: boolean;
  city: BranchMapCity | null;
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
      clearTimeout(timer);
      script.remove();
      sdk = null;
      reject(new Error("Branch map failed to load"));
    };
    const timer = setTimeout(fail, BRANCH_MAP_READY_TIMEOUT);
    script.src = BRANCH_MAP_SDK;
    script.async = true;
    script.onload = () => {
      clearTimeout(timer);
      const loaded = readSdk();
      if (loaded?.NovaPostWidget) resolve(loaded);
      else fail();
    };
    script.onerror = fail;
    document.head.appendChild(script);
  });
  return sdk;
};

const useBranchMap = (options: BranchMapOptions) => {
  const [status, setStatus] = useState<BranchMapStatus>("idle");
  const widget = useRef<BranchMapWidget | null>(null);
  const loading = useRef(false);
  const attempt = useRef(0);
  const mounted = useRef(true);
  const ready = useRef(false);
  const readyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const shownCity = useRef<string | null>(null);
  const latest = useRef(options);

  useEffect(() => {
    latest.current = options;
  });

  const { enabled } = options;
  const [wasEnabled, setWasEnabled] = useState(enabled);
  if (wasEnabled !== enabled) {
    setWasEnabled(enabled);
    if (!enabled) setStatus("idle");
  }
  const cityKey = options.city?.key ?? null;
  const cityName = options.city?.name ?? null;
  const fromMap = options.city?.fromMap ?? false;

  const stopWaiting = useCallback(() => {
    if (readyTimer.current) clearTimeout(readyTimer.current);
    readyTimer.current = null;
  }, []);

  const discard = useCallback(() => {
    attempt.current += 1;
    loading.current = false;
    stopWaiting();
    widget.current?.hide();
    widget.current?.destroy();
    widget.current = null;
    shownCity.current = null;
  }, [stopWaiting]);

  const fail = useCallback(() => {
    discard();
    if (!mounted.current) return;
    setStatus("error");
    latest.current.onClose();
  }, [discard]);

  const present = useCallback(() => {
    const current = widget.current;
    if (!current) return;
    try {
      current.show();
    } catch {
      if (widget.current === current) fail();
      return;
    }
    if (widget.current !== current) return;
    setStatus("ready");
    if (ready.current || readyTimer.current) return;
    readyTimer.current = setTimeout(fail, BRANCH_MAP_READY_TIMEOUT);
  }, [fail]);

  useEffect(() => {
    if (!cityKey || !cityName) return;
    if (fromMap) {
      shownCity.current = cityKey;
      return;
    }
    if (!widget.current || shownCity.current === cityKey) return;
    widget.current.updateParams({ city: cityName });
    shownCity.current = cityKey;
  }, [cityKey, cityName, fromMap]);

  useEffect(() => {
    if (enabled) return;
    loading.current = false;
    if (ready.current) widget.current?.hide();
    else discard();
  }, [enabled, discard]);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      discard();
    };
  }, [discard]);

  const open = useCallback(async () => {
    if (!latest.current.enabled) return;
    if (widget.current) {
      present();
      return;
    }
    if (loading.current) return;
    const started = ++attempt.current;
    loading.current = true;
    setStatus("loading");
    try {
      const { NovaPostWidget } = await loadSdk();
      if (!mounted.current || started !== attempt.current) return;
      const city = latest.current.city;
      ready.current = false;
      const active = () => mounted.current && started === attempt.current;
      const container = document.createElement("div");
      container.className = "ph-no-capture";
      const created = new NovaPostWidget({
        container,
        variant: "widget",
        viewMode: "popup",
        country: "UA",
        locale: "uk",
        theme: "light",
        ...(city && { city: city.name }),
        onReady: () => {
          if (!active()) return;
          ready.current = true;
          stopWaiting();
        },
        onSelect: (division: MapDivision) => {
          if (!active() || !latest.current.enabled) return;
          shownCity.current = null;
          latest.current.onSelect(division);
        },
        onClear: () => {
          if (active() && latest.current.enabled) latest.current.onClear();
        },
        onClose: () => {
          if (!active()) return;
          stopWaiting();
          latest.current.onClose();
        },
        onError: () => {
          if (active()) fail();
        }
      });
      if (!active()) {
        created.destroy();
        return;
      }
      widget.current = created;
      shownCity.current = city?.key ?? null;
      present();
    } catch {
      if (mounted.current && started === attempt.current) setStatus("error");
    } finally {
      if (started === attempt.current) loading.current = false;
    }
  }, [fail, present, stopWaiting]);

  const cancel = useCallback(() => {
    if (!loading.current) return;
    attempt.current += 1;
    loading.current = false;
    setStatus("idle");
  }, []);

  return { status, open, cancel };
};

export { useBranchMap };
