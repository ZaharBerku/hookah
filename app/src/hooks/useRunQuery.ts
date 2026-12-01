"use client";

import { useApolloClient } from "@apollo/client";
import { useCallback } from "react";

import type { RunQuery } from "@/utils/catalog/productPage";

export const useRunQuery = (): RunQuery => {
  const client = useApolloClient();
  return useCallback(
    async (query, variables) =>
      (await client.query({ query, variables, fetchPolicy: "network-only" }))
        .data,
    [client]
  );
};
