import { type NextRequest, NextResponse } from "next/server";

import { cachedListingPathname } from "@/lib/cachedListing";
import { parseProductUrl } from "@/utils/seo/productRoute";

export const isCatalogPagePath = (pathname: string) =>
  /^\/(uk|ru)\/(top|new|discount)-products$/.test(pathname) ||
  Boolean(parseProductUrl(pathname) || cachedListingPathname(pathname));

export const headResponse = (status: 200 | 404) =>
  new NextResponse(null, {
    status,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=0, must-revalidate"
    }
  });

// HEAD on a product or listing URL is answered without the CMS and without rendering the page.
export const headRequest = (request: NextRequest) => {
  if (request.method !== "HEAD") return;
  if (!isCatalogPagePath(request.nextUrl.pathname)) return;
  return headResponse(200);
};
