import createMiddleware from "next-intl/middleware";
import { type NextRequest, NextResponse } from "next/server";

import { forwardAnalytics } from "@/lib/analyticsForwarding";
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
    forwardAnalytics(request) ??
    removedCatalog(request) ??
    selectionRedirect(request) ??
    (await productRedirect(request)) ??
    headRequest(request) ??
    (await articleRedirect(request)) ??
    serveCachedListing(request, intlMiddleware(request))
  );
}

export const config = {
  // Internationalized pathnames, direct requests for cached copies under any locale,
  // and the analytics rewrites, which ignore the letter case unlike a matcher
  matcher: [
    "/",
    "/(ru|uk)/:path*",
    "/:locale/cached-listing/:path*",
    "/([iI][nN][gG][eE][sS][tT])/:path*"
  ]
};
