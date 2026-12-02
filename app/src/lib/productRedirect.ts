import { NextRequest, NextResponse } from "next/server";

import { lookupPath } from "@/lib/pathLookup";
import {
  parseProductUrl,
  productPathApiUrl,
  productRedirectPath
} from "@/utils/seo/productRoute";

// Next strips the RSC headers before middleware, so client navigations and
// prefetches are told apart by the browser's fetch destination.
const isDocumentRequest = (request: NextRequest) => {
  const destination = request.headers.get("sec-fetch-dest");
  return !destination || destination === "document";
};

// Any failure lets the request through to the page, which renders or answers 404 as before.
export const productRedirect = async (request: NextRequest) => {
  if (!["GET", "HEAD"].includes(request.method)) return;
  if (!isDocumentRequest(request)) return;
  const requested = parseProductUrl(request.nextUrl.pathname);
  if (!requested) return;
  try {
    const canonical = await lookupPath(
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
    return NextResponse.redirect(url, 308);
  } catch (error) {
    console.error("Product URL lookup failed", error);
  }
};
