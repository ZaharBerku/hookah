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
