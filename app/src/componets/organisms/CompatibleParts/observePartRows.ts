export function observePartRows(list: HTMLUListElement, onVisible: () => void) {
  const header = document.querySelector("[data-store-header]");
  const actions = document.querySelector("[data-product-actions]");
  const ageDialog = document.querySelector("#age-gate [role=dialog]");
  const lifetime = new AbortController();
  let observer: IntersectionObserver | undefined;
  const resize =
    typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(observe)
      : undefined;

  function stop() {
    lifetime.abort();
    resize?.disconnect();
    observer?.disconnect();
    observer = undefined;
  }

  function observe() {
    observer?.disconnect();
    observer = undefined;
    if (
      lifetime.signal.aborted ||
      document.hidden ||
      ageDialog?.getBoundingClientRect().height
    )
      return;
    const top = Math.ceil(header?.getBoundingClientRect().height ?? 0);
    const bottom = Math.ceil(actions?.getBoundingClientRect().height ?? 0);
    observer = new IntersectionObserver(
      (entries, source) => {
        if (
          source !== observer ||
          document.hidden ||
          !entries.some((entry) => entry.intersectionRatio > 0)
        )
          return;
        stop();
        onVisible();
      },
      {
        rootMargin: `-${top}px 0px -${bottom}px 0px`,
        threshold: Number.EPSILON
      }
    );
    for (const row of Array.from(list.children)) observer.observe(row);
  }

  const options = { signal: lifetime.signal };
  document.addEventListener("visibilitychange", observe, options);
  if (resize) {
    for (const element of [header, actions, ageDialog]) {
      if (element) resize.observe(element);
    }
  } else {
    window.addEventListener("resize", observe, options);
    if (ageDialog) window.addEventListener("click", observe, options);
  }
  observe();
  return stop;
}
