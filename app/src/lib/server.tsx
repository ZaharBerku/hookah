import {
  HttpLink,
  ApolloClient,
  InMemoryCache,
  type ApolloQueryResult
} from "@apollo/client";
import { setContext } from "@apollo/client/link/context";
import { type DocumentNode, print } from "graphql";
import { unstable_cache } from "next/cache";

import { CATALOG_CACHE_TAG, CATALOG_CACHE_VERSION } from "@/lib/catalogCache";
import { CATALOG_GRAPHQL_PATH, fetchCatalog } from "@/lib/catalogTransport";
import { waitForRead } from "@/lib/withTimeout";
import { getLocale } from "@/utils/helpers";

const STRAPI_URL = process.env.STRAPI_URL || "http://127.0.0.1:1337";

const token = process.env.API_TOKEN;

const httpLink = new HttpLink({
  uri: `${STRAPI_URL}${CATALOG_GRAPHQL_PATH}`,
  fetch: fetchCatalog,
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

const queryCatalog = async (
  query: DocumentNode,
  variables: Record<string, unknown>,
  signal?: AbortSignal
) => {
  if (!signal) return catalogClient.query({ query, variables });
  signal.throwIfAborted();
  let subscription: { unsubscribe(): void } | undefined;
  try {
    // Unsubscribing the last observer cancels Apollo's shared HTTP request.
    const read = new Promise<ApolloQueryResult<any>>((resolve, reject) => {
      subscription = catalogClient
        .watchQuery({ query, variables, fetchPolicy: "no-cache" })
        .subscribe({ next: resolve, error: reject });
    });
    return await waitForRead(read, signal);
  } finally {
    subscription?.unsubscribe();
  }
};

export const fetchCatalogData = async (
  query: DocumentNode,
  variables: Record<string, unknown>,
  signal?: AbortSignal
) => {
  const { data, errors } = await queryCatalog(query, variables, signal);
  if (errors?.length || !data) {
    throw new Error("Strapi returned no catalog data");
  }
  return data;
};

const CACHE_OPTIONS = { revalidate: false as const, tags: [CATALOG_CACHE_TAG] };

// Production invalidations do not refresh the Preview Data Cache.
const previewDeployment =
  process.env.VERCEL_ENV === "preview"
    ? process.env.VERCEL_DEPLOYMENT_ID ??
      process.env.VERCEL_URL ??
      process.env.VERCEL_GIT_COMMIT_SHA
    : undefined;

const cacheKey = (parts: string[]) => [
  CATALOG_CACHE_VERSION,
  STRAPI_URL,
  ...(previewDeployment ? ["preview", previewDeployment] : []),
  ...parts
];

// unstable_cache also keys on the callback's source, which minification makes
// different in every route bundle; a fixed source lets all routes share one entry.
const catalogCache = <T,>(key: string[], load: () => Promise<T>) =>
  unstable_cache(
    Object.assign(() => load(), { toString: () => "strapi-catalog" }),
    [JSON.stringify(cacheKey(key))],
    CACHE_OPTIONS
  )();

// unstable_cache stores only resolved values, so a failed request is never cached.
export const cachedQuery = async ({
  query,
  variables = {},
  signal
}: {
  query: DocumentNode;
  variables?: Record<string, unknown>;
  signal?: AbortSignal;
}) => {
  const data = await catalogCache(
    [print(query), JSON.stringify(variables)],
    () => fetchCatalogData(query, variables, signal)
  );
  return { data, loading: false };
};

// One cache entry for a result assembled from several uncached requests.
export const cachedCatalog = <T,>(key: string[], load: () => Promise<T>) =>
  catalogCache(key, load);

export const getCachedQuery = ({
  params,
  query,
  variables,
  signal
}: {
  params: { locale: "uk" | "ru" };
  query: DocumentNode;
  variables?: Record<string, unknown>;
  signal?: AbortSignal;
}) =>
  cachedQuery({
    query,
    signal,
    variables: { locale: getLocale(params), ...variables }
  });
