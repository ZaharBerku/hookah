import { waitUntil } from "@vercel/functions";

import { fetchCatalogRead } from "@/lib/catalogTransport";
import { cacheKey } from "@/lib/nextStore";
import { waitForRead, withTimeout } from "@/lib/withTimeout";

/** A publication: its revision and the CMS time it was recorded at, strictly increasing per state row. */
export type Publication = [revision: number, publishedMs: number];

export type CatalogState = {
  epoch: string;
  revision: number;
  publishedAt: string;
  origin: Publication;
  all: Publication;
  lists: Publication | null;
  scopes: Record<string, Publication>;
  floor: Publication | null;
  // `locale:compositeId` → when the CMS last withdrew (0) or published again (1) that identity.
  visibility: Record<string, [changedMs: number, visible: number]>;
  visibilityFloor: number;
};

export type CatalogCache = {
  generateCacheKey(url: string, init?: RequestInit): Promise<string>;
  get(key: string, ctx: Record<string, unknown>): Promise<any>;
  set(key: string, data: unknown, ctx: Record<string, unknown>): Promise<void>;
  resetRequestCache?(): void;
};

export type CurrentState = { state: CatalogState; confirmed: boolean };

export class CatalogStateError extends Error {
  code: string;
  constructor(code: string, message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "CatalogStateError";
    this.code = code;
  }
}

const STATE_PATH = "/api/storefront/catalog-state";
const FRESH_MS = 1000;
// A state confirmed longer ago than this is checked with the CMS before a request is answered.
const TRUST_MS = 3000;
const TRUST_WAIT_MS = 500;
const REUSE_MS = 100;
const FETCH_TIMEOUT_MS = 1500;
const CONFIRM_TIMEOUT_MS = 2500;
const SHARED_TIMEOUT_MS = 500;
const SHARED_SLOTS = 4;
const MAX_BACKOFF_MS = 30_000;
export const CACHE_ONE_YEAR = 31_536_000;

const STRAPI_URL = process.env.STRAPI_URL || "http://127.0.0.1:1337";

