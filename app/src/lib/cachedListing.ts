import type { NextRequest } from "next/server";

import { CATALOG_LANDINGS, landingPath } from "@/utils/catalog/catalogLandings";
import { hasListingQuery } from "@/utils/catalog/filters";

export const CACHED_LISTING_SEGMENT = "cached-listing";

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
  "accessory/[type]/pid-rizbu-ta-klik",
  "accessory/[type]/pid-rizbu-ta-klik/[brand]",
  "accessory/[type]/pid-ushchilnyuvach",
  "accessory/[type]/pid-ushchilnyuvach/[brand]",
  "accessory/[type]/sylikonovi",
  "accessory/[type]/sylikonovi/[brand]",
  "accessory/[type]/z-oholodzhuvachem",
  "accessory/[type]/z-oholodzhuvachem/[brand]",
  "bong",
  "bong/[type]",
  "bong/[type]/[brand]",
  "bong/[type]/21-35-sm",
  "bong/[type]/akrylovi",
  "bong/[type]/derevyani",
  "bong/[type]/do-20-sm",
  "bong/[type]/keramichni",
  "bong/[type]/sklyani",
  "bong/[type]/sylikonovi",
  "bong/[type]/vid-36-sm",
  "bong/[type]/vodnyky",
  "bong/[type]/z-perkolyatorom",
  "pod",
  "pod/[type]",
  "pod/[type]/[brand]"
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

export const cachedListingPathname = (pathname: string) => {
  const [, locale, ...segments] = pathname.split("/");
  if (!LOCALES.includes(locale) || !isListing(segments)) return undefined;
  return `/${locale}/${CACHED_LISTING_SEGMENT}/${segments.join("/")}`;
};

// Next prefetches a static route in full, so a listing link would download the whole page.
export const listingPrefetch = (href: unknown): false | undefined => {
  if (typeof href !== "string") return undefined;
  const path = href.split("#")[0];
  if (!path.startsWith("/") || path.includes("?")) return undefined;
  const localized = new RegExp(`^/(?:${LOCALES.join("|")})(?:/|$)`).test(path)
    ? path
    : `/${LOCALES[0]}${path}`;
  return cachedListingPathname(localized) ? false : undefined;
};

export const publicPathname = (pathname: string) =>
  pathname.replace(INTERNAL_PREFIX, "$1") || "/";

export const isCachedListingPath = (pathname: string) => {
  if (DIRECT_PATH.test(pathname)) return true;
  // Next routes the decoded pathname, so `cached%2Dlisting` reaches the copy too.
  try {
    return DIRECT_PATH.test(decodeURIComponent(pathname));
  } catch {
    return false;
  }
};

export const serveCachedListing = <R extends Response>(
  request: NextRequest,
  response: R
) => {
  if (request.method !== "GET" && request.method !== "HEAD") return response;
  if (hasListingQuery(request.nextUrl.searchParams)) return response;
  const rewrite = response.headers.get("x-middleware-rewrite");
  if (!rewrite) return response;
  const url = new URL(rewrite);
  if (url.origin !== request.nextUrl.origin) return response;
  if (hasListingQuery(url.searchParams)) return response;
  const target = cachedListingPathname(url.pathname);
  if (!target) return response;
  url.pathname = target;
  url.search = "";
  response.headers.set("x-middleware-rewrite", url.href);
  return response;
};
