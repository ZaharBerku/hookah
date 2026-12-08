import Script from "next/script";
import { useEffect } from "react";

import {
  getGoogleTag,
  isGoogleTagEnabled,
  measurementId
} from "@/lib/googleTag";

const GoogleAnalytics = () => {
  useEffect(() => {
    getGoogleTag();
  }, []);

  if (!isGoogleTagEnabled()) return null;
  return (
    <Script
      strategy="lazyOnload"
      src={`https://www.googletagmanager.com/gtag/js?id=${measurementId}`}
    />
  );
};

export { GoogleAnalytics };
