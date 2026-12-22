import { useEffect } from "react";

import { setupGoogleTag } from "@/lib/googleTag";

const GoogleAnalytics = () => {
  useEffect(setupGoogleTag, []);
  return null;
};

export { GoogleAnalytics };
