import {
  currentPage,
  createAnalyticsLoader,
  observeEarlyPages,
  tryBrowser
} from "@/lib/analyticsStartup";
import { isPrivatePage } from "@/lib/privatePages";

export const measurementId =
  process.env.NEXT_PUBLIC_NODE_ENV === "dev"
    ? ""
    : process.env.NEXT_PUBLIC_MEASUREMENT_ID?.trim() || "";

const productionHosts = new Set([
  "hookahstore.com.ua",
  "www.hookahstore.com.ua"
]);

export function isProductionHost(
  hostname: string,
  vercelEnv: string | undefined = process.env.NEXT_PUBLIC_VERCEL_ENV
) {
  if (vercelEnv && vercelEnv !== "production") return false;
  return productionHosts.has(hostname.toLowerCase().replace(/\.$/, ""));
}

export function isAnalyticsHost() {
  try {
    return (
      typeof window !== "undefined" &&
      isProductionHost(window.location.hostname)
    );
  } catch {
    return false;
  }
}

export const isGoogleTagEnabled = () =>
  Boolean(measurementId) && isAnalyticsHost();

type TagCommand =
  | ["js", Date]
  | ["config", string, { send_page_view: false }]
  | ["event", string, Record<string, unknown>]
  | ["get", string, "session_id", (value: unknown) => void];

export type GoogleTag = (...command: TagCommand) => void;
type TagWindow = Window & {
  dataLayer?: (IArguments | (() => void))[];
  gtag?: GoogleTag;
  hookahGoogleTagId?: string;
};

let loaded = false;
let exhausted = false;
let stopPages: (() => void) | undefined;
const readyListeners = new Set<(ready: boolean) => void>();
const loader = createAnalyticsLoader(loadGoogleTag, () => {
  exhausted = true;
  notifyReady();
});

function notifyReady() {
  readyListeners.forEach((callback) => callback(loaded));
  readyListeners.clear();
}

export function onGoogleTagReady(callback: (ready: boolean) => void) {
  if (loaded || exhausted) callback(loaded);
  else readyListeners.add(callback);
  return () => readyListeners.delete(callback);
}

function handOver() {
  if (loaded) return;
  currentPage();
  loaded = true;
  stopPages?.();
  notifyReady();
}

function loadGoogleTag(failed: () => void) {
  if (loaded || !isGoogleTagEnabled()) return;
  try {
    const browser = window as TagWindow;
    browser.dataLayer ??= [];
    if (!browser.dataLayer.includes(handOver)) browser.dataLayer.push(handOver);
    const script = document.createElement("script");
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${measurementId}`;
    script.onerror = () => {
      script.remove();
      failed();
    };
    document.head.appendChild(script);
  } catch {
    failed();
  }
}

export function setupGoogleTag() {
  if (getGoogleTag()) loader.mount();
}

type PendingEvent = { send?: () => void };
const pending: PendingEvent[] = [];

const eventPage = () =>
  loaded && !isPrivatePage(window.location.href ?? "")
    ? undefined
    : currentPage();

// Reserve the event's place before a title or promotion lookup can delay it.
export function prepareGoogleEvent(
  tag: GoogleTag,
  name: string,
  page = eventPage()
) {
  const title =
    page && !page.titleReady ? tryBrowser(() => document.title) : undefined;
  const entry: PendingEvent = {};
  pending.push(entry);
  if (!loaded) loader.event(name);
  return (params: Record<string, unknown>) => {
    entry.send = () => {
      try {
        tag("event", name, {
          ...(page && {
            page_location: page.href,
            page_title: title ?? page.title
          }),
          ...params,
          send_to: measurementId
        });
      } catch {
        // A blocked tag must not interrupt navigation or checkout.
      }
    };
    while (pending[0]?.send) {
      const send = pending[0].send;
      pending.shift();
      send();
    }
  };
}

export function getGoogleTag(): GoogleTag | undefined {
  if (!isGoogleTagEnabled()) return;
  const browser = window as TagWindow;
  let tag: GoogleTag | undefined;
  try {
    tag = browser.gtag;
    if (!tag) {
      browser.dataLayer ??= [];
      tag = browser.gtag = function () {
        browser.dataLayer!.push(arguments);
      };
    }
    if (browser.hookahGoogleTagId !== measurementId) {
      browser.hookahGoogleTagId = measurementId;
      tag("js", new Date());
      tag("config", measurementId, { send_page_view: false });
    }
  } catch {
    // A host tag can throw after accepting a command and still accept events.
  }
  const hostTag = tag;
  if (!hostTag) return;
  const send: GoogleTag = (...command) => {
    try {
      hostTag(...command);
    } catch {
      if (command[0] === "get") command[3](undefined);
    }
  };
  if (loaded || !tryBrowser(() => document)) return send;
  stopPages ??= observeEarlyPages((page) => {
    const deliver = prepareGoogleEvent(send, "page_view", page);
    const view = () => deliver({ page_referrer: page.referrer });
    if (page.titleReady) page.titleReady.then(view);
    else view();
  });
  currentPage();
  return send;
}
