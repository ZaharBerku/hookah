import { NextRequest, NextResponse } from "next/server";

import { headResponse } from "@/lib/headRequest";
import { isDocumentRequest, lookupRoute } from "@/lib/pathLookup";
import {
  parseProductUrl,
  productPathApiUrl,
  productRedirectPath
} from "@/utils/seo/productRoute";

type Requested = NonNullable<ReturnType<typeof parseProductUrl>>;

// HEAD repeats the answer GET would give only when it is already stored; it never waits for the CMS.
const storedAnswer = async (
  request: NextRequest,
  requested: Requested,
  apiPath: string
) => {
  const found = await lookupRoute(request, `${apiPath}?stored=1`).catch(
    () => undefined
  );
  if (!found) return headResponse(200);
  if (found.path === null) return headResponse(found.current ? 404 : 200);
  const target = productRedirectPath(
    requested,
    found.path,
    request.nextUrl.search
  );
  if (!target) return headResponse(200);
  const url = new URL(target, request.nextUrl.origin);
  if (url.origin !== request.nextUrl.origin) return headResponse(200);
  return NextResponse.redirect(url, found.current ? 308 : 307);
};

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
  if (request.method === "HEAD") {
    return storedAnswer(request, requested, apiPath);
  }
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
