import { useEffect } from "react";

import { setupPostHog } from "@/lib/posthog";

const PostHogAnalytics = () => {
  useEffect(setupPostHog, []);
  return null;
};

export { PostHogAnalytics };
