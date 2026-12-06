"use client";

import type { FocusEvent, ReactNode } from "react";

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

export function CompatiblePartList({ children }: { children: ReactNode }) {
  return (
    <ul
      className="-mx-4 mt-4 grid gap-3 px-[16px] md:mx-0 md:grid-cols-2 md:px-0"
      onFocus={keepPartVisible}
    >
      {children}
    </ul>
  );
}
