"use client";

import { useEffect, useRef, type FocusEvent, type ReactNode } from "react";

import { trackPartList, type PartListItem } from "@/lib/storefrontAnalytics";

function keepPartVisible({ target }: FocusEvent<HTMLUListElement>) {
  if (
    !(target instanceof HTMLAnchorElement) ||
    !target.matches(":focus-visible")
  )
    return;

  const controller = new AbortController();
  const { signal } = controller;
  const reveal = () => {
    const title = target.querySelector("strong");
    if (
      signal.aborted ||
      document.activeElement !== target ||
      !title?.parentElement
    )
      return;

    const header = document.querySelector("[data-store-header]");
    const bar = document
      .querySelector("[data-product-actions]")
      ?.getBoundingClientRect();
    const top = Math.max(0, header?.getBoundingClientRect().bottom ?? 0) + 4;
    const bottom = (bar?.height ? bar.top : window.innerHeight) - 4;
    const height = bottom - top;
    const box =
      [target, title.parentElement]
        .map((element) => element.getBoundingClientRect())
        .find((bounds) => bounds.height <= height) ??
      title.getBoundingClientRect();
    const offset =
      box.top < top || box.height > height
        ? box.top - top
        : Math.max(0, box.bottom - bottom);
    if (Math.abs(offset) > 0.5)
      window.scrollBy({ top: offset, behavior: "instant" });
  };

  // The previous arrow key can keep scrolling after Tab moves focus.
  document.addEventListener("scroll", reveal, { passive: true, signal });
  const stop = () => controller.abort();
  for (const input of ["keydown", "wheel", "pointerdown", "touchstart"]) {
    document.addEventListener(input, stop, {
      capture: true,
      passive: true,
      signal
    });
  }
  requestAnimationFrame(reveal);
  return controller;
}

export function CompatiblePartList({
  children,
  items
}: {
  children: ReactNode;
  items: PartListItem[];
}) {
  const list = useRef<HTMLUListElement>(null);
  const seen = useRef(false);
  const focusScroll = useRef<AbortController>();

  useEffect(() => () => focusScroll.current?.abort(), []);

  useEffect(() => {
    if (
      !list.current ||
      seen.current ||
      typeof IntersectionObserver === "undefined"
    )
      return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (
          seen.current ||
          !entries.some(
            (entry) => entry.isIntersecting && entry.intersectionRatio > 0
          )
        )
          return;
        seen.current = true;
        observer.disconnect();
        trackPartList("view_item_list", items);
      },
      { threshold: [0, 0.01] }
    );
    observer.observe(list.current);
    return () => observer.disconnect();
  }, [items]);
  return (
    <ul
      className="-mx-4 mt-4 grid gap-3 px-[16px] md:mx-0 md:grid-cols-2 md:px-0"
      ref={list}
      onFocus={(event) => {
        focusScroll.current?.abort();
        focusScroll.current = keepPartVisible(event);
      }}
      onBlur={() => focusScroll.current?.abort()}
      onClick={(event) => {
        if (
          event.defaultPrevented ||
          event.button !== 0 ||
          !(event.target instanceof Element)
        )
          return;
        const link =
          event.target.closest<HTMLAnchorElement>("a[data-part-index]");
        const item = link && items[Number(link.dataset.partIndex)];
        if (item) trackPartList("select_item", [item]);
      }}
    >
      {children}
    </ul>
  );
}
