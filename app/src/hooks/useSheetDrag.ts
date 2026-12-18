import { RefObject, useEffect, useRef } from "react";

const MOBILE_QUERY = "(max-width: 767px)";
const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const INTERACTIVE = 'input, textarea, select, [role="slider"]';
const START_THRESHOLD = 8;
const CLOSE_DISTANCE = 100;
const CLOSE_VELOCITY = 0.5;
const SETTLE_MS = 200;

const isScrolledInside = (target: EventTarget | null, sheet: HTMLElement) => {
  let element = target instanceof Element ? target : null;
  while (element) {
    if (element.scrollTop > 0) return true;
    if (element === sheet) return false;
    element = element.parentElement;
  }
  return false;
};

const startsOnControl = (target: EventTarget | null) =>
  target instanceof Element && Boolean(target.closest(INTERACTIVE));

export const useSheetDrag = (
  ref: RefObject<HTMLElement | null>,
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
    const reducedMotion = window.matchMedia(REDUCED_MOTION_QUERY);
    let tracking = false;
    let dragging = false;
    let suppressClick = false;
    let startX = 0;
    let startY = 0;
    let startTime = 0;
    let offset = 0;
    let closeTimer: ReturnType<typeof setTimeout> | undefined;

    const settle = (transform: string) => {
      sheet.style.transition = reducedMotion.matches
        ? "none"
        : `transform ${SETTLE_MS}ms ease-out`;
      sheet.style.transform = transform;
    };

    const reset = () => {
      if (dragging) settle("translateY(0)");
      tracking = false;
      dragging = false;
      offset = 0;
    };

    const handleStart = (event: TouchEvent) => {
      if (event.touches.length !== 1) {
        reset();
        return;
      }
      tracking =
        mobile.matches &&
        !startsOnControl(event.target) &&
        !isScrolledInside(event.target, sheet);
      dragging = false;
      suppressClick = false;
      offset = 0;
      startX = event.touches[0].clientX;
      startY = event.touches[0].clientY;
      startTime = event.timeStamp;
    };

    const handleMove = (event: TouchEvent) => {
      if (!tracking) return;
      const touch = event.touches[0];
      if (!touch) return;
      const deltaX = touch.clientX - startX;
      const deltaY = touch.clientY - startY;
      if (!dragging) {
        if (deltaY < -START_THRESHOLD || Math.abs(deltaX) > Math.abs(deltaY)) {
          if (Math.max(Math.abs(deltaX), Math.abs(deltaY)) > START_THRESHOLD)
            tracking = false;
          return;
        }
        if (deltaY > 0) event.preventDefault();
        if (deltaY <= START_THRESHOLD) return;
        dragging = true;
        sheet.style.transition = "none";
      }
      event.preventDefault();
      offset = Math.max(deltaY, 0);
      sheet.style.transform = `translateY(${offset}px)`;
    };

    const handleEnd = (event: TouchEvent) => {
      if (!dragging) {
        tracking = false;
        return;
      }
      const velocity = offset / Math.max(event.timeStamp - startTime, 1);
      suppressClick = true;
      tracking = false;
      dragging = false;
      if (offset > CLOSE_DISTANCE || velocity > CLOSE_VELOCITY) {
        settle("translateY(100%)");
        closeTimer = setTimeout(
          () => onCloseRef.current?.(),
          reducedMotion.matches ? 0 : SETTLE_MS
        );
      } else {
        settle("translateY(0)");
      }
    };

    const handleClick = (event: MouseEvent) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    };

    sheet.addEventListener("touchstart", handleStart, { passive: true });
    sheet.addEventListener("touchmove", handleMove, { passive: false });
    sheet.addEventListener("touchend", handleEnd);
    sheet.addEventListener("touchcancel", reset);
    sheet.addEventListener("click", handleClick, true);

    return () => {
      clearTimeout(closeTimer);
      sheet.removeEventListener("touchstart", handleStart);
      sheet.removeEventListener("touchmove", handleMove);
      sheet.removeEventListener("touchend", handleEnd);
      sheet.removeEventListener("touchcancel", reset);
      sheet.removeEventListener("click", handleClick, true);
      sheet.style.transition = "";
      sheet.style.transform = "";
    };
  }, [open, enabled, ref]);
};
