"use client";

import { HttpLink, ApolloLink } from "@apollo/client";
import { setContext } from "@apollo/client/link/context";
import {
  NextSSRApolloClient,
  ApolloNextAppProvider,
  NextSSRInMemoryCache,
  SSRMultipartLink
} from "@apollo/experimental-nextjs-app-support/ssr";
import { getOperationAST } from "graphql";
import { PropsWithChildren } from "react";

import { CATALOG_GRAPHQL_PATH, fetchCatalog } from "@/lib/catalogTransport";
import { PUBLIC_GRAPHQL_PATH } from "@/lib/publicGraphql";
import { compactImages } from "@/utils/helpers/cmsImage";

export function makeServerLink() {
  const STRAPI_URL = process.env.STRAPI_URL || "http://127.0.0.1:1337";
  const httpLink = ApolloLink.split(
    ({ query }) => getOperationAST(query)?.operation !== "mutation",
    new HttpLink({
      uri: `${STRAPI_URL}${CATALOG_GRAPHQL_PATH}`,
      fetch: fetchCatalog
    }),
    new HttpLink({ uri: `${STRAPI_URL}/graphql` })
  );
  const authLink = setContext((_, { headers }) => {
    const token = process.env.API_TOKEN;
    return {
      headers: {
        ...headers,
        authorization: token ? `Bearer ${token}` : ""
      }
    };
  });
  const compactLink = new ApolloLink((operation, forward) =>
    forward(operation).map((result) =>
      result.data ? { ...result, data: compactImages(result.data) } : result
    )
  );
  return ApolloLink.from([
    new SSRMultipartLink({
      stripDefer: true
    }),
    compactLink,
    authLink.concat(httpLink)
  ]);
}

function makeClient() {
  return new NextSSRApolloClient({
    cache: new NextSSRInMemoryCache(),
    link:
      typeof window === "undefined"
        ? makeServerLink()
        : new HttpLink({ uri: PUBLIC_GRAPHQL_PATH }),
    defaultOptions: {
      watchQuery: {
        fetchPolicy: "cache-and-network"
      },
      query: {
        fetchPolicy: "cache-first"
      }
    }
  });
}

export function ApolloWrapper({ children }: PropsWithChildren) {
  return (
    <ApolloNextAppProvider makeClient={makeClient}>
      {children}
    </ApolloNextAppProvider>
  );
}
