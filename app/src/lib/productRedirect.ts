import { NextRequest, NextResponse } from "next/server";

import { isDocumentRequest, lookupRoute } from "@/lib/pathLookup";
import {
  parseProductUrl,
  productPathApiUrl,
  productRedirectPath
} from "@/utils/seo/productRoute";

// Any failure lets the request through to the page, which renders or answers 404 as before.
// A redirect is permanent only for a path checked against the CMS state just now.
export const productRedirect = async (request: NextRequest) => {
  if (!["GET", "HEAD"].includes(request.method)) return;
  if (!isDocumentRequest(request)) return;
  const requested = parseProductUrl(request.nextUrl.pathname);
  if (!requested) return;
  const apiPath = productPathApiUrl(
    requested.locale,
    requested.path[requested.path.length - 1]
  );
  try {
    const found = await lookupRoute(request, apiPath);
    if (!found || !productRedirectPath(requested, found.path)) return;
    const checked = found.current
      ? await lookupRoute(request, `${apiPath}?fresh=1`).catch(() => undefined)
      : undefined;
    const { path, current } = checked ?? { path: found.path, current: false };
    const target = productRedirectPath(requested, path, request.nextUrl.search);
    if (!target) return;
    const url = new URL(target, request.nextUrl.origin);
    if (url.origin !== request.nextUrl.origin) return;
    return NextResponse.redirect(url, current ? 308 : 307);
  } catch (error) {
    console.error("Product URL lookup failed", error);
  }
};
