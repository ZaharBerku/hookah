import createMiddleware from "next-intl/middleware";
import { type NextRequest, NextResponse } from "next/server";

import { articleRedirect } from "@/lib/articleRedirect";
import { isCachedListingPath, serveCachedListing } from "@/lib/cachedListing";
import { headRequest } from "@/lib/headRequest";
import { productRedirect } from "@/lib/productRedirect";
import { removedCatalog } from "@/lib/removedCatalog";
import { selectionRedirect } from "@/lib/selectionRedirect";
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
  if (isCachedListingPath(request.nextUrl.pathname)) {
    return new NextResponse(null, { status: 404 });
  }
  return (
    selectionRedirect(request) ??
    removedCatalog(request) ??
    headRequest(request) ??
    (await productRedirect(request)) ??
    (await articleRedirect(request)) ??
    serveCachedListing(request, intlMiddleware(request))
  );
}

export const config = {
  // Internationalized pathnames, and direct requests for cached copies under any locale
  matcher: ["/", "/(ru|uk)/:path*", "/:locale/cached-listing/:path*"]
};
