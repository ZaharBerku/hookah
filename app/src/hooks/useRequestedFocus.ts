import { useRef } from "react";

export function useRequestedFocus() {
  const next = useRef<string | null>(null);
  return {
    request: (name: string) => {
      next.current = name;
    },
    target: (name: string) => (element: HTMLElement | null) => {
      if (!element || next.current !== name) return;
      next.current = null;
      element.focus({ preventScroll: true });
      element.scrollIntoView({ block: "nearest" });
    }
  };
}
