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
  currentFillRevision,
  productPageTag,
  productScope
} from "@/lib/catalogRead";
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

type ReadSettings = Pick<
  CatalogReadOptions<any>,
  "scopes" | "pageTags" | "signal" | "storeWhen"
>;

// The reader stores only resolved values, so a failed request is never cached.
export const cachedQuery = async ({
  query,
  variables = {},
  ...settings
}: {
  query: DocumentNode;
  variables?: Record<string, unknown>;
} & ReadSettings) => {
  const data = await catalogRead({
    ...settings,
    key: [print(query), JSON.stringify(variables)],
    load: (signal) => fetchCatalogData(query, variables, signal)
  });
  return { data, loading: false };
};

// A product read by its URL id: refreshed with that product, stored as missing only once it existed.
export const productReadSettings = (compositeId: string): ReadSettings => {
  const scope = productScope(compositeId);
  return {
    scopes: scope ? [scope] : [],
    pageTags: scope ? [productPageTag(scope.product)] : [],
    storeWhen: (data) => (data?.products?.data?.length ? "store" : "known")
  };
};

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
