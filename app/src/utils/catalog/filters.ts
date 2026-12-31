import { SORT_PARAM } from "./sort";

export type ListFilters = Record<string, unknown>;

export const PROMO_LIST_FILTER: ListFilters = {
  numberOf: { gt: 0 },
  category: { name: { notNull: true } }
};

export const DISCOUNT_LIST_FILTER: ListFilters = {
  discount: { gt: 1 },
  ...PROMO_LIST_FILTER
};

export interface InitialProductList {
  key: string;
  products: unknown[];
  pagination: {
    page: number;
    pageCount: number;
    pageSize: number;
    total: number;
  };
}

// `field` is the dotted product path the landing fixes; its condition replaces any URL one.
export interface LandingFilter {
  field: string;
  operator: "eq" | "containsi" | "lte" | "in";
  value: string | number | boolean | readonly string[];
}

interface ListFiltersInput {
  category?: string | null;
  type?: string | null;
  subtype?: string | null;
  brandSlug?: string | null;
  defaultFilter?: ListFilters;
  urlFilters?: ListFilters;
  landing?: LandingFilter | null;
}

export const FILTER_FIELDS = new Set([
  "documentId",
  "and",
  "or",
  "not",
  "createdAt",
  "updatedAt",
  "publishedAt",
  "likes",
  "ratingAverage",
  "ratingCount",
  "price",
  "discount",
  "previewImage",
  "numberOf",
  "category",
  "product",
  "brand",
  "name",
  "descriptions",
  "details",
  "gallery",
  "slug",
  "compositeId",
  "odId",
  "additionalInfo",
  "productOdId",
  "currentProduct",
  "type",
  "subtype",
  "country",
  "descriptionMarkdown",
  "packWeight"
]);

const isOwnObject = (value: unknown): value is Record<string, any> =>
  Object.prototype.toString.call(value) === "[object Object]";
const hasOwn = (target: object, key: string) =>
  Object.prototype.hasOwnProperty.call(target, key);

const NUMERIC_FIELDS = new Set([
  "likes",
  "ratingAverage",
  "ratingCount",
  "price",
  "discount",
  "numberOf",
  "odId",
  "productOdId",
  "packWeight",
  "size",
  "cartridgeMl",
  "resistanceOhm"
]);

const LIST_OPERATORS = new Set(["in", "notIn", "between"]);

export const isListField = (name: string) =>
  LIST_OPERATORS.has(name.slice(name.lastIndexOf(".") + 1));

const sameOption = (a: unknown, b: unknown) =>
  a !== undefined && a !== null && String(a) === String(b);

const asList = (current: unknown) =>
  Array.isArray(current) ? current : current == null ? [] : [current];

export const isOptionChecked = (
  name: string,
  current: unknown,
  value: unknown
) =>
  isListField(name)
    ? asList(current).some((item) => sameOption(item, value))
    : sameOption(Array.isArray(current) ? current.at(-1) : current, value);

export const toggleOption = (
  name: string,
  current: unknown,
  value: unknown
) => {
  const checked = isOptionChecked(name, current, value);
  if (!isListField(name)) return checked ? undefined : value;
  const next = checked
    ? asList(current).filter((item) => !sameOption(item, value))
    : [...asList(current), value];
  return next.length ? next : undefined;
};

export const isNumericFilterPath = (key: string) => {
  const path = key.split(".");
  return NUMERIC_FIELDS.has(path.length > 1 ? path[path.length - 2] : path[0]);
};

export const asNumericValue = (raw: string) =>
  /^-?\d+(\.\d+)?$/.test(raw.trim()) ? Number(raw.trim()) : raw;

const parseValue = (raw: string, numeric: boolean) => {
  const value = raw.trim();
  if (value === "true") return true;
  if (value === "false") return false;
  return numeric ? asNumericValue(value) : value;
};

// The keys come straight from the URL: anything that is not a product field,
// or that names a member of Object.prototype, is dropped.
const RENAMED_PARAMS = new Map([
  ["currentProduct.tobacco.weights.size.in", "packWeight.in"]
]);

export const dropRenamedParams = (params: URLSearchParams, name: string) => {
  RENAMED_PARAMS.forEach((current, old) => {
    if (current === name) params.delete(old);
  });
};

export const parseFilterParams = (
  entries: Iterable<[string, string]>
): ListFilters => {
  const result: Record<string, any> = {};
  const renamed = Array.from(entries, ([key, value]): [string, string] => [
    RENAMED_PARAMS.get(key) ?? key,
    value
  ]);
  for (const [key, value] of Array.from(new Map(renamed))) {
    const path = key.split(".");
    if (
      !FILTER_FIELDS.has(path[0]) ||
      path.some((part) => part === "prototype" || part in Object.prototype)
    ) {
      continue;
    }
    const numeric = isNumericFilterPath(key);
    const last = path.pop() as string;
    let branch = result;
    for (const part of path) {
      if (!hasOwn(branch, part) || !isOwnObject(branch[part])) {
        branch[part] = {};
      }
      branch = branch[part];
    }
    const values = value.split(",").map((part) => parseValue(part, numeric));
    branch[last] = LIST_OPERATORS.has(last)
      ? values
      : values[values.length - 1];
  }
  return result;
};

export const PAGE_PARAM = "page";

// A new parameter a listing reads belongs here, or the middleware drops it.
export const LISTING_QUERY_KEYS: readonly string[] = [
  PAGE_PARAM,
  SORT_PARAM,
  ...FILTER_FIELDS
];

