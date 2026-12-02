import { NextRequest, NextResponse } from "next/server";

import {
  parseProductUrl,
  productPathApiUrl,
  productRedirectPath
} from "@/utils/seo/productRoute";

const LOOKUP_TIMEOUT_MS = 1500;

const lookupPath = async (
  request: NextRequest,
  locale: string,
  compositeId: string
) => {
  const cookie = request.headers.get("cookie");
  const response = await fetch(
    new URL(productPathApiUrl(locale, compositeId), request.nextUrl.origin),
    {
      headers: cookie ? { cookie } : {},
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
    }
  );
  if (!response.ok) return;
  const { path } = await response.json();
  return Array.isArray(path) ? (path as string[]) : undefined;
};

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
      requested.locale,
      requested.path[requested.path.length - 1]
    );
    const target = productRedirectPath(requested, canonical);
    if (target) return NextResponse.redirect(new URL(target, request.url), 308);
  } catch (error) {
    console.error("Product URL lookup failed", error);
  }
};
