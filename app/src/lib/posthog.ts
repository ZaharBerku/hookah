import type { PostHog } from "posthog-js";

import { isAnalyticsHost } from "@/lib/googleTag";

const posthogKey = process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim() || "";
const MAX_PENDING = 50;
const CAMPAIGN_PARAM = /^(utm_[a-z_]+|gclid|gbraid|wbraid|fbclid|ttclid)$/;

let client: PostHog | undefined;
let loading = false;
let failed = false;
let landing: { href: string; at: Date } | undefined;
let pending: [string, Record<string, unknown>, Date][] = [];
let interacted = false;
let watching = false;

const INTERACTIONS = ["pointerdown", "keydown", "touchstart", "scroll"];
const LISTENER = { capture: true, passive: true };

export const isPostHogEnabled = () =>
  process.env.NEXT_PUBLIC_NODE_ENV !== "dev" &&
  Boolean(posthogKey) &&
  isAnalyticsHost();

export function rememberLanding() {
  if (!landing && isPostHogEnabled()) {
    landing = { href: window.location.href, at: new Date() };
  }
}

function captureLanding(posthog: PostHog) {
  if (!landing || landing.href === window.location.href) return;
  const url = new URL(landing.href);
  const campaign = Array.from(url.searchParams).filter(([key]) =>
    CAMPAIGN_PARAM.test(key)
  );
  posthog.capture(
    "$pageview",
    {
      $current_url: landing.href,
      $pathname: url.pathname,
      ...Object.fromEntries(campaign)
    },
    { timestamp: landing.at }
  );
}

function startRecording() {
  try {
    client?.startSessionRecording();
  } catch {
    // A recorder that fails to start must not drop the events behind it.
  }
}

function onFirstInteraction() {
  for (const type of INTERACTIONS) {
    window.removeEventListener(type, onFirstInteraction, LISTENER);
  }
  interacted = true;
  startRecording();
}

export function watchFirstInteraction() {
  if (watching || !isPostHogEnabled()) return;
  watching = true;
  for (const type of INTERACTIONS) {
    window.addEventListener(type, onFirstInteraction, LISTENER);
  }
}

export function loadPostHog() {
  if (loading || client || !isPostHogEnabled()) return;
  loading = true;
  import("posthog-js")
    .then(({ default: posthog }) => {
      posthog.init(posthogKey, {
        api_host: "/ingest",
        ui_host: "https://eu.posthog.com",
        defaults: "2026-08-30",
        person_profiles: "identified_only",
        // The SDK downloads its surveys bundle even when the project has none.
        disable_surveys: true,
        disable_session_recording: true
      });
      client = posthog;
      if (interacted) startRecording();
      else watchFirstInteraction();
      captureLanding(posthog);
      for (const [event, properties, timestamp] of pending.splice(0)) {
        posthog.capture(event, properties, { timestamp });
      }
    })
    .catch(() => {
      failed = !client;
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
    if (pending.length < MAX_PENDING) {
      pending.push([event, properties, new Date()]);
    }
    if (failed) {
      failed = false;
      loadPostHog();
    }
  } catch {
    // Tracking can be blocked independently of navigation and checkout.
  }
}
