import { NextRequest, NextResponse } from "next/server";

import { lookupPath } from "@/lib/pathLookup";
import {
  articlePathApiUrl,
  articleRedirectPath,
  parseArticleUrl
} from "@/utils/seo/articleRoute";

// Client navigations are redirected too: the language switcher keeps the slug.
// Any failure lets the request through to the page, which answers 404.
export const articleRedirect = async (request: NextRequest) => {
  if (!["GET", "HEAD"].includes(request.method)) return;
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
