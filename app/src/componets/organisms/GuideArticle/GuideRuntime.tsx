"use client";

import type { GuideId } from "@/guides/ids";
import { GUIDE_RUNTIMES } from "@/guides/runtimes";
import { type FC, type MouseEvent, useLayoutEffect, useRef } from "react";

import { jumpInSteps } from "@/utils/smoothJump";

const ENHANCED = "enhanced";
// Runs while the server markup is parsed, before a child of the guide can be painted.
// Put there by the browser it never runs, so the layout effect sets the class as well.
const ENHANCE_FIRST = `<script>document.currentScript.parentElement.classList.add(${JSON.stringify(ENHANCED)})</script>`;
const HEADER_HEIGHT = "--site-header-height";

interface GuideRuntimeProps {
  id: GuideId;
  html: string;
  strings: unknown;
}

const GuideRuntime: FC<GuideRuntimeProps> = ({ id, html, strings }) => {
  const root = useRef<HTMLDivElement>(null);
  const latestStrings = useRef(strings);
  const endJump = useRef<() => void>(undefined);

  useLayoutEffect(() => {
    latestStrings.current = strings;
  });

  // A changed `html` replaces the nodes of the guide, which then need a new mount.
  useLayoutEffect(() => {
    const guide = root.current;
    if (!guide) return;
    guide.classList.add(ENHANCED);
    let active = true;
    let cleanup: (() => void) | undefined;
    GUIDE_RUNTIMES[id]()
      .then(({ mount }) => {
        if (active) cleanup = mount(guide, latestStrings.current);
      })
      .catch((error) => {
        if (!active) return;
        guide.classList.remove(ENHANCED);
        console.error("The guide could not start", error);
      });
    return () => {
      active = false;
      cleanup?.();
      endJump.current?.();
    };
  }, [id, html]);

  useLayoutEffect(() => {
    const header = document.querySelector<HTMLElement>("[data-store-header]");
    if (!header) return;
    const { style } = document.documentElement;
    const scrollPadding = style.scrollPaddingTop;
    const measure = () => {
      const height = `${header.offsetHeight}px`;
      style.setProperty(HEADER_HEIGHT, height);
      style.scrollPaddingTop = height;
    };
    measure();
    // The browser followed the address before the header was known.
    const target = root.current?.querySelector(":target");
    const top = target?.getBoundingClientRect().top ?? -1;
    if (top >= 0 && top < header.getBoundingClientRect().bottom) {
      target?.scrollIntoView();
    }
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => {
      observer.disconnect();
      style.removeProperty(HEADER_HEIGHT);
      style.scrollPaddingTop = scrollPadding;
    };
  }, []);

  const jumpWithinGuide = (event: MouseEvent<HTMLElement>) => {
    endJump.current?.();
    endJump.current = jumpInSteps(event);
  };

  return (
    <div
      ref={root}
      data-guide={id}
      suppressHydrationWarning
      onClick={jumpWithinGuide}
      dangerouslySetInnerHTML={{ __html: ENHANCE_FIRST + html }}
    />
  );
};

export { GuideRuntime };
