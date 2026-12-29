import type { CaptureResult, PostHog } from "posthog-js";

import {
  type AnalyticsPage,
  createAnalyticsLoader,
  currentPage,
  observeEarlyPages,
  tryBrowser
} from "@/lib/analyticsStartup";
import { isAnalyticsHost } from "@/lib/googleTag";
import { isPrivatePage, publicAddress } from "@/lib/privatePages";

const posthogKey = process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim() || "";
const campaignKeys = [
  "utm_source",
  "utm_medium",
  "utm_campaign",
  "utm_content",
  "utm_term",
  "gad_source",
  "mc_cid",
  "gclid",
  "gclsrc",
  "dclid",
  "gbraid",
  "wbraid",
  "fbclid",
  "msclkid",
  "twclid",
  "li_fat_id",
  "igshid",
  "ttclid",
  "rdt_cid",
  "epik",
  "qclid",
  "sccid",
  "oppref",
  "bfcid",
  "irclid",
  "_kx"
];

let client: PostHog | undefined;
let exhausted = false;
let firstVisibility: Promise<void> | undefined;
let stopPages: (() => void) | undefined;
const pending: [string, Record<string, unknown>, AnalyticsPage, Date][] = [];

export const isPostHogEnabled = () =>
  process.env.NEXT_PUBLIC_NODE_ENV !== "dev" &&
  Boolean(posthogKey) &&
  isAnalyticsHost();

const loader = createAnalyticsLoader(loadPostHog, () => {
  exhausted = true;
  stopPages?.();
  pending.length = 0;
});

function rememberPages() {
  let lastPath: string | undefined;
  stopPages ??= observeEarlyPages((page) => {
    const path = new URL(page.href).pathname;
    if (path === lastPath) return;
    if (!lastPath && tryBrowser(() => document.visibilityState) === "hidden") {
      firstVisibility = new Promise<void>((resolve) => {
        const visible = () => {
          if (tryBrowser(() => document.visibilityState) === "hidden") return;
          page.at.setTime(Date.now());
          tryBrowser(() =>
            document.removeEventListener("visibilitychange", visible)
          );
          resolve();
        };
        try {
          document.addEventListener("visibilitychange", visible);
        } catch {
          resolve();
        }
      });
    }
    lastPath = path;
    const properties = page.navigation
      ? { navigation_type: page.navigation }
      : {};
    pending.push(["$pageview", properties, page, page.at]);
    loader.event("$pageview");
  });
}

export function setupPostHog() {
  if (client || exhausted || !isPostHogEnabled()) return;
  rememberPages();
  loader.mount();
}

function campaign(url: URL) {
  const params = url.searchParams;
  const values: Record<string, string | null> = {};
  for (const key of campaignKeys) {
    const alias =
      key === "sccid" && (params.get("ScCid") || params.get("SsCid"));
    values[key] = params.get(key) || alias || null;
  }
  return Object.values(values).some(Boolean) ? values : undefined;
}

function restoreEntry(posthog: PostHog, landing: AnalyticsPage) {
  // PostHog 1.456 derives initial and session properties from these URL snapshots, even for backdated captures.
  const props = {
    u: landing.href.split("#")[0].slice(0, 1000),
    r: (landing.referrer || "$direct").slice(0, 1000)
  };
  posthog.register_once({ $initial_person_info: props });
  const session = posthog.sessionManager?.checkAndGetSessionAndWindowId(
    false,
    landing.at.getTime()
  );
  if (session && session.sessionStartTimestamp >= landing.at.getTime()) {
    posthog.register({
      $client_session_props: { sessionId: session.sessionId, props }
    });
  }
  const params = campaign(new URL(landing.href));
  if (params) posthog.sessionPersistence?.register(params);
}

type Properties = CaptureResult["properties"];

const cleanValue = (value: unknown): unknown => {
  if (typeof value === "string") return publicAddress(value);
  if (Array.isArray(value)) return value.map(cleanValue);
  return value && typeof value === "object"
    ? cleanAddresses(value as Properties)
    : value;
};

const cleanAddresses = (properties: Properties): Properties =>
  Object.fromEntries(
    Object.entries(properties).map(([key, value]) => [
      publicAddress(key),
      cleanValue(value)
    ])
  );

const pageEvents = ["$pageview", "$pageleave"];

function withoutPrivateData(event: CaptureResult): CaptureResult | null {
  // The recorder never runs on a private page, so its last batch belongs to the public one before it.
  if (event.event === "$snapshot") return event;
  const automatic =
    event.event.startsWith("$") && !pageEvents.includes(event.event);
  if (
    automatic &&
    [event.properties.$current_url, window.location.href].some(
      (address) => typeof address === "string" && isPrivatePage(address)
    )
  )
    return null;
  const { properties, $set, $set_once: $setOnce } = event;
  return {
    ...event,
    properties: cleanAddresses(properties),
    ...($set && { $set: cleanAddresses($set) }),
    ...($setOnce && { $set_once: cleanAddresses($setOnce) })
  };
}

function recordPublicPages(posthog: PostHog) {
  let recording = false;
  observeEarlyPages(({ href }) => {
    const allowed = !isPrivatePage(href);
    if (recording === allowed) return;
    recording = allowed;
    try {
      if (recording) posthog.startSessionRecording();
      else posthog.stopSessionRecording();
    } catch {
      // A recorder that fails must not drop the events behind it.
    }
  });
}

function loadPostHog(failed: () => void) {
  if (!isPostHogEnabled()) return;
  import("posthog-js")
    .then(async ({ default: posthog }) => {
      if (firstVisibility) await firstVisibility;
      await currentPage().titleReady;
      const landing = pending[0][2];
      let replay: AnalyticsPage | undefined;
      posthog.init(posthogKey, {
        api_host: "/ingest",
        ui_host: "https://eu.posthog.com",
        defaults: "2026-08-30",
        person_profiles: "identified_only",
        disable_surveys: true,
        disable_session_recording: true,
        capture_pageview: false,
        before_send(event) {
          if (replay && event?.event === "$pageview") {
            event.properties.title = replay.title;
            if (replay !== landing)
              event.properties.$prev_pageview_pathname = new URL(
                replay.referrer
              ).pathname;
          }
          return event && withoutPrivateData(event);
        }
      });
      client = posthog;
      stopPages?.();
      try {
        restoreEntry(posthog, landing);
      } catch {
        // Storage can be blocked even when capture is available.
      }
      recordPublicPages(posthog);
      for (const [event, properties, page, timestamp] of pending.splice(0)) {
        const url = new URL(page.href);
        replay = page;
        try {
          posthog.capture(
            event,
            {
              $current_url: page.href.split("#")[0],
              $pathname: url.pathname,
              ...campaign(url),
              ...properties
            },
            {
              timestamp,
              ...((event === "purchase" || event === "begin_checkout") && {
                skip_client_rate_limiting: true
              })
            }
          );
        } catch {
          // A single rejected event must not prevent subsequent purchases.
        }
      }
      replay = undefined;
      posthog.set_config({ capture_pageview: "history_change" });
    })
    .catch(() => {
      if (!client) failed();
    });
}

export function capturePostHog(
  event: string,
  properties: Record<string, unknown>
) {
  if (exhausted || !isPostHogEnabled()) return;
  try {
    if (client) {
      client.capture(event, properties);
      return;
    }
    rememberPages();
    pending.push([event, properties, currentPage(), new Date()]);
    loader.event(event);
  } catch {
    // Tracking can be blocked independently of navigation and checkout.
  }
}
