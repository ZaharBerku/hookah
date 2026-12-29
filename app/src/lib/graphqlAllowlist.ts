import { GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY } from "@/query/accessory";
import { GET_BONG_BY_PRODUCT_OD_ID_QUERY } from "@/query/bongProduct";
import { GET_FILTER_QUERY } from "@/query/filter";
import { GET_HOOKAHS_BY_PRODUCT_OD_ID_QUERY } from "@/query/hookah";
import { GET_POD_BY_PRODUCT_OD_ID_QUERY } from "@/query/podProduct";
import { CHECK_PROMOCODE } from "@/query/promocode";
import { GET_PRODUCT_REVIEWS_QUERY } from "@/query/reviews";
import {
  GET_ALL_PRODUCTS_BY_NAME_QUERY,
  GET_DISCOUNT_PRODUCTS_QUERY,
  GET_NEW_PRODUCTS_QUERY,
  GET_PRODUCTS_BY_COMPOSITE_ID_QUERY,
  GET_PRODUCTS_BY_OD_ID_QUERY,
  GET_PRODUCTS_ORDER_QUERY,
  GET_PRODUCTS_QUERY,
  GET_PRODUCTS_RANGE_QUERY,
  PRODUCTS_ORDER_LIMIT,
  GET_TOP_PRODUCTS_QUERY,
  SEARCH_PRODUCTS_QUERY,
  CHANGE_LIKES_MUTATION
} from "@/query/schema";
import { DocumentNode, getOperationAST, parse, print, visit } from "graphql";

import { MAX_FAVORITES } from "@/lib/likes";
import previousDocuments from "@/lib/previousGraphqlDocuments.json";
import { buildListFilters, sameFilters } from "@/utils/catalog/filters";
import { listSplit, splitFilters } from "@/utils/catalog/productPage";
import { MAX_REVIEW_OD_ID } from "@/utils/catalog/reviews";
import { isAllowedSortOrder } from "@/utils/catalog/sort";
import { MAX_ORDER_ITEMS } from "@/utils/helpers/stock";
import { Category } from "@/utils/types/enum";

type Variables = Record<string, unknown>;

const isPlainObject = (value: unknown): value is Variables =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const hasOnlyKeys = (value: unknown, keys: string[]) =>
  isPlainObject(value) && Object.keys(value).every((key) => keys.includes(key));

// Tabs of an earlier release keep sending the size they knew.
const LIST_PAGE_SIZES: readonly number[] = [24, 48];
const MAX_RANGE_LIMIT = Math.max(...LIST_PAGE_SIZES);
const MAX_SEARCH_LIMIT = 24;

const isIntegerBetween = (value: unknown, min: number, max: number) =>
  Number.isInteger(value) &&
  (value as number) >= min &&
  (value as number) <= max;

const validateLikeDelta = (variables: Variables) =>
  hasOnlyKeys(variables, ["odId", "delta"]) &&
  isIntegerBetween(variables.odId, 0, Number.MAX_SAFE_INTEGER) &&
  (variables.delta === 1 || variables.delta === -1);

const validateFavorites = (variables: Variables) =>
  hasOnlyKeys(variables, ["locale", "odIds", "limit"]) &&
  (variables.locale === "uk" || variables.locale === "ru") &&
  Array.isArray(variables.odIds) &&
  variables.odIds.length > 0 &&
  variables.odIds.length <= MAX_FAVORITES &&
  variables.odIds.every((id) =>
    isIntegerBetween(id, 0, Number.MAX_SAFE_INTEGER)
  ) &&
  variables.limit === variables.odIds.length;

const hasValidSort = (variables: Variables) =>
  variables.sort === undefined || isAllowedSortOrder(variables.sort);

const validateProducts = (variables: Variables) => hasValidSort(variables);

const validateRange = (variables: Variables) =>
  hasOnlyKeys(variables, [
    "locale",
    "filters",
    "countFilters",
    "start",
    "limit",
    "sort"
  ]) &&
  hasValidSort(variables) &&
  isIntegerBetween(variables.start, 0, Number.MAX_SAFE_INTEGER) &&
  isIntegerBetween(variables.limit, 1, MAX_RANGE_LIMIT);

// Round-tripped like request variables, which drop undefined filter values.
const HOOKAH_ORDER = JSON.parse(
  JSON.stringify(
    splitFilters(
      buildListFilters({ category: Category.HOOKAH }),
      listSplit(Category.HOOKAH) ?? {}
    )
  )
);

const validateOrder = (variables: Variables) =>
  (variables.locale === "uk" || variables.locale === "ru") &&
  isPlainObject(variables.filters) &&
  isPlainObject(variables.countFilters) &&
  sameFilters(variables.filters, HOOKAH_ORDER.head) &&
  sameFilters(variables.countFilters, HOOKAH_ORDER.tail) &&
  hasOnlyKeys(variables, [
    "locale",
    "filters",
    "countFilters",
    "start",
    "limit"
  ]) &&
  isIntegerBetween(variables.start, 0, Number.MAX_SAFE_INTEGER) &&
  isIntegerBetween(variables.limit, 1, PRODUCTS_ORDER_LIMIT);

const validateReviews = (variables: Variables) =>
  hasOnlyKeys(variables, ["odId", "start", "limit"]) &&
  isIntegerBetween(variables.odId, 0, MAX_REVIEW_OD_ID) &&
  isIntegerBetween(variables.start, 0, 10000) &&
  isIntegerBetween(variables.limit, 1, 20);

