import { publicAddress } from "@/lib/privatePages";

const interactions = ["pointerdown", "keydown", "touchstart", "wheel"];
export const INTERACTION_SCRIPT = `(c=>{window.hookahInput=c;for(let e of ${JSON.stringify(interactions)})window.addEventListener(e,()=>c.abort(),{capture:true,passive:true,signal:c.signal})})(new AbortController)`;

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

function onNextInteraction(load: () => void) {
  if (!waiting.size) {
    for (const type of interactions)
      window.addEventListener(type, onInteraction, options);
  }
  waiting.add(load);
  return () => {
    if (waiting.delete(load) && !waiting.size) stopListening();
  };
}

function onFirstInteraction(load: () => void) {
  const browser = window as Window & { hookahInput?: AbortController };
  const early = browser.hookahInput;
  if (early) {
    interacted ||= early.signal.aborted;
    early.abort();
    delete browser.hookahInput;
  }
  if (interacted) load();
  else onNextInteraction(load);
}

export function createAnalyticsLoader(
  load: (failed: () => void) => void,
  exhausted: () => void
) {
  let started = false;
  // Infinity leaves only the purchase attempt available.
  let retryAt: number | undefined;
  let purchasePending = false;
  let cancelRetry: (() => void) | undefined;

  function start(attempt: 1 | 2 | 3) {
    started = true;
    cancelRetry?.();
    retryAt = undefined;
    load(() => {
      if (attempt === 3) exhausted();
      else if (purchasePending) start(3);
      else if (attempt === 1) {
        retryAt = Date.now() + 1000;
        cancelRetry = onNextInteraction(retry);
      } else retryAt = Infinity;
    });
  }

  function retry() {
    if (retryAt === undefined) return;
    if (Date.now() >= retryAt) start(2);
    else if (purchasePending) start(3);
    else if (retryAt !== Infinity) cancelRetry = onNextInteraction(retry);
  }

  const first = () => start(1);
  return {
    mount() {
      if (!started) onFirstInteraction(first);
    },
    event(name: string) {
      if (name === "purchase") purchasePending = true;
      retry();
    }
  };
}

type Navigation = "pushState" | "replaceState" | "popstate";

export type AnalyticsPage = {
  href: string;
  referrer: string;
  title: string;
  at: Date;
  navigation?: Navigation;
  titleReady?: Promise<void>;
};

const observers = new Set<(page: AnalyticsPage) => void>();
let page: AnalyticsPage | undefined;

export function tryBrowser<T>(read: () => T): T | undefined {
  try {
    return read();
  } catch {
    return undefined;
  }
}

export function currentPage(navigation?: Navigation) {
  const href = publicAddress(window.location.href ?? "");
  if (!page || page.href.split("#")[0] !== href.split("#")[0]) {
    if (page?.titleReady) page.title = tryBrowser(() => document.title) ?? "";
    const next: AnalyticsPage = {
      href,
      referrer:
        page?.href ?? publicAddress(tryBrowser(() => document.referrer) ?? ""),
      title: tryBrowser(() => document.title) ?? "",
      at: new Date(),
      navigation
    };
    page = next;
    if (navigation) {
      next.titleReady = Promise.resolve().then(() => {
        if (page === next) next.title = tryBrowser(() => document.title) ?? "";
        next.titleReady = undefined;
      });
    }
    for (const observe of Array.from(observers)) observe(next);
  }
  return page;
}

// Capture even intermediate routes before either SDK has installed its own history listener.
function watchHistory() {
  const history = tryBrowser(() => window.history);
  if (!history) return;
  const restore = (["pushState", "replaceState"] as const).map((method) => {
    const original = tryBrowser(() => history[method]);
    if (typeof original !== "function") return;
    const wrapped: History[typeof method] = function (this: History, ...args) {
      original.apply(this, args);
      if (observers.size) currentPage(method);
    };
    if (!tryBrowser(() => Reflect.set(history, method, wrapped))) return;
    return () => {
      if (history[method] === wrapped) Reflect.set(history, method, original);
    };
  });
  const back = () => currentPage("popstate");
  tryBrowser(() => window.addEventListener("popstate", back));
  return () => {
    tryBrowser(() => window.removeEventListener("popstate", back));
    for (const reset of restore) if (reset) tryBrowser(reset);
  };
}

let stop: (() => void) | undefined;

export function observeEarlyPages(observe: (page: AnalyticsPage) => void) {
  observe(currentPage());
  observers.add(observe);
  stop ??= watchHistory();
  return () => {
    observers.delete(observe);
    if (!observers.size) {
      stop?.();
      stop = undefined;
    }
  };
}
