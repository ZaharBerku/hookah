import type { CatalogMenuSource } from "@/lib/storefrontAnalytics";
import { DESKTOP_MEDIA } from "@/utils/breakpoints";
import { parseProductUrl } from "@/utils/seo/productRoute";

export const OPEN_SEARCH_EVENT = "store:open-search";
export const OPEN_MENU_EVENT = "store:open-menu";
export const OPEN_CATALOG_EVENT = "store:open-catalog";
export const RECENT_SEARCHES_KEY = "hookah.recentSearches";
export const MAX_RECENT_SEARCHES = 5;

export const openSearchSheet = () =>
  window.dispatchEvent(new Event(OPEN_SEARCH_EVENT));

export const openCatalogMenu = (source: CatalogMenuSource = "bottom_nav") =>
  window.dispatchEvent(new CustomEvent(OPEN_MENU_EVENT, { detail: source }));

export const openDesktopCatalog = (source: CatalogMenuSource) =>
  window.dispatchEvent(new CustomEvent(OPEN_CATALOG_EVENT, { detail: source }));

export const openCatalog = (source: CatalogMenuSource) =>
  window.matchMedia(DESKTOP_MEDIA).matches
    ? openDesktopCatalog(source)
    : openCatalogMenu(source);

export const menuSourceOf = (event: Event): CatalogMenuSource =>
  (event as CustomEvent<CatalogMenuSource>).detail ?? "header_button";

export const pushRecentSearch = (
  list: string[],
  term: string,
  max = MAX_RECENT_SEARCHES
) => {
  const value = term.trim();
  if (!value) return list;
  const key = value.toLowerCase();
  return [value, ...list.filter((item) => item.toLowerCase() !== key)].slice(
    0,
    max
  );
};

export const readRecentSearches = (): string[] => {
  try {
    const parsed = JSON.parse(
      window.localStorage.getItem(RECENT_SEARCHES_KEY) ?? "[]"
    );
    return Array.isArray(parsed)
      ? parsed
          .filter((item): item is string => typeof item === "string")
          .slice(0, MAX_RECENT_SEARCHES)
      : [];
  } catch {
    return [];
  }
};

export const writeRecentSearches = (list: string[]) => {
  try {
    if (list.length)
      window.localStorage.setItem(RECENT_SEARCHES_KEY, JSON.stringify(list));
    else window.localStorage.removeItem(RECENT_SEARCHES_KEY);
  } catch {
    return;
  }
};

export const showsBottomNav = (pathname: string) => !parseProductUrl(pathname);
