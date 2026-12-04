import Script from "next/script";
import { useEffect } from "react";

import { getGoogleTag, measurementId } from "@/lib/googleTag";

const GoogleAnalytics = () => {
  useEffect(() => {
    getGoogleTag();
  }, []);

  if (!measurementId) return null;
  return (
    <Script
      strategy="lazyOnload"
      src={`https://www.googletagmanager.com/gtag/js?id=${measurementId}`}
    />
  );
};

export { GoogleAnalytics };
