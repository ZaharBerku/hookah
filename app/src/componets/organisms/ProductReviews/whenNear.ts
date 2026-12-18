const FORM_ROOT_MARGIN = "800px 0px";

export const whenNear = (
  element: Element,
  onNear: () => void,
  Observer:
    | typeof IntersectionObserver
    | undefined = globalThis.IntersectionObserver
): (() => void) => {
  if (typeof Observer !== "function") {
    onNear();
    return () => {};
  }
  const observer = new Observer(
    (entries) => {
      if (!entries.some((entry) => entry.isIntersecting)) return;
      observer.disconnect();
      onNear();
    },
    { rootMargin: FORM_ROOT_MARGIN }
  );
  observer.observe(element);
  return () => observer.disconnect();
};
