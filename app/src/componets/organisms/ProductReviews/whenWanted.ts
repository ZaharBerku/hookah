import type { Dispatch } from "react";

import { whenNear } from "./whenNear";

type Listenable = Pick<EventTarget, "addEventListener" | "removeEventListener">;

type WantedOptions = {
  Observer?: typeof IntersectionObserver;
  keys?: Listenable;
};

export const LOAD_ATTEMPTS = 3;

const arm = (
  element: Element,
  onWanted: () => void,
  { Observer, keys, retry }: WantedOptions & { retry: boolean }
): (() => void) => {
  let done = false;
  let stopNear = () => {};
  const stop = () => {
    stopNear();
    keys?.removeEventListener("keydown", onKey, true);
    element.removeEventListener("focus", want);
    element.removeEventListener("click", want);
  };
  const want = () => {
    if (done) return;
    done = true;
    stop();
    onWanted();
  };
  function onKey(event: Event) {
    if ((event as KeyboardEvent).key === "Tab") want();
  }
  keys?.addEventListener("keydown", onKey, true);
  element.addEventListener("focus", want);
  // A retry must not watch the viewport: the place is already near, so it would fire at once.
  if (retry) element.addEventListener("click", want);
  else stopNear = whenNear(element, want, Observer);
  return stop;
};

export const loadWhenWanted = <T>(
  element: Element,
  load: () => Promise<T>,
  {
    onLoaded,
    onGaveUp
  }: { onLoaded: Dispatch<T>; onGaveUp: Dispatch<unknown> },
  {
    Observer = globalThis.IntersectionObserver,
    keys = globalThis.document
  }: WantedOptions = {}
): (() => void) => {
  let attempts = 0;
  let stopped = false;
  let disarm = () => {};
  const attempt = () => {
    attempts += 1;
    load().then(
      (value) => {
        if (!stopped) onLoaded(value);
      },
      (error) => {
        if (stopped) return;
        if (attempts < LOAD_ATTEMPTS)
          disarm = arm(element, attempt, { keys, retry: true });
        else onGaveUp(error);
      }
    );
  };
  disarm = arm(element, attempt, { Observer, keys, retry: false });
  return () => {
    stopped = true;
    disarm();
  };
};
