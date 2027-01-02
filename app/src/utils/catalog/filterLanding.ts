import { landingsOf } from "./bong";
import {
  FILTER_FIELDS,
  type ListFilters,
  type SearchParams,
  parseListPage,
  searchParamFilters
} from "./filters";

const TYPE_PAGE = /^\/bong\/([^/]+)\/?$/;

type Leaf = [path: string, value: unknown];

const leaves = (value: unknown, prefix = ""): Leaf[] =>
  value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.entries(value).flatMap(([key, child]) =>
        leaves(child, prefix ? `${prefix}.${key}` : key)
      )
    : [[prefix, value]];

const singleValue = (operator: string, value: unknown) => {
  if (operator === "eq") return { value };
  if (operator !== "in") return null;
  const list = Array.isArray(value) ? value : [value];
  return list.length === 1 ? { value: list[0] } : null;
};

// The landing page whose own condition is the whole selection on its type page.
export const filterLandingPath = (
  page: string,
  filters: ListFilters
): string | null => {
  const type = TYPE_PAGE.exec(page)?.[1];
  if (!type) return null;
  const selected = leaves(filters);
  if (selected.length !== 1) return null;
  const [path, value] = selected[0];
  const operator = path.slice(path.lastIndexOf(".") + 1);
  const field = path.slice(0, path.lastIndexOf("."));
  const single = singleValue(operator, value);
  if (!single) return null;
  const landing = landingsOf(type).find(
    (candidate) =>
      candidate.filter.field === field &&
      String(candidate.filter.value) === String(single.value)
  );
  return landing ? `/bong/${type}/${landing.slug}` : null;
};

// Later pages need the filtered list's own page count.
export const filterLandingRedirect = (
  locale: string,
  page: string,
  searchParams: SearchParams = {}
) => {
  if (parseListPage(searchParams.page) > 1) return null;
  const landingPath = filterLandingPath(page, searchParamFilters(searchParams));
  if (!landingPath) return null;
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    if (key === "page" || FILTER_FIELDS.has(key.split(".")[0])) continue;
    for (const item of Array.isArray(value) ? value : [value]) {
      if (typeof item === "string") query.append(key, item);
    }
  }
  const search = query.toString();
  return `/${locale}${landingPath}${search ? `?${search}` : ""}`;
};
