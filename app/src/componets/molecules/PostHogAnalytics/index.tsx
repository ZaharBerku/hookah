import { useEffect } from "react";

import { isPostHogEnabled, loadPostHog } from "@/lib/posthog";

const PostHogAnalytics = () => {
  useEffect(() => {
    if (!isPostHogEnabled()) return;
    const start = () => {
      if (typeof window.requestIdleCallback === "function") {
        window.requestIdleCallback(loadPostHog, { timeout: 3000 });
      } else {
        window.setTimeout(loadPostHog, 0);
      }
    };
    if (document.readyState === "complete") {
      start();
      return;
    }
    window.addEventListener("load", start, { once: true });
    return () => window.removeEventListener("load", start);
  }, []);

  return null;
};

export { PostHogAnalytics };
