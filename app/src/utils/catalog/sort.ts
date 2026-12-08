export const SORT_PARAM = "sort";

export const SORT_OPTIONS = [
  "recommended",
  "cheap",
  "expensive",
  "new",
  "popular"
] as const;

export type SortOption = (typeof SORT_OPTIONS)[number];

export const DEFAULT_SORT: SortOption = "recommended";

const SORT_ORDERS: Record<SortOption, string[]> = {
  recommended: ["numberOf:desc", "createdAt:desc"],
  cheap: ["price:asc", "createdAt:desc"],
  expensive: ["price:desc", "createdAt:desc"],
  new: ["createdAt:desc"],
  popular: ["likes:desc", "createdAt:desc"]
};

export const parseSort = (value: unknown): SortOption => {
  const last = Array.isArray(value) ? value.at(-1) : value;
  return SORT_OPTIONS.includes(last as SortOption)
    ? (last as SortOption)
    : DEFAULT_SORT;
};

export const sortOrder = (option: SortOption) =>
  option === DEFAULT_SORT ? undefined : SORT_ORDERS[option];

export const sortFields = (option: SortOption) => SORT_ORDERS[option];

export const isAllowedSortOrder = (value: unknown) =>
  Array.isArray(value) &&
  Object.values(SORT_ORDERS).some(
    (order) =>
      order.length === value.length &&
      order.every((field, index) => field === value[index])
  );

export const currentSort = () =>
  typeof window === "undefined"
    ? DEFAULT_SORT
    : parseSort(new URLSearchParams(window.location.search).getAll(SORT_PARAM));
