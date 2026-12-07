import type { ApolloError, ServerError } from "@apollo/client";

const REJECTED_CODES = new Set<unknown>([
  "BAD_USER_INPUT",
  "GRAPHQL_VALIDATION_FAILED"
]);

const rejectedCode = (errors: unknown): string | undefined =>
  Array.isArray(errors)
    ? errors
        .map((error) => error?.extensions?.code)
        .find((code) => REJECTED_CODES.has(code))
    : undefined;

const readFailure = (error: unknown) => {
  const { graphQLErrors, networkError } = (error ?? {}) as Partial<ApolloError>;
  const { statusCode, result } = (networkError ?? {}) as Partial<ServerError>;
  const code =
    rejectedCode(graphQLErrors) ??
    rejectedCode((result as { errors?: unknown } | undefined)?.errors);
  return { statusCode, code };
};

export const isRejectedQuery = (error: unknown): boolean => {
  const { statusCode, code } = readFailure(error);
  return statusCode === 400 || code !== undefined;
};

export const describeRejection = (error: unknown): string => {
  const { statusCode, code } = readFailure(error);
  return `status ${statusCode ?? "n/a"}, code ${code ?? "n/a"}`;
};
