import { type NextRequest, NextResponse } from "next/server";

import { cachedListingPathname } from "@/lib/cachedListing";
import { parseProductUrl } from "@/utils/seo/productRoute";

export const isCatalogPagePath = (pathname: string) =>
  Boolean(parseProductUrl(pathname) || cachedListingPathname(pathname));

// HEAD on a product or listing URL is answered without the CMS lookup and without rendering the page.
export const headRequest = (request: NextRequest) => {
  if (request.method !== "HEAD") return;
  if (!isCatalogPagePath(request.nextUrl.pathname)) return;
  return new NextResponse(null, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=0, must-revalidate"
    }
  });
};
