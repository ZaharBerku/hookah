import { useEffect, useRef } from "react";

function reveal(target: Element, page: Document, view: Window) {
  const header = page
    .querySelector("[data-store-header]")
    ?.getBoundingClientRect();
  const menu = page
    .querySelector("nav.fixed.bottom-0")
    ?.getBoundingClientRect();
  const top = Math.max(header?.bottom ?? 0, 0);
  const bottom = menu?.height ? menu.top : view.innerHeight;
  const box = target.getBoundingClientRect();
  if (!box.height || box.height > bottom - top) return;
  if (box.top < top)
    view.scrollBy({ top: box.top - top - 8, behavior: "instant" });
  else if (box.bottom > bottom)
    view.scrollBy({ top: box.bottom - bottom + 8, behavior: "instant" });
}

export function useTabVisibility() {
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const section = ref.current;
    const page = section?.ownerDocument;
    const view = page?.defaultView;
    if (!section || !page || !view) return;

    let tab: KeyboardEvent | undefined;
    let frame = 0;
    const cancel = () => {
      tab = undefined;
      view.cancelAnimationFrame(frame);
    };
    const listen = new AbortController();
    const options = { capture: true, passive: true, signal: listen.signal };
    page.addEventListener(
      "keydown",
      (event) => {
        cancel();
        if (
          event.key !== "Tab" ||
          event.ctrlKey ||
          event.metaKey ||
          event.altKey
        )
          return;
        tab = event;
        frame = view.requestAnimationFrame(cancel);
      },
      options
    );
    for (const event of ["pointerdown", "touchstart", "wheel"])
      page.addEventListener(event, cancel, options);

    section.addEventListener(
      "focusin",
      () => {
        const key = tab;
        cancel();
        const target = page.activeElement as HTMLElement | null;
        if (
          !key ||
          !target ||
          target.tabIndex < 0 ||
          target.closest('dialog,[role="dialog"],[aria-modal="true"],iframe')
        )
          return;
        // WebKit can scroll the new tab stop after the first frame.
        frame = view.requestAnimationFrame(() => {
          frame = view.requestAnimationFrame(() => {
            if (
              !key.defaultPrevented &&
              page.activeElement === target &&
              section.contains(target)
            )
              reveal(target, page, view);
          });
        });
      },
      options
    );
    return () => {
      cancel();
      listen.abort();
    };
  }, []);
  return ref;
}
