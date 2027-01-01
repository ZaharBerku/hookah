import { type NextRequest, NextResponse } from "next/server";

import { CATALOG_LANDINGS, landingPath } from "@/utils/catalog/catalogLandings";
import { FILTER_FIELDS, parseListPage } from "@/utils/catalog/filters";
import { SORT_PARAM } from "@/utils/catalog/sort";

const LOCALES = ["uk", "ru"];
const SELECTION_PATHS = new Set(
  CATALOG_LANDINGS.filter(({ selection }) => selection).map(landingPath)
);

const isListParam = (key: string) =>
  key === "page" || key === SORT_PARAM || FILTER_FIELDS.has(key.split(".")[0]);

// Leave overruns to the page so client navigations receive Next's not-found response too.
export const selectionRedirect = (request: NextRequest) => {
  if (request.method !== "GET" && request.method !== "HEAD") return;
  const { pathname, searchParams, origin } = request.nextUrl;
  const [, locale, ...path] = pathname.split("/");
  if (!LOCALES.includes(locale) || !SELECTION_PATHS.has(path.join("/"))) {
    return;
  }
  if (parseListPage(searchParams.getAll("page")) > 1) return;
  const keys = Array.from(searchParams.keys());
  if (!keys.some(isListParam)) return;
  const kept = new URLSearchParams(
    Array.from(searchParams.entries()).filter(([key]) => !isListParam(key))
  ).toString();
  return NextResponse.redirect(
    new URL(`${pathname}${kept ? `?${kept}` : ""}`, origin),
    308
  );
};
