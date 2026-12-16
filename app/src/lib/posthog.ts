import type { PostHog } from "posthog-js";

import { isAnalyticsHost } from "@/lib/googleTag";

const posthogKey = process.env.NEXT_PUBLIC_POSTHOG_KEY?.trim() || "";
const MAX_PENDING = 50;

let client: PostHog | undefined;
let loading = false;
let pending: [string, Record<string, unknown>][] = [];

export const isPostHogEnabled = () =>
  process.env.NEXT_PUBLIC_NODE_ENV !== "dev" &&
  Boolean(posthogKey) &&
  isAnalyticsHost();

export function loadPostHog() {
  if (loading || !isPostHogEnabled()) return;
  loading = true;
  import("posthog-js")
    .then(({ default: posthog }) => {
      posthog.init(posthogKey, {
        api_host: "/ingest",
        ui_host: "https://eu.posthog.com",
        defaults: "2026-08-30",
        person_profiles: "identified_only"
      });
      client = posthog;
      for (const [event, properties] of pending.splice(0)) {
        posthog.capture(event, properties);
      }
    })
    .catch(() => {
      loading = false;
      pending = [];
    });
}

export function capturePostHog(
  event: string,
  properties: Record<string, unknown>
) {
  if (!isPostHogEnabled()) return;
  try {
    if (client) client.capture(event, properties);
    else if (pending.length < MAX_PENDING) pending.push([event, properties]);
  } catch {
    // Tracking can be blocked independently of navigation and checkout.
  }
}
