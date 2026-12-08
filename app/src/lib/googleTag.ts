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
  | ["config", string, { page_path: string }]
  | ["event", string, Record<string, unknown>]
  | ["get", string, "session_id", (value: unknown) => void];

export type GoogleTag = (...command: TagCommand) => void;
type TagWindow = Window & {
  dataLayer?: IArguments[];
  gtag?: GoogleTag;
  hookahGoogleTagId?: string;
};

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
      tag("config", measurementId, {
        page_path: browser.location.pathname
      });
    }
  } catch {
    // A host tag can throw after accepting a command and still accept events.
  }
  return tag;
}
