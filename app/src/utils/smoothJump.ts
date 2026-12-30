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

const nothingToCancel = () => {};

// The browser still performs the anchor jump itself (URL, scroll margin, focus
// starting point); smooth scrolling is switched on for this one jump only.
export const jumpSmoothly = (event: MouseEvent<HTMLElement>): (() => void) => {
  const { defaultView: view, documentElement } =
    event.currentTarget.ownerDocument;
  if (!view) return nothingToCancel;
  if (!wantsSmoothJump(event, view.matchMedia(REDUCED_MOTION_QUERY).matches))
    return nothingToCancel;
  cancelPending?.();
  const { style } = documentElement;
  style.scrollBehavior = "smooth";
  let pending = true;
  const restore = () => {
    if (!pending) return;
    pending = false;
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
  return restore;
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

type IntoViewOptions = Exclude<
  Parameters<Element["scrollIntoView"]>[0],
  boolean | undefined
>;

// The browser's own smooth scroll cannot be stopped in step with a navigation and
// goes on moving the next page, so the browser only says where to stop.
export const bringIntoView = (
  target: Element,
  options: IntoViewOptions
): (() => void) => {
  const view = target.ownerDocument.defaultView;
  if (!view) return nothingToCancel;
  const position = () => ({ left: view.scrollX, top: view.scrollY });
  const from = position();
  target.scrollIntoView(options);
  if (options.behavior !== "smooth") return nothingToCancel;
  const jumped = position();
  if (jumped.left !== from.left || jumped.top !== from.top)
    return nothingToCancel;
  target.scrollIntoView({ ...options, behavior: "instant" });
  const to = position();
  const distance = Math.max(
    Math.abs(to.left - from.left),
    Math.abs(to.top - from.top)
  );
  if (!distance) return nothingToCancel;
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
    const found = position();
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
    placed = position();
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
  return end;
};
