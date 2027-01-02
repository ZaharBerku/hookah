import {
  HttpLink,
  ApolloClient,
  InMemoryCache,
  type ApolloQueryResult
} from "@apollo/client";
import { setContext } from "@apollo/client/link/context";
import { type DocumentNode, print } from "graphql";

import {
  type CatalogReadOptions,
  catalogRead,
  catalogReadResult,
  currentFillRevision,
  productPageTag
} from "@/lib/catalogRead";
import { CATALOG_GRAPHQL_PATH, fetchCatalogRead } from "@/lib/catalogTransport";
import { waitForRead } from "@/lib/withTimeout";
import { getLocale } from "@/utils/helpers";
import { compactImages } from "@/utils/helpers/cmsImage";

const STRAPI_URL = process.env.STRAPI_URL || "http://127.0.0.1:1337";

const token = process.env.API_TOKEN;

const httpLink = new HttpLink({
  uri: `${STRAPI_URL}${CATALOG_GRAPHQL_PATH}`,
  fetch: fetchCatalogRead,
  fetchOptions: { cache: "no-store" }
});

const authLink = setContext((_, { headers }) => {
  return {
    headers: {
      ...headers,
      authorization: token ? `Bearer ${token}` : ""
    }
  };
});

const catalogClient = new ApolloClient({
  cache: new InMemoryCache(),
  link: authLink.concat(httpLink),
  defaultOptions: {
    query: { fetchPolicy: "no-cache", errorPolicy: "none" }
  }
});

// Apollo shares identical in-flight queries regardless of headers, so a fill for one publication
// must not join a fill for another; the reader already shares fills per publication.
const fillContext = () => {
  const revision = currentFillRevision();
  return revision
    ? {
        queryDeduplication: false,
        headers: { "x-catalog-revision": revision }
      }
    : undefined;
};

const queryCatalog = async (
  query: DocumentNode,
  variables: Record<string, unknown>,
  signal?: AbortSignal
) => {
  const context = fillContext();
  if (!signal) return catalogClient.query({ query, variables, context });
  signal.throwIfAborted();
  let subscription: { unsubscribe(): void } | undefined;
  try {
    // Unsubscribing the last observer cancels Apollo's shared HTTP request.
    const read = new Promise<ApolloQueryResult<any>>((resolve, reject) => {
      subscription = catalogClient
        .watchQuery({ query, variables, fetchPolicy: "no-cache", context })
        .subscribe({ next: resolve, error: reject });
    });
    return await waitForRead(read, signal);
  } finally {
    subscription?.unsubscribe();
  }
};

// Catalog queries ask for collections; a missing one is an incomplete answer, never an absence.
const isComplete = (data: Record<string, unknown>) =>
  Object.values(data).every(
    (value) =>
      value !== null &&
      value !== undefined &&
      (typeof value !== "object" ||
        !("data" in value) ||
        Array.isArray((value as { data: unknown }).data))
  );

export const fetchCatalogData = async (
  query: DocumentNode,
  variables: Record<string, unknown>,
  signal?: AbortSignal
) => {
  const { data, errors } = await queryCatalog(query, variables, signal);
  if (errors?.length || !data || !isComplete(data)) {
    throw new Error("Strapi returned no catalog data");
  }
  return compactImages(data);
};

type ReadSettings = Pick<
  CatalogReadOptions<any>,
  | "scopes"
  | "pageTags"
  | "signal"
  | "storeWhen"
  | "identities"
  | "fresh"
  | "waitForState"
  | "waitForLoad"
>;

const hasRows = (data: Record<string, any>) =>
  Object.values(data ?? {}).some((value) =>
    Array.isArray(value)
      ? value.length > 0
      : Array.isArray(value?.data) && value.data.length > 0
  );

const PROJECTION_SLOTS = 1024;

// Spreads every input bit over the low bits that pick a slot.
const mix = (hash: number) => {
  hash = Math.imul(hash ^ (hash >>> 16), 0x85ebca6b);
  hash = Math.imul(hash ^ (hash >>> 13), 0xc2b2ae35);
  return (hash ^ (hash >>> 16)) >>> 0;
};

// Two independent slots per list, so a list is displaced only when both hold other lists.
const slotsOf = (text: string) => {
  let first = 0;
  let second = 2166136261;
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index);
    first = (Math.imul(31, first) + code) >>> 0;
    second = Math.imul(second ^ code, 16777619) >>> 0;
  }
  const a = mix(first) % PROJECTION_SLOTS;
  const b = mix(second) % PROJECTION_SLOTS;
  return [a, b === a ? (a + 1) % PROJECTION_SLOTS : b].map((slot) => [
    "catalog-projection",
    String(slot)
  ]);
};

// An empty answer is stored only for a key that had one before, so arbitrary slugs add no entries;
// lists filtered from the URL (`projection`) share a fixed number of entries.
export const cachedQuery = async ({
  query,
  variables = {},
  projection = false,
  ...settings
}: {
  query: DocumentNode;
  variables?: Record<string, unknown>;
  projection?: boolean;
} & ReadSettings) => {
  const key = [print(query), JSON.stringify(variables)];
  const id = JSON.stringify(key);
  const slots = projection ? slotsOf(id) : undefined;
  const {
    value: data,
    current,
    confirmed
  } = await catalogReadResult({
    storeWhen: (value) => (hasRows(value) ? "store" : "known"),
    ...settings,
    ...(slots ? { key: slots[0], slots, id } : { key }),
    load: (signal) => fetchCatalogData(query, variables, signal)
  });
  return { data, loading: false, stale: !current || !confirmed };
};

// A product read by its URL id: refreshed with that product, stored as missing only once it existed.
export const productReadSettings = (
  locale: "uk" | "ru",
  compositeId: string
): ReadSettings => ({
  scopes: [{ c: compositeId }],
  identities: () => [`${locale}:${compositeId}`],
  pageTags: [productPageTag(compositeId)],
  storeWhen: (data) => (data?.products?.data?.length ? "store" : "known")
});

// One cache entry for a result assembled from several requests.
export const cachedCatalog = <T,>(
  key: string[],
  load: (signal: AbortSignal) => Promise<T>,
  settings: ReadSettings = {}
) => catalogRead<T>({ ...settings, key, load });

export const getCachedQuery = ({
  params,
  variables,
  ...rest
}: {
  params: { locale: "uk" | "ru" };
  query: DocumentNode;
  variables?: Record<string, unknown>;
} & ReadSettings) =>
  cachedQuery({
    ...rest,
    variables: { locale: getLocale(params), ...variables }
  });
