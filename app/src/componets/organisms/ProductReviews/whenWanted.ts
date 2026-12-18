import { whenNear } from "./whenNear";

type Listenable = Pick<EventTarget, "addEventListener" | "removeEventListener">;

export const whenWanted = (
  element: Element,
  onWanted: () => void,
  {
    Observer = globalThis.IntersectionObserver,
    keys = globalThis.document
  }: {
    Observer?: typeof IntersectionObserver;
    keys?: Listenable;
  } = {}
): (() => void) => {
  let done = false;
  let stopNear = () => {};
  const stop = () => {
    stopNear();
    keys?.removeEventListener("keydown", onKey, true);
    element.removeEventListener("focus", want);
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
  stopNear = whenNear(element, want, Observer);
  return stop;
};
