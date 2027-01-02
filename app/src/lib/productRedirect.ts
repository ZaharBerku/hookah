import { NextRequest, NextResponse } from "next/server";

import { headResponse } from "@/lib/headRequest";
import { isDocumentRequest, lookupRoute } from "@/lib/pathLookup";
import {
  formerBrand,
  parseProductUrl,
  productPathApiUrl,
  productRedirectPath,
  productUrl
} from "@/utils/seo/productRoute";

type Requested = NonNullable<ReturnType<typeof parseProductUrl>>;

const RETIREMENT_TIMEOUT_MS = 5_000;

const historicalBrand = (path: string[]) => {
  const brand = formerBrand(path[path.length - 1]);
  if (
    brand &&
    path.length === brand.length + 1 &&
    brand.every((part, index) => path[index] === part)
  ) {
    return brand;
  }
};

// A stored absence cannot tell HEAD whether the historical brand is still live.
const storedAnswer = async (
  request: NextRequest,
  requested: Requested,
  apiPath: string
) => {
  const found = await lookupRoute(request, `${apiPath}?stored=1`).catch(
    () => undefined
  );
  if (!found) return headResponse(200);
  if (found.path === null) {
    return headResponse(
      found.current && !historicalBrand(requested.path) ? 404 : 200
    );
  }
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
  const compositeId = requested.path[requested.path.length - 1];
  const apiPath = productPathApiUrl(requested.locale, compositeId);
  if (request.method === "HEAD") {
    return storedAnswer(request, requested, apiPath);
  }
  try {
    const brand = historicalBrand(requested.path);
    const freshPath = `${apiPath}?fresh=1`;
    const found = brand
      ? await lookupRoute(
          request,
          `${freshPath}&retirement=1`,
          RETIREMENT_TIMEOUT_MS
        )
      : await lookupRoute(request, apiPath);
    if (!found) return;
    if (brand && found.current && found.retired && found.path === null) {
      const target = productUrl(requested.locale, brand);
      return NextResponse.redirect(new URL(target, request.nextUrl.origin), {
        status: 301,
        headers: { "Cache-Control": "no-store" }
      });
    }
    if (!productRedirectPath(requested, found.path)) return;
    const checked = brand
      ? found
      : found.current
        ? await lookupRoute(request, freshPath).catch(() => undefined)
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
