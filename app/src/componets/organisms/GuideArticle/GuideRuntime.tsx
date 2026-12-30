"use client";

import type { GuideId } from "@/guides/ids";
import { GUIDE_RUNTIMES } from "@/guides/runtimes";
import {
  type FC,
  type MouseEvent,
  useLayoutEffect,
  useRef,
  useSyncExternalStore
} from "react";

import { jumpSmoothly } from "@/utils/smoothJump";

const ENHANCED = "enhanced";
const ENHANCE_SCRIPT = `document.currentScript.previousElementSibling.classList.add(${JSON.stringify(ENHANCED)})`;
const HEADER_HEIGHT = "--site-header-height";

const subscribeToNothing = () => () => {};

interface GuideRuntimeProps {
  id: GuideId;
  html: string;
  strings: unknown;
}

const GuideRuntime: FC<GuideRuntimeProps> = ({ id, html, strings }) => {
  const root = useRef<HTMLDivElement>(null);
  const latestStrings = useRef(strings);
  const cancelJump = useRef<() => void>(undefined);
  // A script created in the browser never runs, so only server markup has it.
  const isServerMarkup = useSyncExternalStore(
    subscribeToNothing,
    () => false,
    () => true
  );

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
      cancelJump.current?.();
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
    if (!(event.target instanceof Element)) return;
    if (!event.target.closest('a[href^="#"]')) return;
    cancelJump.current?.();
    cancelJump.current = jumpSmoothly(event);
  };

  return (
    <>
      <div
        ref={root}
        data-guide={id}
        suppressHydrationWarning
        onClick={jumpWithinGuide}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {isServerMarkup && (
        <script dangerouslySetInnerHTML={{ __html: ENHANCE_SCRIPT }} />
      )}
    </>
  );
};

export { GuideRuntime };
