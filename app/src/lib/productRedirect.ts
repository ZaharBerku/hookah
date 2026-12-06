import { NextRequest, NextResponse } from "next/server";

import { isDocumentRequest, lookupRoute } from "@/lib/pathLookup";
import {
  parseProductUrl,
  productPathApiUrl,
  productRedirectPath
} from "@/utils/seo/productRoute";

// Any failure lets the request through to the page, which renders or answers 404 as before. Browsers
// keep a permanent redirect, so a path the storefront could not confirm redirects temporarily.
export const productRedirect = async (request: NextRequest) => {
  if (!["GET", "HEAD"].includes(request.method)) return;
  if (!isDocumentRequest(request)) return;
  const requested = parseProductUrl(request.nextUrl.pathname);
  if (!requested) return;
  try {
    const { path: canonical, confirmed } = await lookupRoute(
      request,
      productPathApiUrl(
        requested.locale,
        requested.path[requested.path.length - 1]
      )
    );
    const target = productRedirectPath(
      requested,
      canonical,
      request.nextUrl.search
    );
    if (!target) return;
    const url = new URL(target, request.nextUrl.origin);
    if (url.origin !== request.nextUrl.origin) return;
    return NextResponse.redirect(url, confirmed ? 308 : 307);
  } catch (error) {
    console.error("Product URL lookup failed", error);
  }
};
