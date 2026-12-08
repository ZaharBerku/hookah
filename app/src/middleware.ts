import createMiddleware from "next-intl/middleware";
import type { NextRequest } from "next/server";

import { articleRedirect } from "@/lib/articleRedirect";
import { serveCachedListing } from "@/lib/cachedListing";
import { productRedirect } from "@/lib/productRedirect";
import { removedCatalog } from "@/lib/removedCatalog";
import {
  locales,
  localePrefix,
  defaultLocale,
  pathnames
} from "@/utils/navigation";

const intlMiddleware = createMiddleware({
  defaultLocale,
  locales,
  localePrefix,
  pathnames,
  alternateLinks: false
});

export default async function middleware(request: NextRequest) {
  return (
    removedCatalog(request) ??
    (await productRedirect(request)) ??
    (await articleRedirect(request)) ??
    serveCachedListing(request, intlMiddleware(request))
  );
}

export const config = {
  // Match only internationalized pathnames
  matcher: ["/", "/(ru|uk)/:path*"]
};
