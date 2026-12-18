import { RefObject, useEffect, useRef } from "react";

export const EDGE_ZONE = 24;
export const SWIPE_DISTANCE = 60;
const DIRECTION_LOCK = 10;

export type SwipeAxis = "x" | "y" | null;

export const swipeAxis = (dx: number, dy: number): SwipeAxis => {
  if (Math.max(Math.abs(dx), Math.abs(dy)) < DIRECTION_LOCK) return null;
  return Math.abs(dx) > Math.abs(dy) ? "x" : "y";
};

export const swipeResult = (open: boolean, dx: number) => {
  if (!open && dx >= SWIPE_DISTANCE) return "open" as const;
  if (open && dx <= -SWIPE_DISTANCE) return "close" as const;
  return null;
};

export const dragTransform = (open: boolean, dx: number) =>
  open
    ? `translateX(${Math.min(0, dx)}px)`
    : `translateX(calc(-100% + ${Math.max(0, dx)}px))`;

const otherModalOpen = (panel: HTMLElement) =>
  Array.from(document.querySelectorAll('[aria-modal="true"]')).some(
    (modal) => modal !== panel && modal.getClientRects().length > 0
  );

export const useSwipeMenu = (
  panel: RefObject<HTMLElement | null>,
  open: boolean,
  setOpen: (open: boolean) => void
) => {
  const openRef = useRef(open);
  openRef.current = open;

  useEffect(() => {
    const element = panel.current;
    if (!element) return;
    let start: { x: number; y: number } | null = null;
    let axis: SwipeAxis = null;
    let dx = 0;

    const reset = () => {
      element.style.transform = "";
      element.style.transition = "";
      start = null;
      axis = null;
      dx = 0;
    };

    const onStart = (event: TouchEvent) => {
      if (event.touches.length !== 1 || window.innerWidth >= 768) return;
      if (otherModalOpen(element)) return;
      const touch = event.touches[0];
      const fromEdge = !openRef.current && touch.clientX <= EDGE_ZONE;
      const onPanel = openRef.current && element.contains(event.target as Node);
      if (!fromEdge && !onPanel) return;
      start = { x: touch.clientX, y: touch.clientY };
    };

    const onMove = (event: TouchEvent) => {
      if (!start) return;
      const touch = event.touches[0];
      dx = touch.clientX - start.x;
      axis = axis ?? swipeAxis(dx, touch.clientY - start.y);
      if (axis === "y") return reset();
      if (axis !== "x") return;
      element.style.transition = "none";
      element.style.transform = dragTransform(openRef.current, dx);
    };

    const onEnd = () => {
      if (!start) return;
      const result = axis === "x" ? swipeResult(openRef.current, dx) : null;
      reset();
      if (result) setOpen(result === "open");
    };

    window.addEventListener("touchstart", onStart, { passive: true });
    window.addEventListener("touchmove", onMove, { passive: true });
    window.addEventListener("touchend", onEnd);
    window.addEventListener("touchcancel", reset);
    return () => {
      window.removeEventListener("touchstart", onStart);
      window.removeEventListener("touchmove", onMove);
      window.removeEventListener("touchend", onEnd);
      window.removeEventListener("touchcancel", reset);
    };
  }, [panel, setOpen]);
};
