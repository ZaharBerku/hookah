import { NextRequest, NextResponse } from "next/server";

import { isDocumentRequest, lookupPath } from "@/lib/pathLookup";
import {
  articlePathApiUrl,
  articleRedirectPath,
  parseArticleUrl
} from "@/utils/seo/articleRoute";

// Any failure lets the request through to the page, which answers 404.
export const articleRedirect = async (request: NextRequest) => {
  if (!["GET", "HEAD"].includes(request.method)) return;
  if (!isDocumentRequest(request)) return;
  const requested = parseArticleUrl(request.nextUrl.pathname);
  if (!requested) return;
  try {
    const target = articleRedirectPath(
      requested,
      await lookupPath(
        request,
        articlePathApiUrl(requested.locale, requested.slug)
      ),
      request.nextUrl.search
    );
    if (!target) return;
    const url = new URL(target, request.nextUrl.origin);
    if (url.origin !== request.nextUrl.origin) return;
    return NextResponse.redirect(url, 307);
  } catch (error) {
    console.error("Article URL lookup failed", error);
  }
};
