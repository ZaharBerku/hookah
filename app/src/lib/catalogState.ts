import { waitUntil } from "@vercel/functions";

import { fetchCatalog } from "@/lib/catalogTransport";

export type Publication = [revision: number, token: string];

export type CatalogState = {
  epoch: string;
  revision: number;
  publishedAt: string;
  buckets: number;
  origin: Publication;
  all: Publication[];
  lists: Publication[];
  products: Record<string, Publication[]>;
};

export type CatalogCache = {
  fetchCacheKey(key: string): Promise<string>;
  get(key: string, ctx: Record<string, unknown>): Promise<any>;
  set(key: string, data: unknown, ctx: Record<string, unknown>): Promise<void>;
  resetRequestCache?(): void;
};

const STATE_PATH = "/api/storefront/catalog-state";
const FRESH_MS = 1000;
const COLD_FETCH_TIMEOUT_MS = 1500;
const CONFIRM_TIMEOUT_MS = 2000;
export const CACHE_ONE_YEAR = 31_536_000;

const STRAPI_URL = process.env.STRAPI_URL || "http://127.0.0.1:1337";

const isPublication = (value: unknown): value is Publication =>
  Array.isArray(value) &&
  value.length === 2 &&
  Number.isInteger(value[0]) &&
  typeof value[1] === "string" &&
  value[1].length > 0;

const isHistory = (value: unknown): value is Publication[] =>
  Array.isArray(value) && value.every(isPublication);

export const isCatalogState = (value: any): value is CatalogState =>
  typeof value?.epoch === "string" &&
  Number.isInteger(value.revision) &&
  typeof value.publishedAt === "string" &&
  Number.isInteger(value.buckets) &&
  value.buckets > 0 &&
  isPublication(value.origin) &&
  isHistory(value.all) &&
  value.all.length > 0 &&
  isHistory(value.lists) &&
  typeof value.products === "object" &&
  value.products !== null &&
  Object.values(value.products).every(isHistory);

const isNewer = (candidate: CatalogState, current?: CatalogState) =>
  !current ||
  candidate.epoch !== current.epoch ||
  candidate.revision > current.revision;

let memo: { state: CatalogState; at: number } | undefined;
let shared: CatalogState | undefined;
let requested = 0;
let applied = 0;
let refreshing: Promise<void> | undefined;
let lastFailureLog = 0;
let recent: { at: number; state: Promise<CatalogState> } | undefined;
const REUSE_MS = 100;

// A later request wins even with a lower revision, so a restored database is followed.
// A CMS without publications keeps every stored answer current, as before publications existed.
const LEGACY_STATE: CatalogState = {
  epoch: "legacy",
  revision: 0,
  publishedAt: new Date(0).toISOString(),
  buckets: 1,
  origin: [0, "legacy"],
  all: [[0, "legacy"]],
  lists: [],
  products: {}
};

const fetchState = async (timeoutMs: number) => {
  const ticket = ++requested;
  const response = await fetchCatalog(`${STRAPI_URL}${STATE_PATH}`, {
    headers: { authorization: `Bearer ${process.env.API_TOKEN ?? ""}` },
    cache: "no-store",
    redirect: "manual",
    signal: AbortSignal.timeout(timeoutMs)
  });
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    if (response.status !== 404) {
      throw new Error(`The catalog state answered ${response.status}`);
    }
    logFailure(new Error("The CMS has no catalog publication state"));
  }
  const state = response.status === 404 ? LEGACY_STATE : await response.json();
  if (!isCatalogState(state)) throw new Error("The catalog state is malformed");
  if (ticket > applied) {
    applied = ticket;
    memo = { state, at: Date.now() };
  }
  return memo!.state;
};

export const previewDeployment =
  process.env.VERCEL_ENV === "preview"
    ? process.env.VERCEL_DEPLOYMENT_ID ??
      process.env.VERCEL_URL ??
      process.env.VERCEL_GIT_COMMIT_SHA
    : undefined;

export const catalogKeyPrefix = () => [
  STRAPI_URL,
  ...(previewDeployment ? ["preview", previewDeployment] : [])
];

const sharedKey = (cache: CatalogCache) =>
  cache.fetchCacheKey(
    JSON.stringify(["catalog-state-v1", ...catalogKeyPrefix()])
  );

