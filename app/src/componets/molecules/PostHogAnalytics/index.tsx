import { usePathname } from "next/navigation";
import { useEffect } from "react";

import { setupPostHog, showPostHogPage } from "@/lib/posthog";

const PostHogAnalytics = () => {
  const path = usePathname();
  useEffect(() => showPostHogPage(path), [path]);
  useEffect(setupPostHog, []);
  return null;
};

export { PostHogAnalytics };
