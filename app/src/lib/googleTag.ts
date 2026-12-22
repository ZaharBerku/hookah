import {
  currentPage,
  observeEarlyPages,
  onFirstInteraction,
  onNextInteraction,
  type AnalyticsPage
} from "@/lib/analyticsStartup";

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
  dataLayer?: IArguments[];
  gtag?: GoogleTag;
  hookahGoogleTagId?: string;
};

let requested = false;
let loaded = false;
let stopPages: (() => void) | undefined;

function loadGoogleTag() {
  if (requested || !isGoogleTagEnabled()) return;
  requested = true;
  const retry = () => {
    requested = false;
    onNextInteraction(loadGoogleTag);
  };
  try {
    const script = document.createElement("script");
    script.async = true;
    script.src = `https://www.googletagmanager.com/gtag/js?id=${measurementId}`;
    script.onload = () => {
      currentPage();
      loaded = true;
      stopPages?.();
    };
    script.onerror = () => {
      script.remove();
      retry();
    };
    document.head.appendChild(script);
  } catch {
    retry();
  }
}

export function setupGoogleTag() {
  if (getGoogleTag()) onFirstInteraction(loadGoogleTag);
}

const pageFields = (page: AnalyticsPage) => ({
  page_location: page.href,
  page_referrer: page.referrer,
  page_title: page.title
});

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
  if (!tag || loaded) return tag;
  const send = tag;
  stopPages ??= observeEarlyPages((page) => {
    try {
      send("event", "page_view", {
        ...pageFields(page),
        send_to: measurementId
      });
    } catch {
      // A blocked tag must not interrupt navigation.
    }
  });
  const page = currentPage();
  return (...args) => {
    if (args[0] === "event")
      send("event", args[1], { ...pageFields(page), ...args[2] });
    else send(...args);
  };
}
