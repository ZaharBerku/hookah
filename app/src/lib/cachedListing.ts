import type { NextRequest } from "next/server";

import { CATALOG_LANDINGS, landingPath } from "@/utils/catalog/catalogLandings";

/** The segment under which listing routes have a cached copy for their clean URL. */
export const CACHED_LISTING_SEGMENT = "cached-listing";

/** Listing routes, relative to the locale, that have a cached copy; `[name]` is a dynamic segment. */
export const CACHED_LISTING_ROUTES: readonly string[] = [
  "hookah",
  "hookah/[brand]",
  ...CATALOG_LANDINGS.map(landingPath),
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
];

const LOCALES = ["uk", "ru"];
const ROUTES = CACHED_LISTING_ROUTES.map((route) => route.split("/"));
const INTERNAL_PREFIX = new RegExp(
  `^(/(?:${LOCALES.join("|")}))?/${CACHED_LISTING_SEGMENT}(?=/|$)`
);
const DIRECT_PATH = new RegExp(`^(?:/[^/]+)?/${CACHED_LISTING_SEGMENT}(?:/|$)`);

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

/** The cached copy of a listing pathname such as `/uk/hookah`, or undefined when it has none. */
export const cachedListingPathname = (pathname: string) => {
  const [, locale, ...segments] = pathname.split("/");
  if (!LOCALES.includes(locale) || !isListing(segments)) return undefined;
  return `/${locale}/${CACHED_LISTING_SEGMENT}/${segments.join("/")}`;
};

/**
 * Links to a cached listing do not prefetch it: Next prefetches a cached route in full, so every
 * visible link would download the page and, after a catalog publication, render it again.
 */
export const listingPrefetch = (href: unknown): false | undefined => {
  if (typeof href !== "string" || !href.startsWith("/") || /[?#]/.test(href)) {
    return undefined;
  }
  const localized = new RegExp(`^/(?:${LOCALES.join("|")})(?:/|$)`).test(href)
    ? href
    : `/${LOCALES[0]}${href}`;
  return cachedListingPathname(localized) ? false : undefined;
};

/** The address a visitor sees for a pathname a cached copy rendered, with or without the locale. */
export const publicPathname = (pathname: string) =>
  pathname.replace(INTERNAL_PREFIX, "$1") || "/";

/** Whether a requested pathname addresses a cached copy directly, under any first segment. */
export const isCachedListingPath = (pathname: string) => {
  if (DIRECT_PATH.test(pathname)) return true;
  // Next routes the decoded pathname, so `cached%2Dlisting` reaches the copy too.
  try {
    return DIRECT_PATH.test(decodeURIComponent(pathname));
  } catch {
    return false;
  }
};

/**
 * Points the locale rewrite of a clean listing URL at its cached copy. Any query string, including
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
