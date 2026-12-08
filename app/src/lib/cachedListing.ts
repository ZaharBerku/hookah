import type { NextRequest } from "next/server";

/** The segment under which listing routes have a static copy for their clean URL. */
export const CACHED_LISTING_SEGMENT = "cached-listing";

/** Listing routes, relative to the locale, that have a static copy; `[name]` is a dynamic segment. */
export const CACHED_LISTING_ROUTES = [
  "hookah",
  "hookah/[brand]",
  "hookah/kalyany-do-1500-hrn",
  "hookah/kalyany-do-3000-hrn",
  "hookah/kharkiv",
  "hookah/kyiv",
  "hookah/nerzhaviyucha-stal",
  "tobacco",
  "tobacco/[brand]",
  "coal",
  "coal/[type]",
  "coal/[type]/[brand]",
  "accessory",
  "accessory/[type]",
  "accessory/[type]/[brand]",
  "accessory/[type]/elektronni",
  "accessory/[type]/elektronni/[brand]",
  "accessory/[type]/hlyniani",
  "accessory/[type]/hlyniani/[brand]",
  "accessory/[type]/sylikonovi",
  "accessory/[type]/sylikonovi/[brand]",
  "bong",
  "bong/[type]",
  "bong/[type]/[brand]",
  "bong/[type]/21-35-sm",
  "bong/[type]/akrylovi",
  "bong/[type]/do-20-sm",
  "bong/[type]/keramichni",
  "bong/[type]/sklyani",
  "bong/[type]/sylikonovi",
  "bong/[type]/vid-36-sm",
  "bong/[type]/z-perkolyatorom"
] as const;

const LOCALES = ["uk", "ru"];
const ROUTES = CACHED_LISTING_ROUTES.map((route) => route.split("/"));
const INTERNAL_PREFIX = new RegExp(
  `^(/(?:${LOCALES.join("|")}))?/${CACHED_LISTING_SEGMENT}(?=/|$)`
);

const isListing = (segments: string[]) =>
  ROUTES.some(
    (route) =>
      route.length === segments.length &&
      route.every(
        (part, index) =>
          segments[index] !== "" &&
          (part.startsWith("[") || part === segments[index])
      )
  );

/** The static copy of a listing pathname such as `/uk/hookah`, or undefined when it has none. */
export const cachedListingPathname = (pathname: string) => {
  const [, locale, ...segments] = pathname.split("/");
  if (!LOCALES.includes(locale) || !isListing(segments)) return undefined;
  return `/${locale}/${CACHED_LISTING_SEGMENT}/${segments.join("/")}`;
};

/** The address a visitor sees for a pathname a static copy rendered, with or without the locale. */
export const publicPathname = (pathname: string) =>
  pathname.replace(INTERNAL_PREFIX, "$1") || "/";

/**
 * Points the locale rewrite of a clean listing URL at its static copy. Any query string, including
 * tracking parameters, keeps the per-request route, which reads filters, sort and page from it.
 */
export const serveCachedListing = <R extends Response>(
  request: NextRequest,
  response: R
) => {
  if (request.method !== "GET" && request.method !== "HEAD") return response;
  if (request.nextUrl.search) return response;
  const rewrite = response.headers.get("x-middleware-rewrite");
  if (!rewrite) return response;
  const url = new URL(rewrite);
  if (url.origin !== request.nextUrl.origin || url.search) return response;
  const target = cachedListingPathname(url.pathname);
  if (!target) return response;
  url.pathname = target;
  response.headers.set("x-middleware-rewrite", url.href);
  return response;
};
