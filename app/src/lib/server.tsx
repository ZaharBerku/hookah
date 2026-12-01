import { HttpLink, ApolloClient, InMemoryCache } from "@apollo/client";
import { setContext } from "@apollo/client/link/context";
import { registerApolloClient } from "@apollo/experimental-nextjs-app-support/rsc";
import { type DocumentNode, print } from "graphql";
import { unstable_cache } from "next/cache";

import { getLocale } from "@/utils/helpers";

const STRAPI_URL = process.env.STRAPI_URL || "http://127.0.0.1:1337";

const token = process.env.API_TOKEN;

export const CATALOG_REVALIDATE_SECONDS = 300;
export const CATALOG_CACHE_TAG = "strapi-catalog";

// Create an HttpLink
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

// Combine authLink and httpLink
const link = authLink.concat(httpLink);

export const { getClient } = registerApolloClient(() => {
  return new ApolloClient({
    cache: new InMemoryCache(),
    link,
    defaultOptions: {
      watchQuery: {
        fetchPolicy: "cache-and-network"
      },
      query: {
        fetchPolicy: "cache-first"
      }
    }
  });
});

export const getQuery = async ({ params, query, variables }: any) => {
  const locale = getLocale(params);
  return await getClient().query({
    query,
    variables: {
      locale,
      ...variables
    }
  });
};

const catalogClient = new ApolloClient({
  cache: new InMemoryCache(),
  link,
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

// unstable_cache stores only resolved values, so a failed request is retried
// on the next render while a stale entry keeps being served.
export const cachedQuery = async ({
  query,
  variables = {}
}: {
  query: DocumentNode;
  variables?: Record<string, unknown>;
}) => {
  const data = await unstable_cache(
    () => fetchCatalogData(query, variables),
    [STRAPI_URL, print(query), JSON.stringify(variables)],
    { revalidate: CATALOG_REVALIDATE_SECONDS, tags: [CATALOG_CACHE_TAG] }
  )();
  return { data, loading: false };
};

// unstable_cache answers with an expired entry and refreshes it in the background,
// so a product unpublished hours ago would still be served once; refetch instead.
export const freshCachedQuery = async ({
  query,
  variables = {}
}: {
  query: DocumentNode;
  variables?: Record<string, unknown>;
}) => {
  const entry = await unstable_cache(
    async () => ({
      data: await fetchCatalogData(query, variables),
      fetchedAt: Date.now()
    }),
    [STRAPI_URL, "fresh", print(query), JSON.stringify(variables)],
    { revalidate: CATALOG_REVALIDATE_SECONDS, tags: [CATALOG_CACHE_TAG] }
  )();
  const age = Date.now() - entry.fetchedAt;
  if (age < CATALOG_REVALIDATE_SECONDS * 1000) {
    return { data: entry.data, loading: false };
  }
  try {
    return { data: await fetchCatalogData(query, variables), loading: false };
  } catch (error) {
    console.error("Serving an expired catalog entry, Strapi failed", error);
    return { data: entry.data, loading: false };
  }
};

export const getFreshCachedQuery = ({
  params,
  query,
  variables
}: {
  params: { locale: "uk" | "ru" };
  query: DocumentNode;
  variables?: Record<string, unknown>;
}) =>
  freshCachedQuery({
    query,
    variables: { locale: getLocale(params), ...variables }
  });

// One cache entry for a result assembled from several uncached requests.
export const cachedCatalog = <T,>(key: string[], load: () => Promise<T>) =>
  unstable_cache(load, [STRAPI_URL, ...key], {
    revalidate: CATALOG_REVALIDATE_SECONDS,
    tags: [CATALOG_CACHE_TAG]
  })();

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
