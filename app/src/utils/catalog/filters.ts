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

const parseValue = (raw: string) => {
  const value = raw.trim();
  if (value === "true") return true;
  if (value === "false") return false;
  const number = parseFloat(value);
  return isNaN(number) ? value : number;
};

export const parseFilterParams = (
  entries: Iterable<[string, string]>
): ListFilters => {
  const result: Record<string, any> = {};
  for (const [key, value] of Object.entries(Object.fromEntries(entries))) {
    const path = key.split(".");
    path.reduce((branch, part, index) => {
      if (index === path.length - 1) {
        branch[part] = value.split(",").map(parseValue);
      } else {
        branch[part] = branch[part] || {};
      }
      return branch[part];
    }, result);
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

export const listKey = (locale: string, filters: ListFilters) =>
  JSON.stringify([locale, filters]);
