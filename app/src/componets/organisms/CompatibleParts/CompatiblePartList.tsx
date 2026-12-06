"use client";

import { useEffect, useRef, type FocusEvent, type ReactNode } from "react";

import { trackPartList, type PartListItem } from "@/lib/storefrontAnalytics";

function keepPartVisible({ target }: FocusEvent<HTMLUListElement>) {
  if (
    !(target instanceof HTMLAnchorElement) ||
    !target.matches(":focus-visible")
  )
    return;

  requestAnimationFrame(() => {
    const title = target.querySelector("strong");
    if (document.activeElement !== target || !title?.parentElement) return;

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
    if (offset) window.scrollBy({ top: offset, behavior: "instant" });
  });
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
      onFocus={keepPartVisible}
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
