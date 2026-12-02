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
  // Only protected preview deployments need the visitor's cookie to reach the endpoint.
  const forwardCookie = cookie && process.env.VERCEL_ENV !== "production";
  const response = await fetch(
    new URL(productPathApiUrl(locale, compositeId), request.nextUrl.origin),
    {
      headers: forwardCookie ? { cookie } : {},
      redirect: "manual",
      signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS)
    }
  );
  if (response.status !== 200) return;
  return (await response.json())?.path as unknown;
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
