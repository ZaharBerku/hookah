import type { MouseEvent } from "react";

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
const RESTORE_AFTER_MS = 2000;

let cancelPending: (() => void) | undefined;

type Click = Pick<
  MouseEvent,
  "button" | "altKey" | "ctrlKey" | "metaKey" | "shiftKey" | "defaultPrevented"
>;

export const wantsSmoothJump = (click: Click, reducedMotion: boolean) =>
  !reducedMotion &&
  !click.defaultPrevented &&
  click.button === 0 &&
  !click.altKey &&
  !click.ctrlKey &&
  !click.metaKey &&
  !click.shiftKey;

// The browser still performs the anchor jump itself (URL, scroll margin, focus
// starting point); smooth scrolling is switched on for this one jump only.
export const jumpSmoothly = (event: MouseEvent<HTMLAnchorElement>) => {
  const { defaultView: view, documentElement } =
    event.currentTarget.ownerDocument;
  if (!view) return;
  if (!wantsSmoothJump(event, view.matchMedia(REDUCED_MOTION_QUERY).matches))
    return;
  cancelPending?.();
  const { style } = documentElement;
  style.scrollBehavior = "smooth";
  const restore = () => {
    view.removeEventListener("scrollend", restore);
    view.removeEventListener("pointerdown", restore);
    view.removeEventListener("keydown", restore);
    view.clearTimeout(timer);
    style.scrollBehavior = "";
    if (cancelPending === restore) cancelPending = undefined;
  };
  const timer = view.setTimeout(restore, RESTORE_AFTER_MS);
  view.addEventListener("scrollend", restore);
  view.addEventListener("pointerdown", restore);
  view.addEventListener("keydown", restore);
  cancelPending = restore;
};

const READER_INPUT = ["wheel", "pointerdown", "keydown"] as const;
const FRAME_MS = 1000 / 60;

// cubic-bezier(0.4, 0, 0, 1), the curve of Chromium's own smooth scroll.
const ease = (time: number) => {
  let low = 0;
  let high = 1;
  while (high - low > 1e-4) {
    const middle = (low + high) / 2;
    if (1.2 * middle * (1 - middle) ** 2 + middle ** 3 < time) low = middle;
    else high = middle;
  }
  return 3 * (1 - low) * low ** 2 + low ** 3;
};

type Place = { left: number; top: number };

const placeOf = (view: Window): Place => ({
  left: view.scrollX,
  top: view.scrollY
});

const nothingToEnd = () => {};
let endSteps = nothingToEnd;

// The browser's own smooth scroll goes on moving the page a navigation leads to,
// so the browser only says where to stop and the page gets there in steps.
const stepTo = (view: Window, from: Place, to: Place): (() => void) => {
  const distance = Math.max(
    Math.abs(to.left - from.left),
    Math.abs(to.top - from.top)
  );
  if (!distance) return nothingToEnd;
  view.scrollTo({ ...from, behavior: "instant" });
  const duration = Math.sqrt(distance) * FRAME_MS;
  const started = view.performance.now();
  const input = new AbortController();
  let frame = 0;
  let placed = from;
  const end = () => {
    input.abort();
    view.cancelAnimationFrame(frame);
  };
  const step = (now: number) => {
    const found = placeOf(view);
    const moved = Math.max(
      Math.abs(found.left - placed.left),
      Math.abs(found.top - placed.top)
    );
    // Anything else that moved the page since the last step wins.
    if (moved > 1) return end();
    const progress = (now - started) / duration;
    const share = progress < 1 ? ease(Math.max(0, progress)) : 1;
    view.scrollTo({
      left: from.left + (to.left - from.left) * share,
      top: from.top + (to.top - from.top) * share,
      behavior: "instant"
    });
    placed = placeOf(view);
    if (progress < 1) frame = view.requestAnimationFrame(step);
    else end();
  };
  frame = view.requestAnimationFrame(step);
  for (const type of READER_INPUT) {
    view.addEventListener(type, end, {
      capture: true,
      passive: true,
      signal: input.signal
    });
  }
  // A move through history can put the page back within a pixel of the last step.
  view.addEventListener("popstate", end, { signal: input.signal });
  endSteps = end;
  return end;
};

type IntoViewOptions = Exclude<
  Parameters<Element["scrollIntoView"]>[0],
  boolean | undefined
>;

export const bringIntoView = (
  target: Element,
  options: IntoViewOptions
): (() => void) => {
  const view = target.ownerDocument.defaultView;
  if (!view) return nothingToEnd;
  endSteps();
  const from = placeOf(view);
  target.scrollIntoView(options);
  if (options.behavior !== "smooth") return nothingToEnd;
  const jumped = placeOf(view);
  if (jumped.left !== from.left || jumped.top !== from.top) return nothingToEnd;
  target.scrollIntoView({ ...options, behavior: "instant" });
  return stepTo(view, from, placeOf(view));
};

// The browser follows the fragment itself (address, history, :target, focus
// starting point) within the click, so nothing is painted at the destination.
export const jumpInSteps = (event: MouseEvent<HTMLElement>): (() => void) => {
  const link =
    event.target instanceof Element
      ? event.target.closest('a[href^="#"]')
      : null;
  const href = link?.getAttribute("href");
  const view = link?.ownerDocument.defaultView;
  if (!link || !href || !view || link.hasAttribute("target"))
    return nothingToEnd;
  if (!wantsSmoothJump(event, false)) return nothingToEnd;
  endSteps();
  const from = placeOf(view);
  const { state } = view.history;
  event.preventDefault();
  view.location.assign(href);
  // The new entry has no state, and the router shows a page again only from an entry that has one.
  if (state !== null) view.history.replaceState(state, "");
  if (view.matchMedia(REDUCED_MOTION_QUERY).matches) return nothingToEnd;
  return stepTo(view, from, placeOf(view));
};