const isPublication = (value: unknown): value is Publication =>
  Array.isArray(value) &&
  value.length === 2 &&
  Number.isInteger(value[0]) &&
  Number.isFinite(value[1]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export const isCatalogState = (value: any): value is CatalogState =>
  typeof value?.epoch === "string" &&
  Number.isInteger(value.revision) &&
  Number.isFinite(Date.parse(value.publishedAt)) &&
  isPublication(value.origin) &&
  isPublication(value.all) &&
  (value.lists === null || isPublication(value.lists)) &&
  (value.floor === null || isPublication(value.floor)) &&
  isRecord(value.scopes) &&
  Object.values(value.scopes).every(isPublication) &&
  isRecord(value.visibility) &&
  Object.values(value.visibility).every(isPublication) &&
  Number.isFinite(value.visibilityFloor);

export const stateMs = (state: CatalogState) => Date.parse(state.publishedAt);

/** The newest publication a state knows: what a load started after reading it reflects. */
export const snapshotOf = (state: CatalogState): Publication => [
  state.revision,
  stateMs(state)
];

export const samePublication = (a: CatalogState, b: CatalogState) =>
  a.epoch === b.epoch &&
  a.revision === b.revision &&
  a.publishedAt === b.publishedAt;

const isNewer = (candidate: CatalogState, current?: CatalogState) =>
  !current ||
  stateMs(candidate) > stateMs(current) ||
  (stateMs(candidate) === stateMs(current) &&
    candidate.revision > current.revision);

const newest = (...states: (CatalogState | undefined)[]) =>
  states.reduce<CatalogState | undefined>(
    (best, state) => (state && isNewer(state, best) ? state : best),
    undefined
  );

// A CMS released before publication state: everything stored before publications stays current.
export const LEGACY_STATE: CatalogState = {
  epoch: "legacy",
  revision: 0,
  publishedAt: new Date(0).toISOString(),
  origin: [0, 0],
  all: [0, 0],
  lists: null,
  scopes: {},
  floor: null,
  visibility: {},
  visibilityFloor: 0
};

export const isInitialized = (state: CatalogState) => state.epoch !== "legacy";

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

let memo: { state: CatalogState; at: number } | undefined;
let answered: { state: CatalogState; tag: string } | undefined;
let inflight: { startedAt: number; promise: Promise<CatalogState> } | undefined;
let refreshing: Promise<void> | undefined;
let sharedRead: { at: number; promise: Promise<void> } | undefined;
let written: CatalogState | undefined;
let failures = 0;
let failedAt = 0;
let lastFailureLog = 0;
let overlay: { ms: number; at: number } | undefined;
let skew = 0;

// Only this module's own messages are logged; an upstream error is named by its kind.
const logFailure = (error: unknown) => {
  if (Date.now() - lastFailureLog < 60_000) return;
  lastFailureLog = Date.now();
  console.error(
    "The storefront could not refresh its catalog publication state",
    error instanceof CatalogStateError
      ? error.message
      : (error as Error)?.name ?? "unknown error"
  );
};

// A state older than the one this worker knows is never adopted: a restored row or a late copy
// cannot take back a newer publication.
const adopt = (state: CatalogState, confirmedNow = false) => {
  if (isNewer(state, memo?.state)) memo = { state, at: Date.now() };
  else if (confirmedNow && memo) memo.at = Date.now();
};

const inBackoff = () =>
  failures > 0 &&
  Date.now() - failedAt < Math.min(MAX_BACKOFF_MS, 1000 * 2 ** (failures - 1));

/** The CMS clock as last seen in its answers, against which publication times are measured. */
export const catalogNow = () => Date.now() + skew;

const noteClock = (response: Response) => {
  const date = Date.parse(response.headers.get("date") ?? "");
  if (Number.isFinite(date)) skew = date - Date.now();
};

const requestState = (timeoutMs: number, minimum?: number) => {
  const known = answered;
  const url = new URL(`${STRAPI_URL}${STATE_PATH}`);
  if (minimum) url.searchParams.set("revision", String(minimum));
  return (async () => {
    const response = await fetchCatalogRead(
      url,
      {
        headers: {
          authorization: `Bearer ${process.env.API_TOKEN ?? ""}`,
          ...(known?.tag && { "if-none-match": known.tag })
        },
        cache: "no-store",
        redirect: "manual"
      },
      { budgetMs: timeoutMs }
    );
    noteClock(response);
    if (response.status === 304 && known) return known.state;
    if (response.status !== 200) {
      await response.body?.cancel().catch(() => {});
      if (response.status !== 404) {
        throw new CatalogStateError(
          "STATE_UNAVAILABLE",
          `The catalog state answered ${response.status}`
        );
      }
      return LEGACY_STATE;
    }
    const state = await response.json();
    if (!isCatalogState(state)) {
      throw new CatalogStateError(
        "STATE_UNAVAILABLE",
        "The catalog state is malformed"
      );
    }
    answered = { state, tag: response.headers.get("etag") ?? "" };
    return state;
  })();
};

// Callers share a request that started no earlier than `notBefore`. Resolves with the CMS's own
// answer, which can be older than a state this worker already knows.
const fetchState = ({
  notBefore = 0,
  timeoutMs = FETCH_TIMEOUT_MS,
  minimum,
  signal
}: {
  notBefore?: number;
  timeoutMs?: number;
  minimum?: number;
  signal?: AbortSignal;
} = {}) => {
  if (!inflight || inflight.startedAt < notBefore || minimum) {
    const startedAt = Date.now();
    const promise = requestState(timeoutMs, minimum).then(
      (state) => {
        failures = 0;
        adopt(state, true);
        return state;
      },
      (error) => {
        failures++;
        failedAt = Date.now();
        logFailure(error);
        throw error;
      }
    );
    promise.catch(() => {});
    const request = { startedAt, promise };
    if (!minimum) inflight = request;
    promise
      .finally(() => {
        if (inflight === request) inflight = undefined;
      })
      .catch(() => {});
    return waitForRead(promise, signal);
  }
  return waitForRead(inflight.promise, signal);
};

const sharedKey = (cache: CatalogCache, slot: number) =>
  cacheKey(
    cache,
    JSON.stringify(["catalog-state-v2", ...catalogKeyPrefix(), slot])
  );

const readSharedSlot = async (
  cache: CatalogCache,
  slot: number,
  rethrow = false
) => {
  try {
    const entry = await cache.get(await sharedKey(cache, slot), {
      kind: "FETCH",
      revalidate: false,
      tags: [],
      softTags: []
    });
    const body = entry?.value?.data?.body;
    const state = typeof body === "string" ? JSON.parse(body) : undefined;
    return isCatalogState(state) ? state : undefined;
  } catch (error) {
    if (rethrow) throw error;
    return undefined;
  }
};

const readShared = async (cache: CatalogCache) =>
  newest(
    ...(await Promise.all(
      Array.from({ length: SHARED_SLOTS }, (_, slot) =>
        readSharedSlot(cache, slot)
      )
    ))
  );

// Each revision has its own slot, so a delayed write of an older state leaves the newer one readable.
export const writeSharedState = async (
  cache: CatalogCache,
  state: CatalogState
) => {
  const slot = state.revision % SHARED_SLOTS;
  const present = await readSharedSlot(cache, slot);
  if (present && !isNewer(state, present)) {
    if (isNewer(present, written)) written = present;
    return;
  }
  await cache.set(
    await sharedKey(cache, slot),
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
  if (isNewer(state, written)) written = state;
};

// Bounded, and at most once a second per worker: the copy may know a publication the CMS
// confirmed to another worker while this one cannot reach it.
const mergeShared = async (cache: CatalogCache, signal?: AbortSignal) => {
  if (!sharedRead || Date.now() - sharedRead.at > FRESH_MS) {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const promise = Promise.race([
      readShared(cache).then((state) => {
        if (state) adopt(state);
      }),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => resolve(), SHARED_TIMEOUT_MS);
      })
    ]).finally(() => clearTimeout(timer));
    sharedRead = { at: Date.now(), promise };
  }
  await waitForRead(sharedRead.promise, signal);
};

