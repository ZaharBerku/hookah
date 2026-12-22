import type { PostHog } from "posthog-js";

import {
  type AnalyticsPage,
  currentPage,
  observeEarlyPages,
  onFirstInteraction,
  onNextInteraction
} from "@/lib/analyticsStartup";
import { isAnalyticsHost } from "@/lib/googleTag";

const posthogKey = process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim() || "";
const CAMPAIGN_PARAM = /^(utm_[a-z0-9_]+|gclid|gbraid|wbraid|fbclid|ttclid)$/;

let client: PostHog | undefined;
let loading = false;
let cancelRetry: (() => void) | undefined;
let stopPages: (() => void) | undefined;
const pending: [string, Record<string, unknown>, AnalyticsPage, Date][] = [];

export const isPostHogEnabled = () =>
  process.env.NEXT_PUBLIC_NODE_ENV !== "dev" &&
  Boolean(posthogKey) &&
  isAnalyticsHost();

function rememberPages() {
  stopPages ??= observeEarlyPages((page) => {
    pending.push(["$pageview", {}, page, page.at]);
  });
}

export function setupPostHog() {
  if (client || !isPostHogEnabled()) return;
  rememberPages();
  onFirstInteraction(loadPostHog);
}

function campaign(url: URL) {
  return Object.fromEntries(
    Array.from(url.searchParams).filter(([key]) => CAMPAIGN_PARAM.test(key))
  );
}

function restoreEntry(posthog: PostHog, landing: AnalyticsPage) {
  // PostHog 1.456 derives initial and session properties from these URL snapshots, even for backdated captures.
  const props = {
    u: landing.href.slice(0, 1000),
    r: (landing.referrer || "$direct").slice(0, 1000)
  };
  posthog.register_once({ $initial_person_info: props });
  const session = posthog.sessionManager?.checkAndGetSessionAndWindowId();
  if (session && session.sessionStartTimestamp >= landing.at.getTime()) {
    posthog.register({
      $client_session_props: { sessionId: session.sessionId, props }
    });
  }
  posthog.register_for_session(campaign(new URL(landing.href)));
}

function loadPostHog() {
  if (loading || client || !isPostHogEnabled()) return;
  loading = true;
  cancelRetry?.();
  cancelRetry = undefined;
  import("posthog-js")
    .then(({ default: posthog }) => {
      currentPage();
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
          return event;
        }
      });
      client = posthog;
      stopPages?.();
      try {
        if (landing.href !== window.location.href)
          restoreEntry(posthog, landing);
      } catch {
        // Storage can be blocked even when capture is available.
      }
      try {
        posthog.startSessionRecording();
      } catch {
        // A recorder that fails to start must not drop the events behind it.
      }
      for (const [event, properties, page, timestamp] of pending.splice(0)) {
        const url = new URL(page.href);
        replay = page;
        try {
          posthog.capture(
            event,
            {
              $current_url: page.href,
              $pathname: url.pathname,
              $referrer: page.referrer || "$direct",
              ...campaign(url),
              ...properties
            },
            { timestamp }
          );
        } catch {
          // A single rejected event must not prevent subsequent purchases.
        }
      }
      replay = undefined;
      posthog.set_config({ capture_pageview: { path: true, search: true } });
    })
    .catch(() => {
      if (!client) cancelRetry = onNextInteraction(loadPostHog);
    })
    .finally(() => {
      loading = false;
    });
}

export function capturePostHog(
  event: string,
  properties: Record<string, unknown>
) {
  if (!isPostHogEnabled()) return;
  try {
    if (client) {
      client.capture(event, properties);
      return;
    }
    rememberPages();
    pending.push([event, properties, currentPage(), new Date()]);
    if (cancelRetry) loadPostHog();
  } catch {
    // Tracking can be blocked independently of navigation and checkout.
  }
}
