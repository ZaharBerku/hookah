const interactions = ["pointerdown", "keydown", "touchstart", "scroll"];
const options = { capture: true, passive: true };
const waiting = new Set<() => void>();
let interacted = false;

function stopListening() {
  for (const type of interactions)
    window.removeEventListener(type, onInteraction, options);
}

function onInteraction() {
  interacted = true;
  const loaders = Array.from(waiting);
  waiting.clear();
  stopListening();
  for (const load of loaders) load();
}

export function onNextInteraction(load: () => void) {
  if (!waiting.size) {
    for (const type of interactions)
      window.addEventListener(type, onInteraction, options);
  }
  waiting.add(load);
  return () => {
    if (waiting.delete(load) && !waiting.size) stopListening();
  };
}

export function onFirstInteraction(load: () => void) {
  if (interacted) load();
  else onNextInteraction(load);
}

export type AnalyticsPage = {
  href: string;
  referrer: string;
  title: string;
  at: Date;
};

const observers = new Set<(page: AnalyticsPage) => void>();
let page: AnalyticsPage | undefined;

export function currentPage() {
  const href = window.location.href;
  if (!page || page.href.split("#")[0] !== href.split("#")[0]) {
    page = {
      href,
      referrer: page?.href ?? document.referrer,
      title: document.title,
      at: new Date()
    };
    for (const observe of Array.from(observers)) observe(page);
  }
  return page;
}

// Capture even intermediate routes before either SDK has installed its own history listener.
function watchHistory() {
  const history = window.history;
  const restore = (["pushState", "replaceState"] as const).map((method) => {
    const original = history[method];
    const wrapped: History[typeof method] = function (this: History, ...args) {
      original.apply(this, args);
      if (observers.size) currentPage();
    };
    Reflect.set(history, method, wrapped);
    return () => {
      if (history[method] === wrapped) Reflect.set(history, method, original);
    };
  });
  window.addEventListener("popstate", currentPage);
  return () => {
    window.removeEventListener("popstate", currentPage);
    for (const reset of restore) reset();
  };
}

let stop: (() => void) | undefined;

export function observeEarlyPages(observe: (page: AnalyticsPage) => void) {
  observe(currentPage());
  observers.add(observe);
  if (!stop && window.history) stop = watchHistory();
  return () => {
    observers.delete(observe);
    if (!observers.size) {
      stop?.();
      stop = undefined;
    }
  };
}