const refreshInBackground = (cache: CatalogCache) => {
  if (refreshing || inBackoff()) return;
  refreshing = fetchState()
    .then(async (state) => {
      if (isInitialized(state) && isNewer(state, written)) {
        await writeSharedState(cache, state);
      }
    })
    .catch(() => undefined)
    .finally(() => {
      refreshing = undefined;
    });
  waitUntil(refreshing);
};

const overlayKey = (cache: CatalogCache) =>
  cacheKey(
    cache,
    JSON.stringify(["catalog-preview-overlay-v1", ...catalogKeyPrefix()])
  );

const readOverlay = async (cache: CatalogCache) => {
  if (!previewDeployment) return 0;
  if (overlay && Date.now() - overlay.at < FRESH_MS) return overlay.ms;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const entry = await Promise.race([
    overlayKey(cache)
      .then((key) =>
        cache.get(key, {
          kind: "FETCH",
          revalidate: false,
          tags: [],
          softTags: []
        })
      )
      .catch(() => undefined),
    new Promise<undefined>((resolve) => {
      timer = setTimeout(() => resolve(undefined), SHARED_TIMEOUT_MS);
    })
  ]).finally(() => clearTimeout(timer));
  const stored = Number(entry?.value?.data?.body);
  const ms = Math.max(overlay?.ms ?? 0, Number.isFinite(stored) ? stored : 0);
  overlay = { ms, at: Date.now() };
  return ms;
};

// A preview's own full publication, visible only to that preview deployment. It stays a full
// publication after later CMS publications of other scopes.
const withOverlay = (state: CatalogState, ms: number): CatalogState =>
  ms > state.all[1]
    ? {
        ...state,
        all: [state.revision, ms],
        publishedAt: new Date(Math.max(ms, stateMs(state))).toISOString()
      }
    : state;

/** Records a preview-only full publication; production and the CMS are not touched. */
export const publishPreviewOverlay = async (cache: CatalogCache) => {
  if (!previewDeployment) throw new Error("Not a preview deployment");
  const ms = Math.max(Date.now(), (await readOverlay(cache)) + 1);
  await cache.set(
    await overlayKey(cache),
    {
      kind: "FETCH",
      data: { headers: {}, body: String(ms), status: 200, url: "" },
      revalidate: CACHE_ONE_YEAR
    },
    {
      revalidate: false,
      fetchCache: true,
      tags: [],
      fetchIdx: 0,
      fetchUrl: "catalog-preview"
    }
  );
  cache.resetRequestCache?.();
  overlay = undefined;
  return (await readOverlay(cache)) >= ms;
};

const effective = async (
  cache: CatalogCache,
  current: CurrentState
): Promise<CurrentState> =>
  previewDeployment
    ? {
        ...current,
        state: withOverlay(current.state, await readOverlay(cache))
      }
    : current;

