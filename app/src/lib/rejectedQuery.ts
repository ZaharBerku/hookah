import type { ApolloError, ServerError } from "@apollo/client";

const REJECTED_CODES = new Set<unknown>([
  "BAD_USER_INPUT",
  "GRAPHQL_VALIDATION_FAILED"
]);

const hasRejectedCode = (errors: unknown) =>
  Array.isArray(errors) &&
  errors.some((error) => REJECTED_CODES.has(error?.extensions?.code));

export const isRejectedQuery = (error: unknown): boolean => {
  const { graphQLErrors, networkError } = (error ?? {}) as Partial<ApolloError>;
  const { statusCode, result } = (networkError ?? {}) as Partial<ServerError>;
  return (
    statusCode === 400 ||
    hasRejectedCode(graphQLErrors) ||
    hasRejectedCode((result as { errors?: unknown } | undefined)?.errors)
  );
};