const validateSearch = (variables: Variables) =>
  isIntegerBetween(variables.limit, 1, MAX_SEARCH_LIMIT);

type AllowedOperation = {
  document: DocumentNode;
  validate?: (variables: Variables) => boolean;
  checkoutRead?: (variables: unknown) => boolean;
  rateLimited?: boolean;
  automationOnly?: boolean;
  pageSized?: boolean;
};

const ALLOWED_OPERATIONS: AllowedOperation[] = [
  {
    document: GET_PRODUCTS_QUERY,
    validate: validateProducts,
    pageSized: true
  },
  { document: GET_PRODUCTS_RANGE_QUERY, validate: validateRange },
  { document: GET_PRODUCTS_ORDER_QUERY, validate: validateOrder },
  { document: GET_TOP_PRODUCTS_QUERY, pageSized: true },
  { document: GET_NEW_PRODUCTS_QUERY, pageSized: true },
  { document: GET_DISCOUNT_PRODUCTS_QUERY, pageSized: true },
  { document: GET_FILTER_QUERY },
  { document: SEARCH_PRODUCTS_QUERY, validate: validateSearch },
  { document: GET_ALL_PRODUCTS_BY_NAME_QUERY },
  {
    document: GET_PRODUCTS_BY_COMPOSITE_ID_QUERY,
    checkoutRead: (variables) =>
      isPlainObject(variables) &&
      (variables.locale === "uk" || variables.locale === "ru") &&
      Array.isArray(variables.compositeIds) &&
      variables.compositeIds.length <= MAX_ORDER_ITEMS &&
      variables.compositeIds.every(
        (id) => typeof id === "string" && id.length > 0 && id.length <= 200
      )
  },
  { document: GET_PRODUCTS_BY_OD_ID_QUERY, validate: validateFavorites },
  { document: GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY },
  { document: GET_BONG_BY_PRODUCT_OD_ID_QUERY },
  { document: GET_POD_BY_PRODUCT_OD_ID_QUERY },
  { document: GET_HOOKAHS_BY_PRODUCT_OD_ID_QUERY },
  { document: GET_PRODUCT_REVIEWS_QUERY, validate: validateReviews },
  {
    document: CHECK_PROMOCODE,
    checkoutRead: (variables) =>
      isPlainObject(variables) &&
      typeof variables.name === "string" &&
      variables.name.length > 0 &&
      variables.name.length <= 100
  },
  {
    document: CHANGE_LIKES_MUTATION,
    validate: validateLikeDelta,
    rateLimited: true
  }
];

const normalize = (document: DocumentNode) =>
  print(
    visit(document, {
      Field: (node) => (node.name.value === "__typename" ? null : undefined)
    })
  );

const allowlist = new Map<string, AllowedOperation>();

const declaresPageSize = (document: DocumentNode) =>
  getOperationAST(document)?.variableDefinitions?.some(
    ({ variable }) => variable.name.value === "pageSize"
  ) ?? false;

// Earlier listing documents carry their page size in the text instead of a variable.
const checkPageSize = (
  document: DocumentNode,
  operation: AllowedOperation
): AllowedOperation => {
  const { validate } = operation;
  if (!operation.pageSized || !declaresPageSize(document)) return operation;
  return {
    ...operation,
    validate: (variables) =>
      LIST_PAGE_SIZES.includes(variables.pageSize as number) &&
      (validate?.(variables) ?? true)
  };
};

const allow = (document: DocumentNode, operation: AllowedOperation) => {
  const key = normalize(document);
  if (!allowlist.has(key)) {
    allowlist.set(key, { ...checkPageSize(document, operation), document });
  }
};

// Documents from before the `ProductCard` fragment spread `ProductAttributes` directly.
const withoutProductCard = (document: DocumentNode) =>
  visit(document, {
    FragmentDefinition(node) {
      if (node.name.value === "ProductCard") return null;
    },
    FragmentSpread(node) {
      if (node.name.value === "ProductCard")
        return { ...node, name: { ...node.name, value: "ProductAttributes" } };
    }
  });

// An open tab keeps sending an earlier deployment's documents until it reloads.
const byName = new Map(
  ALLOWED_OPERATIONS.map((operation) => [
    getOperationAST(operation.document)?.name?.value,
    operation
  ])
);
const earlier = Object.entries(
  previousDocuments as Record<string, string>
).flatMap(([name, text]) => {
  const operation = byName.get(name);
  return operation ? [{ operation, document: parse(text) }] : [];
});
for (const { operation, document } of [
  ...ALLOWED_OPERATIONS.map((operation) => ({
    operation,
    document: operation.document
  })),
  ...earlier
]) {
  allow(document, operation);
  allow(withoutProductCard(document), operation);
}

export const findAllowedGraphqlOperation = (
  query: unknown,
  variables: unknown = {}
): AllowedOperation | null => {
  if (typeof query !== "string" || !isPlainObject(variables ?? {})) {
    return null;
  }
  let document: DocumentNode;
  try {
    document = parse(query);
  } catch {
    return null;
  }
  const operation = allowlist.get(normalize(document));
  if (!operation) return null;
  if (
    operation.validate &&
    !operation.validate((variables ?? {}) as Variables)
  ) {
    return null;
  }
  return operation;
};

export const isAllowedGraphqlRequest = (query: unknown, variables?: unknown) =>
  findAllowedGraphqlOperation(query, variables) !== null;