// The newest of what the CMS answered, this worker remembers and the shared copy holds. Stored pages
// ask the CMS; other reads use the remembered state and read the shared copy while the CMS fails.
export const currentCatalogState = async (
  cache: CatalogCache,
  {
    authoritative,
    notBefore,
    signal,
    idleCheck = true,
    brief = false,
    requireSource = false,
    offline = false
  }: {
    authoritative: boolean;
    notBefore?: number;
    signal?: AbortSignal;
    // Off: an old remembered state answers at once and is refreshed in the background.
    idleCheck?: boolean;
    // A worker that remembers a state waits for the CMS only as long as an idle check does.
    brief?: boolean;
    // A legacy or restored CMS answer cannot confirm the worker's newer state.
    requireSource?: boolean;
    // Never asks the CMS: the remembered state, updated from the shared copy, answers.
    offline?: boolean;
  }
): Promise<CurrentState> => {
  signal?.throwIfAborted();
  if (offline) {
    await mergeShared(cache, signal);
    if (memo) {
      return effective(cache, { state: memo.state, confirmed: failures === 0 });
    }
    throw new CatalogStateError(
      "STATE_UNAVAILABLE",
      "No catalog publication state is stored"
    );
  }
  if (
    !authoritative &&
    idleCheck &&
    memo &&
    Date.now() - memo.at > TRUST_MS &&
    !inBackoff()
  ) {
    try {
      await withTimeout(
        fetchState({ notBefore: Date.now() - TRUST_MS, signal }),
        TRUST_WAIT_MS,
        "The catalog state did not answer in time"
      );
      return effective(cache, { state: memo.state, confirmed: true });
    } catch (error) {
      if (signal?.aborted) throw error;
      await mergeShared(cache, signal);
      return effective(cache, { state: memo.state, confirmed: false });
    }
  }
  if (!authoritative && memo) {
    if (failures > 0) await mergeShared(cache, signal);
    if (Date.now() - memo.at > FRESH_MS) refreshInBackground(cache);
    return effective(cache, { state: memo.state, confirmed: failures === 0 });
  }
  if (!authoritative) {
    await mergeShared(cache, signal);
    if (memo) {
      refreshInBackground(cache);
      return effective(cache, { state: memo.state, confirmed: false });
    }
  }
  if (!inBackoff() || !memo) {
    try {
      const confirming = fetchState({
        notBefore: notBefore ?? Date.now() - REUSE_MS,
        signal
      });
      const source = await (brief && memo
        ? withTimeout(
            confirming,
            TRUST_WAIT_MS,
            "The catalog state did not answer in time"
          )
        : confirming);
      const state = memo!.state;
      const confirmed =
        !requireSource ||
        (isInitialized(source) && samePublication(source, state));
      return effective(cache, { state, confirmed });
    } catch (error) {
      if (signal?.aborted) throw error;
    }
  }
  await mergeShared(cache, signal);
  if (memo) return effective(cache, { state: memo.state, confirmed: false });
  throw new CatalogStateError(
    "STATE_UNAVAILABLE",
    "The catalog publication state is unavailable"
  );
};

// Confirms that the CMS's state covers a publication, then stores it as the shared copy and reads it
// back. A revision of 0 asks for the current state of an initialized CMS.
export const confirmPublishedState = async (
  cache: CatalogCache,
  { epoch, revision }: { epoch?: string; revision: number }
) => {
  let state: CatalogState;
  try {
    state = await fetchState({
      notBefore: Date.now(),
      timeoutMs: CONFIRM_TIMEOUT_MS,
      minimum: revision || undefined
    });
  } catch (error) {
    throw new CatalogStateError(
      "STATE_UNAVAILABLE",
      "The CMS publication state could not be read",
      error
    );
  }
  if (
    !isInitialized(state) ||
    (epoch !== undefined && state.epoch !== epoch) ||
    state.revision < revision
  ) {
    throw new CatalogStateError(
      "STATE_MISMATCH",
      "The CMS publication state does not cover the publication"
    );
  }
  try {
    await writeSharedState(cache, state);
    // The data cache keeps a per-request memory copy; the check must read the shared store.
    cache.resetRequestCache?.();
    const stored = await readSharedSlot(
      cache,
      state.revision % SHARED_SLOTS,
      true
    );
    if (!stored) throw new Error("Nothing was read back");
    if (isNewer(state, stored)) {
      throw new Error(
        `Revision ${stored.revision} was read back instead of ${state.revision}`
      );
    }
  } catch (error) {
    throw new CatalogStateError(
      "STATE_UNAVAILABLE",
      "The publication state could not be stored for other workers",
      error
    );
  }
  return state;
};

export const resetCatalogStateForTests = () => {
  memo = undefined;
  answered = undefined;
  inflight = undefined;
  refreshing = undefined;
  sharedRead = undefined;
  written = undefined;
  failures = 0;
  failedAt = 0;
  lastFailureLog = 0;
  overlay = undefined;
  skew = 0;
};
