export const CATALOG_GRAPHQL_PATH = "/graphql?storefront=catalog";
const READ_TIMEOUT_MS = 20_000;
const MAX_ATTEMPTS = 8;
const BACKOFF_MS = 200;
const MAX_WAIT_MS = 4000;
const JITTER = 0.5;
const MIN_ATTEMPT_MS = 500;
const BUSY_STATUSES = new Set([429, 503]);
const RESET_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "EPIPE",
  "UND_ERR_SOCKET",
  "UND_ERR_CLOSED"
]);

// The project's DOM typings predate AbortSignal.any in the server runtime.
const signals = AbortSignal as typeof AbortSignal & {
  any(signals: AbortSignal[]): AbortSignal;
};

type FetchInput = Parameters<typeof fetch>[0];
type FetchInit = Parameters<typeof fetch>[1];

const parentSignal = (input: FetchInput, init?: FetchInit) =>
  init?.signal ?? (input instanceof Request ? input.signal : undefined);

const withDeadline = (deadline: AbortSignal, parent?: AbortSignal | null) =>
  parent ? signals.any([deadline, parent]) : deadline;

export const fetchCatalog: typeof fetch = (input, init) =>
  fetch(input, {
    ...init,
    signal: withDeadline(
      AbortSignal.timeout(READ_TIMEOUT_MS),
      parentSignal(input, init)
    )
  });

export const isBusyStatus = (status: unknown) =>
  typeof status === "number" && BUSY_STATUSES.has(status);

export const isNetworkReset = (error: unknown) => {
  const { code, cause } = (error ?? {}) as { code?: unknown; cause?: any };
  return RESET_CODES.has(code as string) || RESET_CODES.has(cause?.code);
};

const retryAfterMs = (response: Response, now: number) => {
  const value = response.headers.get("retry-after")?.trim();
  if (!value) return 0;
  if (/^\d+$/.test(value)) return Number(value) * 1000;
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - now) : 0;
};

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const stop = () => {
      clearTimeout(timer);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal.aborted) stop();
    else signal.addEventListener("abort", stop, { once: true });
  });

type ReadFetchDeps = {
  fetch?: typeof fetch;
  now?: () => number;
  random?: () => number;
  sleep?: typeof pause;
};

/**
 * A catalog read that asks again while the CMS answers busy (503, 429) or resets the connection, with
 * jittered backoff that honours Retry-After, all within one deadline. The last busy answer is returned
 * when no further attempt fits.
 */
export const createCatalogReadFetch =
  ({
    fetch: send = (input, init) => fetch(input, init),
    now = Date.now,
    random = Math.random,
    sleep = pause
  }: ReadFetchDeps = {}) =>
  async (
    input: FetchInput,
    init?: FetchInit,
    { budgetMs = READ_TIMEOUT_MS }: { budgetMs?: number } = {}
  ): Promise<Response> => {
    const deadline = AbortSignal.timeout(budgetMs);
    const parent = parentSignal(input, init);
    const signal = withDeadline(deadline, parent);
    const repeatable =
      !(input instanceof Request) &&
      (init?.body === undefined ||
        init.body === null ||
        typeof init.body === "string");
    const started = now();
    let busy: (() => Response) | undefined;
    for (let attempt = 1; ; attempt++) {
      let response: Response | undefined;
      let failure: unknown;
      try {
        response = await send(input, { ...init, signal });
        if (isBusyStatus(response.status)) {
          const { status, statusText, headers } = response;
          const body = await response.text();
          busy = () => new Response(body, { status, statusText, headers });
        }
      } catch (error) {
        // A retry cut off by the deadline ends as the busy answer before it.
        if (busy && deadline.aborted && !parent?.aborted) return busy();
        if (signal.aborted || !isNetworkReset(error)) throw error;
        failure = error;
      }
      if (response && !isBusyStatus(response.status)) return response;
      const base = Math.min(
        MAX_WAIT_MS,
        Math.max(
          response ? retryAfterMs(response, now()) : 0,
          BACKOFF_MS * 2 ** (attempt - 1)
        )
      );
      const wait = Math.min(MAX_WAIT_MS, base * (1 + JITTER * random()));
      const fits =
        now() - started + wait + MIN_ATTEMPT_MS <= budgetMs &&
        attempt < MAX_ATTEMPTS &&
        repeatable;
      if (!fits) {
        if (busy) return busy();
        throw failure;
      }
      try {
        await sleep(wait, signal);
      } catch (error) {
        if (busy && deadline.aborted && !parent?.aborted) return busy();
        throw error;
      }
    }
  };

export const fetchCatalogRead = createCatalogReadFetch();
