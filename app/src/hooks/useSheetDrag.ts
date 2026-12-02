import { RefObject, useEffect, useRef } from "react";

const MOBILE_QUERY = "(max-width: 767px)";
const START_THRESHOLD = 8;
const CLOSE_DISTANCE = 100;
const CLOSE_VELOCITY = 0.5;
const SETTLE_MS = 200;

const isScrolledInside = (target: EventTarget | null, sheet: HTMLElement) => {
  let element = target instanceof HTMLElement ? target : null;
  while (element) {
    if (element.scrollTop > 0) return true;
    if (element === sheet) return false;
    element = element.parentElement;
  }
  return false;
};

export const useSheetDrag = (
  ref: RefObject<HTMLElement>,
  open: boolean,
  enabled: boolean,
  onClose?: () => void
) => {
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const sheet = ref.current;
    if (!open || !enabled || !sheet) return;

    const mobile = window.matchMedia(MOBILE_QUERY);
    let tracking = false;
    let dragging = false;
    let startY = 0;
    let startTime = 0;
    let offset = 0;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;

    const settle = (transform: string) => {
      sheet.style.transition = `transform ${SETTLE_MS}ms ease-out`;
      sheet.style.transform = transform;
    };

    const handleStart = (event: TouchEvent) => {
      tracking =
        mobile.matches &&
        event.touches.length === 1 &&
        !isScrolledInside(event.target, sheet);
      dragging = false;
      offset = 0;
      startY = event.touches[0]?.clientY ?? 0;
      startTime = event.timeStamp;
    };

    const handleMove = (event: TouchEvent) => {
      if (!tracking) return;
      const delta = (event.touches[0]?.clientY ?? startY) - startY;
      if (!dragging) {
        if (delta > START_THRESHOLD) {
          dragging = true;
          sheet.style.transition = "none";
        } else if (delta < -START_THRESHOLD) {
          tracking = false;
        }
        return;
      }
      event.preventDefault();
      offset = Math.max(delta, 0);
      sheet.style.transform = `translateY(${offset}px)`;
    };

    const handleEnd = (event: TouchEvent) => {
      if (!dragging) {
        tracking = false;
        return;
      }
      const velocity = offset / Math.max(event.timeStamp - startTime, 1);
      tracking = false;
      dragging = false;
      if (offset > CLOSE_DISTANCE || velocity > CLOSE_VELOCITY) {
        settle("translateY(100%)");
        closeTimer = setTimeout(() => onCloseRef.current?.(), SETTLE_MS);
      } else {
        settle("translateY(0)");
      }
    };

    sheet.addEventListener("touchstart", handleStart, { passive: true });
    sheet.addEventListener("touchmove", handleMove, { passive: false });
    sheet.addEventListener("touchend", handleEnd);
    sheet.addEventListener("touchcancel", handleEnd);

    return () => {
      clearTimeout(closeTimer);
      sheet.removeEventListener("touchstart", handleStart);
      sheet.removeEventListener("touchmove", handleMove);
      sheet.removeEventListener("touchend", handleEnd);
      sheet.removeEventListener("touchcancel", handleEnd);
      sheet.style.transition = "";
      sheet.style.transform = "";
    };
  }, [open, enabled, ref]);
};