const readShared = async (cache: CatalogCache) => {
  try {
    const entry = await cache.get(await sharedKey(cache), {
      kindHint: "fetch",
      tags: [],
      softTags: []
    });
    const state = entry?.value?.data?.body
      ? JSON.parse(entry.value.data.body)
      : undefined;
    return isCatalogState(state) ? state : undefined;
  } catch {
    return undefined;
  }
};

export const writeSharedState = async (
  cache: CatalogCache,
  state: CatalogState
) => {
  await cache.set(
    await sharedKey(cache),
    {
      kind: "FETCH",
      data: {
        headers: {},
        body: JSON.stringify(state),
        status: 200,
        url: ""
      },
      revalidate: CACHE_ONE_YEAR
    },
    {
      revalidate: false,
      fetchCache: true,
      tags: [],
      fetchIdx: 0,
      fetchUrl: "catalog-state"
    }
  );
  shared = state;
};

const logFailure = (error: unknown) => {
  if (Date.now() - lastFailureLog < 60_000) return;
  lastFailureLog = Date.now();
  console.error(
    "The storefront could not refresh its catalog publication state",
    error instanceof Error ? error.message : "unknown error"
  );
};

const refreshInBackground = (cache: CatalogCache) => {
  if (refreshing) return;
  refreshing = fetchState(COLD_FETCH_TIMEOUT_MS)
    .then(async (state) => {
      if (isNewer(state, shared)) await writeSharedState(cache, state);
    })
    .catch(logFailure)
    .finally(() => {
      refreshing = undefined;
    });
  waitUntil(refreshing);
};

export type CurrentState = { state: CatalogState; confirmed: boolean };

// Write checks made within a moment of each other share one request to the CMS. A page render
// always reads the state after it starts, so it never reuses an earlier answer.
export const recentCatalogState = (timeoutMs = CONFIRM_TIMEOUT_MS) => {
  if (recent && Date.now() - recent.at < REUSE_MS) return recent.state;
  const state = fetchState(timeoutMs);
  recent = { at: Date.now(), state };
  state.catch(() => {
    if (recent?.state === state) recent = undefined;
  });
  return state;
};

/**
 * The publication state a read is checked against. Pages stored for later visitors confirm it with
 * the CMS; other reads use this worker's last confirmed copy, refreshed in the background, and a cold
 * worker starts from the copy last written to the shared data cache.
 */
export const currentCatalogState = async (
  cache: CatalogCache,
  { authoritative }: { authoritative: boolean }
): Promise<CurrentState> => {
  if (authoritative) {
    try {
      return {
        state: await fetchState(CONFIRM_TIMEOUT_MS),
        confirmed: true
      };
    } catch (error) {
      logFailure(error);
      const fallback = memo?.state ?? (await readShared(cache));
      if (fallback) return { state: fallback, confirmed: false };
      throw error;
    }
  }
  if (memo) {
    if (Date.now() - memo.at > FRESH_MS) refreshInBackground(cache);
    return { state: memo.state, confirmed: true };
  }
  const copy = await readShared(cache);
  if (copy) {
    shared = copy;
    if (!memo) memo = { state: copy, at: 0 };
    refreshInBackground(cache);
    return { state: copy, confirmed: false };
  }
  const state = await fetchState(COLD_FETCH_TIMEOUT_MS);
  if (isNewer(state, shared)) {
    waitUntil(writeSharedState(cache, state).catch(logFailure));
  }
  return { state, confirmed: true };
};

/** Reads the CMS state for the refresh route and stores it as the shared copy before pages are purged. */
export const confirmPublishedState = async (
  cache: CatalogCache,
  minimum?: { epoch?: string; revision?: number }
) => {
  const state = await fetchState(CONFIRM_TIMEOUT_MS);
  if (
    minimum?.revision !== undefined &&
    (minimum.epoch === undefined || minimum.epoch === state.epoch) &&
    state.revision < minimum.revision
  ) {
    throw new Error("The catalog state is older than the publication");
  }
  await writeSharedState(cache, state);
  // The data cache keeps a per-request memory copy; the check must read the shared store.
  cache.resetRequestCache?.();
  const stored = await readShared(cache);
  return {
    state,
    stored: stored?.epoch === state.epoch && stored.revision >= state.revision
  };
};

export const resetCatalogStateForTests = () => {
  memo = undefined;
  shared = undefined;
  refreshing = undefined;
  recent = undefined;
  requested = 0;
  applied = 0;
  lastFailureLog = 0;
};