export const hasListingQuery = (search: URLSearchParams) =>
  LISTING_QUERY_KEYS.some((key) => search.has(key)) ||
  Object.keys(parseFilterParams(search)).length > 0;

const COUNTED_LIST_OPERATORS = new Set(["in", "notIn"]);

export const appliedFilterCount = (entries: Iterable<[string, string]>) => {
  let count = 0;
  for (const [key, value] of Array.from(new Map(entries))) {
    const path = key.split(".");
    if (!FILTER_FIELDS.has(path[0]) || !value.trim()) continue;
    count += COUNTED_LIST_OPERATORS.has(path[path.length - 1])
      ? value.split(",").filter((part) => part.trim()).length
      : 1;
  }
  return count;
};

export type SearchParams = Record<string, string | string[] | undefined>;

export const searchParamFilters = (searchParams: SearchParams = {}) =>
  parseFilterParams(
    Object.entries(searchParams).flatMap(([key, value]) => {
      const last = Array.isArray(value) ? value.at(-1) : value;
      return typeof last === "string" ? [[key, last] as [string, string]] : [];
    })
  );

const flattenFilters = (value: unknown, prefix: string): [string, string][] => {
  if (Array.isArray(value)) {
    return value.length ? [[prefix, value.join(",")]] : [];
  }
  if (isOwnObject(value)) {
    return Object.entries(value).flatMap(([key, child]) =>
      flattenFilters(child, prefix ? `${prefix}.${key}` : key)
    );
  }
  return value === undefined || value === null || value === ""
    ? []
    : [[prefix, String(value)]];
};

const canonical = (value: unknown): unknown =>
  isOwnObject(value)
    ? Object.keys(value)
        .sort()
        .map((key) => [key, canonical(value[key])])
    : Array.isArray(value)
      ? value.map(canonical)
      : value;

export const sameFilters = (a: ListFilters, b: ListFilters) =>
  JSON.stringify(canonical(a)) === JSON.stringify(canonical(b));

export const PRICE_BETWEEN = "price.between";
export const PRICE_FROM = "price.gte";

// The slider's top end means "no upper limit": stored slider maximums go
// stale as prices change, and a hard cap would hide the dearest products.
export const priceRangeFilter = (
  [from, to]: number[],
  min: number,
  max: number
) => {
  if (to < max) return { between: [from, to], gte: undefined };
  return { between: undefined, gte: from > min ? from : undefined };
};

export const priceRangeValue = (
  price: { between?: unknown; gte?: unknown } | undefined,
  max: number
) => {
  const between = asList(price?.between).map(Number);
  if (between.length === 2 && between.every(Number.isFinite)) return between;
  const from = Number(price?.gte);
  return price?.gte != null && Number.isFinite(from) ? [from, max] : undefined;
};

export const withFilterParams = (search: string, filters: ListFilters) => {
  const params = new URLSearchParams(search);
  for (const key of Array.from(params.keys())) {
    if (key === "page" || FILTER_FIELDS.has(key.split(".")[0])) {
      params.delete(key);
    }
  }
  for (const [key, value] of flattenFilters(filters, "")) {
    if (FILTER_FIELDS.has(key.split(".")[0])) params.set(key, value);
  }
  return params;
};

const withCondition = (
  target: Record<string, any>,
  [key, ...rest]: string[],
  condition: Record<string, unknown>
): Record<string, any> => ({
  ...target,
  [key]: rest.length
    ? withCondition(
        isOwnObject(target[key]) ? target[key] : {},
        rest,
        condition
      )
    : condition
});

export const applyLandingFilter = (
  filters: ListFilters,
  landing?: LandingFilter | null
): ListFilters =>
  landing
    ? withCondition(filters, landing.field.split("."), {
        [landing.operator]: landing.value
      })
    : filters;

export const buildListFilters = ({
  category,
  type,
  subtype,
  brandSlug,
  defaultFilter,
  urlFilters,
  landing
}: ListFiltersInput): ListFilters => {
  const filters: ListFilters = {
    category: { name: { eq: category } },
    type: { slugType: { eq: type } },
    ...(subtype ? { subtype: { slug: { eq: subtype } } } : {}),
    ...(brandSlug ? { brand: { slug: { eq: brandSlug } } } : {}),
    ...defaultFilter,
    ...urlFilters
  };
  const defaultName = (defaultFilter?.category as any)?.name;
  if (isOwnObject(defaultName)) {
    const urlName = (urlFilters?.category as any)?.name;
    filters.category = {
      ...(isOwnObject(urlFilters?.category) ? urlFilters.category : {}),
      name: { ...(isOwnObject(urlName) ? urlName : {}), ...defaultName }
    };
  }
  if (subtype) filters.subtype = { slug: { eq: subtype } };
  return applyLandingFilter(filters, landing);
};

export const listKey = (
  locale: string,
  filters: ListFilters,
  sort = "recommended"
) =>
  JSON.stringify(
    sort === "recommended" ? [locale, filters] : [locale, filters, sort]
  );

const MAX_LIST_PAGE = 9999;

export const parseListPage = (value: unknown) => {
  const last = Array.isArray(value) ? value.at(-1) : value;
  if (typeof last !== "string" || !/^[1-9]\d*$/.test(last)) return 1;
  const page = Number(last);
  return page <= MAX_LIST_PAGE ? page : 1;
};
