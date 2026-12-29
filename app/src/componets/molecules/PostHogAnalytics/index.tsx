import { useEffect } from "react";

import { usePublicPathname } from "@/hooks/usePublicPathname";
import { setupPostHog, showPostHogPage } from "@/lib/posthog";

const PostHogAnalytics = () => {
  const path = usePublicPathname();
  useEffect(() => showPostHogPage(path), [path]);
  useEffect(setupPostHog, []);
  return null;
};

export { PostHogAnalytics };
