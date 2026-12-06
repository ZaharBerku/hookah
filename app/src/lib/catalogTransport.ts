export const CATALOG_GRAPHQL_PATH = "/graphql?storefront=catalog";
const READ_TIMEOUT_MS = 20_000;

// The project's DOM typings predate AbortSignal.any in the server runtime.
const signals = AbortSignal as typeof AbortSignal & {
  any(signals: AbortSignal[]): AbortSignal;
};

export const fetchCatalog: typeof fetch = (input, init) => {
  const deadline = AbortSignal.timeout(READ_TIMEOUT_MS);
  const parent =
    init?.signal ?? (input instanceof Request ? input.signal : undefined);
  const signal = parent ? signals.any([deadline, parent]) : deadline;
  return fetch(input, { ...init, signal });
};
