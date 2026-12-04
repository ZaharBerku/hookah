export const measurementId =
  process.env.NEXT_PUBLIC_NODE_ENV === "dev"
    ? ""
    : process.env.NEXT_PUBLIC_MEASUREMENT_ID?.trim() || "";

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
  if (!measurementId || typeof window === "undefined") return;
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
