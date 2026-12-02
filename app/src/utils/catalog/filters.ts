export type ListFilters = Record<string, unknown>;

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

interface ListFiltersInput {
  category?: string | null;
  type?: string | null;
  brandSlug?: string | null;
  defaultFilter?: ListFilters;
  urlFilters?: ListFilters;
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
  "country",
  "descriptionMarkdown"
]);

const isOwnObject = (value: unknown): value is Record<string, any> =>
  Object.prototype.toString.call(value) === "[object Object]";
const hasOwn = (target: object, key: string) =>
  Object.prototype.hasOwnProperty.call(target, key);

const parseValue = (raw: string) => {
  const value = raw.trim();
  if (value === "true") return true;
  if (value === "false") return false;
  const number = parseFloat(value);
  return isNaN(number) ? value : number;
};

// The keys come straight from the URL: anything that is not a product field,
// or that names a member of Object.prototype, is dropped.
export const parseFilterParams = (
  entries: Iterable<[string, string]>
): ListFilters => {
  const result: Record<string, any> = {};
  for (const [key, value] of Array.from(new Map(entries))) {
    const path = key.split(".");
    if (
      !FILTER_FIELDS.has(path[0]) ||
      path.some((part) => part === "prototype" || part in Object.prototype)
    ) {
      continue;
    }
    const last = path.pop() as string;
    let branch = result;
    for (const part of path) {
      if (!hasOwn(branch, part) || !isOwnObject(branch[part])) {
        branch[part] = {};
      }
      branch = branch[part];
    }
    branch[last] = value.split(",").map(parseValue);
  }
  return result;
};

export const buildListFilters = ({
  category,
  type,
  brandSlug,
  defaultFilter,
  urlFilters
}: ListFiltersInput): ListFilters => ({
  category: { name: { eq: category } },
  type: { slugType: { eq: type } },
  ...(brandSlug ? { brand: { slug: { eq: brandSlug } } } : {}),
  ...defaultFilter,
  ...urlFilters
});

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
