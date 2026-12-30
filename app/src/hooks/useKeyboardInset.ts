import { RefObject, useEffect } from "react";

import { MOBILE_MEDIA } from "@/utils/breakpoints";

const ZOOMED_SCALE = 1.01;
const INSET_PROPERTY = "--keyboard-inset";
const HEIGHT_PROPERTY = "--visible-height";

interface ViewportMetrics {
  layoutHeight: number;
  height: number;
  offsetTop: number;
  scale: number;
}

export const visibleArea = (
  { layoutHeight, height, offsetTop, scale }: ViewportMetrics,
  mobile: boolean
) =>
  !mobile || scale > ZOOMED_SCALE
    ? null
    : {
        inset: Math.max(0, Math.round(layoutHeight - height - offsetTop)),
        height: Math.round(height)
      };

export const useKeyboardInset = (
  ref: RefObject<HTMLElement | null>,
  active: boolean
) => {
  useEffect(() => {
    const element = ref.current;
    const viewport = window.visualViewport;
    if (!active || !element || !viewport) return;

    const mobile = window.matchMedia(MOBILE_MEDIA);
    const clear = () => {
      element.style.removeProperty(INSET_PROPERTY);
      element.style.removeProperty(HEIGHT_PROPERTY);
    };
    const sync = () => {
      const area = visibleArea(
        {
          layoutHeight: window.innerHeight,
          height: viewport.height,
          offsetTop: viewport.offsetTop,
          scale: viewport.scale
        },
        mobile.matches
      );
      if (!area) {
        clear();
        return;
      }
      element.style.setProperty(INSET_PROPERTY, `${area.inset}px`);
      element.style.setProperty(HEIGHT_PROPERTY, `${area.height}px`);
    };

    sync();
    viewport.addEventListener("resize", sync);
    viewport.addEventListener("scroll", sync);
    mobile.addEventListener("change", sync);
    return () => {
      viewport.removeEventListener("resize", sync);
      viewport.removeEventListener("scroll", sync);
      mobile.removeEventListener("change", sync);
      clear();
    };
  }, [ref, active]);
};
