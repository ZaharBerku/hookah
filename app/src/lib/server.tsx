import { HttpLink, ApolloClient, InMemoryCache } from "@apollo/client";
import { setContext } from "@apollo/client/link/context";
import { type DocumentNode, print } from "graphql";
import { unstable_cache } from "next/cache";

import { CATALOG_CACHE_TAG, CATALOG_CACHE_VERSION } from "@/lib/catalogCache";
import { getLocale } from "@/utils/helpers";

const STRAPI_URL = process.env.STRAPI_URL || "http://127.0.0.1:1337";

const token = process.env.API_TOKEN;

const httpLink = new HttpLink({
  uri: `${STRAPI_URL}/graphql`,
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

export const fetchCatalogData = async (
  query: DocumentNode,
  variables: Record<string, unknown>
) => {
  const { data, errors } = await catalogClient.query({ query, variables });
  if (errors?.length || !data) {
    throw new Error("Strapi returned no catalog data");
  }
  return data;
};

const CACHE_OPTIONS = { revalidate: false as const, tags: [CATALOG_CACHE_TAG] };

const cacheKey = (parts: string[]) => [
  CATALOG_CACHE_VERSION,
  STRAPI_URL,
  ...parts
];

// A page and its metadata miss the cache together, possibly from two copies of
// this module, so the request in flight is shared through the process global.
const inFlight: Map<string, Promise<unknown>> = ((
  global as any
).__strapiCatalogInFlight ??= new Map());

const sharedLoad = <T,>(id: string, load: () => Promise<T>): Promise<T> => {
  const pending = inFlight.get(id);
  if (pending) return pending as Promise<T>;
  const promise = load().finally(() => inFlight.delete(id));
  inFlight.set(id, promise);
  return promise;
};

// unstable_cache also keys on the callback's source, which minification makes
// different in every route bundle; a fixed source lets all routes share one entry.
const catalogCache = <T,>(key: string[], load: () => Promise<T>) => {
  const parts = cacheKey(key);
  const cached = () => sharedLoad(JSON.stringify(parts), load);
  return unstable_cache(
    Object.assign(cached, { toString: () => "strapi-catalog" }),
    parts,
    CACHE_OPTIONS
  )();
};

// unstable_cache stores only resolved values, so a failed request is never cached.
export const cachedQuery = async ({
  query,
  variables = {}
}: {
  query: DocumentNode;
  variables?: Record<string, unknown>;
}) => {
  const data = await catalogCache(
    [print(query), JSON.stringify(variables)],
    () => fetchCatalogData(query, variables)
  );
  return { data, loading: false };
};

// One cache entry for a result assembled from several uncached requests.
export const cachedCatalog = <T,>(key: string[], load: () => Promise<T>) =>
  catalogCache(key, load);

export const getCachedQuery = ({
  params,
  query,
  variables
}: {
  params: { locale: "uk" | "ru" };
  query: DocumentNode;
  variables?: Record<string, unknown>;
}) =>
  cachedQuery({
    query,
    variables: { locale: getLocale(params), ...variables }
  });
