import { waitUntil } from "@vercel/functions";
import { staticGenerationAsyncStorage } from "next/dist/client/components/static-generation-async-storage.external";

import {
  CACHE_ONE_YEAR,
  type CatalogCache,
  type CatalogState,
  type CurrentState,
  type Publication,
  catalogKeyPrefix,
  currentCatalogState,
  recentCatalogState
} from "@/lib/catalogState";
import { purgePageTags } from "@/lib/pagePurge";
import { waitForRead } from "@/lib/withTimeout";
import { parseOdId } from "@/utils/seo/productRoute";

export type CatalogScope = "lists" | { product: number };
export type StorePolicy = "store" | "known" | "skip";

type Companion = {
  key: string[];
  scopes: CatalogScope[];
  value: unknown;
  storeWhen?: StorePolicy;
};

// Reads another entry at the publication a load started from.
export type ReadAtLoad = (
  key: string[],
  scopes: CatalogScope[]
) => Promise<unknown>;

export type CatalogReadOptions<T> = {
  key: string[];
  load: (signal: AbortSignal) => Promise<T>;
  scopes?: CatalogScope[];
  pageTags?: string[];
  signal?: AbortSignal;
  // "known" stores a result only where an earlier one exists, so caller-made keys stay bounded.
  storeWhen?: (
    value: T,
    readAtLoad: ReadAtLoad
  ) => StorePolicy | Promise<StorePolicy>;
  companions?: (
    value: T,
    readAtLoad: ReadAtLoad
  ) => Companion[] | Promise<Companion[]>;
  // Answers used when the load fails, or when it is still running after `failoverAfterMs`.
  failover?: { key: string[]; scopes: CatalogScope[] }[];
  failoverAfterMs?: number;
};

type Entry = {
  v: 3;
  value: unknown;
  publication: Publication;
  loadedAt: string;
};

type Load = {
  promise: Promise<Entry>;
  readers: number;
  detached: boolean;
  controller: AbortController;
};

type RenderStore = {
  incrementalCache?: CatalogCache;
  isStaticGeneration?: boolean;
  revalidate?: number | false;
  tags?: string[];
};

const KEY_VERSION = "catalog-v3";
const LEGACY_VERSION = "catalog-v2";
const ISR_WAIT_MS = 1200;
const DEGRADED_REVALIDATE_S = 60;
const STRADDLED_REVALIDATE_S = 1;
const RETRY_AFTER_FAILURE_MS = 30_000;
const LOAD_TIMEOUT_MS = 25_000;
const MAX_ENTRY_BYTES = 2 * 1024 * 1024 - 64 * 1024;
const MAX_TRACKED_FAILURES = 1000;
const MAX_TAG_LENGTH = 256;
const HEAL_DELAY_MS = 2000;
const HEAL_RETRY_MS = 5000;

const loads = new Map<string, Load>();
const failures = new Map<string, number>();
const renderStates = new WeakMap<object, Promise<CurrentState>>();
const renderReads = new WeakMap<
  object,
  { scopes: CatalogScope[]; publication: Publication }[]
>();

/** The publication a catalog fill belongs to; the transport sends it so the source can share identical fills. */
export const currentFillRevision = (): string | undefined =>
  (storage().getStore() as any)?.catalogRevision;

export const productScope = (compositeId: string) => {
  const product = parseOdId(compositeId);
  return product === undefined ? undefined : { product };
};

export const productPageTag = (number: number | string) =>
  `catalog:p:${number}`;

export const LISTS_PAGE_TAG = "catalog:lists";

const storage = () =>
  ((fetch as any).__nextGetStaticStore?.() ??
    staticGenerationAsyncStorage) as typeof staticGenerationAsyncStorage;

const renderStore = () =>
  storage().getStore() as unknown as RenderStore | undefined;

const cacheOf = (store?: RenderStore) => {
  const cache = store?.incrementalCache ?? (global as any).__incrementalCache;
  if (!cache) throw new Error("The catalog data cache is unavailable");
  return cache as CatalogCache;
};

export const changePoints = (
  state: CatalogState,
  scopes: CatalogScope[]
): Publication[] => {
  const byToken = new Map<string, Publication>();
  const add = (history: Publication[] = []) => {
    for (const publication of history) byToken.set(publication[1], publication);
  };
  add(state.all);
  for (const scope of scopes) {
    if (scope === "lists") add(state.lists);
    else add(state.products[String(scope.product % state.buckets)]);
  }
  return Array.from(byToken.values()).sort((a, b) => b[0] - a[0]);
};

const entryKey = (
  cache: CatalogCache,
  key: string[],
  publication: Publication
) =>
  cache.fetchCacheKey(
    JSON.stringify([KEY_VERSION, ...catalogKeyPrefix(), ...key, ...publication])
  );

// The key unstable_cache gave the same read before revisions existed.
const legacyKey = (cache: CatalogCache, key: string[]) =>
  cache.fetchCacheKey(
    `strapi-catalog-${JSON.stringify([
      LEGACY_VERSION,
      ...catalogKeyPrefix(),
      ...key
    ])}-[]`
  );

const readStored = async (cache: CatalogCache, hashed: string) => {
  try {
    const cached = await cache.get(hashed, {
      kindHint: "fetch",
      revalidate: false,
      tags: [],
      softTags: []
    });
    const body =
      cached?.value?.kind === "FETCH" ? cached.value.data?.body : undefined;
    return typeof body === "string" ? JSON.parse(body) : undefined;
  } catch {
    return undefined;
  }
};

const readEntry = async (
  cache: CatalogCache,
  key: string[],
  publication: Publication
): Promise<Entry | undefined> => {
  const stored = await readStored(
    cache,
    await entryKey(cache, key, publication)
  );
  return stored?.v === 3 &&
    stored.publication?.[1] === publication[1] &&
    "value" in stored
    ? stored
    : undefined;
};

const writeEntry = async (cache: CatalogCache, key: string[], entry: Entry) => {
  const body = JSON.stringify(entry);
  if (body.length > MAX_ENTRY_BYTES) {
    console.error("A catalog read is too large for the data cache", {
      bytes: body.length
    });
    return;
  }
  await cache.set(
    await entryKey(cache, key, entry.publication),
    {
      kind: "FETCH",
      data: { headers: {}, body, status: 200, url: "" },
      revalidate: CACHE_ONE_YEAR
    },
    {
      revalidate: false,
      fetchCache: true,
      tags: [],
      fetchIdx: 0,
      fetchUrl: "catalog"
    }
  );
};

const fallbackDepth = (scopes: CatalogScope[]) =>
  scopes.some((scope) => scope !== "lists") ? 1 : 2;

// The newest earlier entry only; an evicted newer one is never bridged to an older one for products.
// Answers stored before publications existed serve until the first full publication, the only kind
// that withdraws or renames products.
const findFallback = async (
  cache: CatalogCache,
  key: string[],
  scopes: CatalogScope[],
  points: Publication[],
  state: CatalogState
) => {
  const [, ...previous] = points;
  for (const publication of previous.slice(0, fallbackDepth(scopes))) {
    const entry = await readEntry(cache, key, publication);
    if (entry) return entry;
  }
  if (state.all[0][1] !== state.origin[1]) return undefined;
  const legacy = await readStored(cache, await legacyKey(cache, key));
  return legacy === undefined
    ? undefined
    : { v: 3 as const, value: legacy, publication: state.origin, loadedAt: "" };
};

export const addPageTags = (tags: string[]) => {
  const store = renderStore();
  if (!store) return;
  store.tags ??= [];
  for (const tag of tags) {
    if (tag.length > MAX_TAG_LENGTH || tag.includes(",")) continue;
    if (!store.tags.includes(tag)) store.tags.push(tag);
  }
};

const degrade = (store: RenderStore | undefined, seconds: number) => {
  if (!store?.isStaticGeneration) return;
  if (
    store.revalidate === undefined ||
    store.revalidate === false ||
    store.revalidate > seconds
  ) {
    store.revalidate = seconds;
  }
};

/** A stored page that shows a fallback for missing catalog data is replaced again within a minute. */
export const markCatalogDegraded = () =>
  degrade(renderStore(), DEGRADED_REVALIDATE_S);

const stateFor = (
  store: RenderStore | undefined,
  cache: CatalogCache,
  authoritative: boolean
) => {
  if (!store || !authoritative) {
    return currentCatalogState(cache, { authoritative });
  }
  let pending = renderStates.get(store);
  if (!pending) {
    pending = currentCatalogState(cache, { authoritative });
    renderStates.set(store, pending);
    pending.catch(() => renderStates.delete(store));
  }
  return pending;
};

const recentlyFailed = (hashed: string) => {
  const at = failures.get(hashed);
  return at !== undefined && Date.now() - at < RETRY_AFTER_FAILURE_MS;
};

const recordFailure = (hashed: string) => {
  if (failures.size >= MAX_TRACKED_FAILURES) {
    const cutoff = Date.now() - RETRY_AFTER_FAILURE_MS;
    failures.forEach((at, key) => {
      if (at < cutoff) failures.delete(key);
    });
    if (failures.size >= MAX_TRACKED_FAILURES) failures.clear();
  }
  failures.set(hashed, Date.now());
};

const inLoadContext = <R>(
  store: RenderStore | undefined,
  revision: string,
  run: () => Promise<R>
) => {
  if (!store) return run();
  // As in unstable_cache: fetches inside the load bypass the fetch cache and keep the page's settings.
  return storage().run(
    {
      ...(store as any),
      fetchCache: "force-no-store",
      isUnstableCacheCallback: true,
      catalogRevision: revision
    },
    run
  );
};

// A load that finishes after a newer publication of its scopes stores nothing, so it cannot become
// the fallback that a read of the newer publication returns.
const stillCurrent = async (
  scopes: CatalogScope[],
  publication: Publication
) => {
  try {
    const state = await recentCatalogState();
    return changePoints(state, scopes)[0][1] === publication[1];
  } catch {
    return true;
  }
};

const storeCompanions = async (
  cache: CatalogCache,
  state: CatalogState,
  companions: Companion[]
) => {
  for (const companion of companions) {
    const points = changePoints(state, companion.scopes);
    const policy = companion.storeWhen ?? "store";
    if (policy === "skip") continue;
    if (
      policy === "known" &&
      !(await findFallback(
        cache,
        companion.key,
        companion.scopes,
        points,
        state
      ))
    ) {
      continue;
    }
    await writeEntry(cache, companion.key, {
      v: 3,
      value: companion.value,
      publication: points[0],
      loadedAt: new Date().toISOString()
    });
  }
};

const startLoad = <T>(
  hashed: string,
  options: CatalogReadOptions<T>,
  context: {
    cache: CatalogCache;
    store?: RenderStore;
    state: CatalogState;
    publication: Publication;
    known: boolean;
  }
) => {
  const running = loads.get(hashed);
  if (running) return running;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error("The catalog load timed out")),
    LOAD_TIMEOUT_MS
  );
  const { cache, store, state, publication, known } = context;
  const promise = (async (): Promise<Entry> => {
    const value = await inLoadContext(
      store,
      `${publication[0]}:${publication[1]}`,
      () => options.load(controller.signal)
    );
    const entry: Entry = {
      v: 3,
      value,
      publication,
      loadedAt: new Date().toISOString()
    };
    const readAtLoad: ReadAtLoad = async (key, scopes) =>
      (await readEntry(cache, key, changePoints(state, scopes)[0]))?.value;
    const policy = (await options.storeWhen?.(value, readAtLoad)) ?? "store";
    const stores = policy === "store" || (policy === "known" && known);
    if (
      (stores || options.companions) &&
      (await stillCurrent(options.scopes ?? ["lists"], publication))
    ) {
      if (stores) await writeEntry(cache, options.key, entry);
      if (options.companions) {
        await storeCompanions(
          cache,
          state,
          await options.companions(value, readAtLoad)
        );
      }
    }
    failures.delete(hashed);
    return entry;
  })()
    .catch((error) => {
      recordFailure(hashed);
      throw error;
    })
    .finally(() => {
      clearTimeout(timer);
      loads.delete(hashed);
    });
  promise.catch(() => {});
  const load: Load = { promise, readers: 0, detached: false, controller };
  loads.set(hashed, load);
  return load;
};

const detach = (load: Load) => {
  if (load.detached) return;
  load.detached = true;
  waitUntil(load.promise.catch(() => undefined));
};

// The last foreground caller to leave stops the load, as the transport does for a shared request.
const join = async (load: Load, signal?: AbortSignal) => {
  load.readers++;
  try {
    return await waitForRead(load.promise, signal);
  } finally {
    if (--load.readers === 0 && !load.detached) {
      load.controller.abort(signal?.reason);
    }
  }
};

// Waits up to `ms` as one of the load's callers; undefined means it is still running.
const settleWithin = async (load: Load, ms: number, signal?: AbortSignal) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = Symbol("late");
  load.readers++;
  try {
    const result = await Promise.race([
      waitForRead(load.promise, signal),
      new Promise<typeof late>((resolve) => {
        timer = setTimeout(() => resolve(late), ms);
      })
    ]);
    return result === late ? undefined : result;
  } finally {
    clearTimeout(timer);
    if (--load.readers === 0 && !load.detached && signal?.aborted) {
      load.controller.abort(signal.reason);
    }
  }
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// A page stored with the previous answer is marked stale again once the new answer is in the data
// cache, so the next visit rebuilds it without waiting for the degraded page to expire. A failed
// load is retried once for this.
const healAfter = (
  loaded: () => Promise<unknown>,
  tags: string[] = [],
  delay = 0
) => {
  if (!tags.length) return;
  waitUntil(
    pause(delay)
      .then(loaded)
      .then(() => pause(HEAL_DELAY_MS))
      .then(() => purgePageTags(tags))
      .catch(() => undefined)
  );
};

const failoverValue = async (
  cache: CatalogCache,
  state: CatalogState,
  failover: CatalogReadOptions<unknown>["failover"] = []
) => {
  for (const { key, scopes } of failover) {
    const points = changePoints(state, scopes);
    const entry =
      (await readEntry(cache, key, points[0])) ??
      (await findFallback(cache, key, scopes, points, state));
    if (entry) return entry;
  }
};

/**
 * Reads catalog data stored per publication. A stored answer for the current publication is
 * returned as is. Otherwise a dynamic request gets the previous publication's answer at once while
 * the new one loads in the background, a page render waits briefly for the new answer before using
 * the previous one, and a first-ever read waits for the source. Failures are never stored.
 */
export async function catalogRead<T>(options: CatalogReadOptions<T>) {
  const store = renderStore();
  const cache = cacheOf(store);
  const isr = Boolean(store?.isStaticGeneration);
  addPageTags(["catalog", ...(options.pageTags ?? [])]);
  const { state, confirmed } = await stateFor(store, cache, isr);
  const scopes = options.scopes ?? ["lists"];
  const points = changePoints(state, scopes);
  const publication = points[0];
  if (store && isr) {
    const reads = renderReads.get(store) ?? [];
    reads.push({ scopes, publication });
    renderReads.set(store, reads);
  }
  const current = await readEntry(cache, options.key, publication);
  if (current) {
    if (!confirmed) degrade(store, DEGRADED_REVALIDATE_S);
    return current.value as T;
  }
  const fallback = await findFallback(
    cache,
    options.key,
    scopes,
    points,
    state
  );
  const hashed = await entryKey(cache, options.key, publication);
  const context = { cache, store, state, publication, known: !!fallback };
  if (fallback && !isr) {
    if (!recentlyFailed(hashed)) detach(startLoad(hashed, options, context));
    return fallback.value as T;
  }
  const load = startLoad(hashed, options, context);
  try {
    if (!fallback && options.failover && options.failoverAfterMs) {
      const settled = await settleWithin(
        load,
        options.failoverAfterMs,
        options.signal
      );
      if (settled) return settled.value as T;
      const backup = await failoverValue(cache, state, options.failover);
      if (backup) {
        detach(load);
        degrade(store, DEGRADED_REVALIDATE_S);
        return backup.value as T;
      }
    }
    if (!fallback) return (await join(load, options.signal)).value as T;
    const settled = await settleWithin(load, ISR_WAIT_MS, options.signal);
    if (settled) return settled.value as T;
    detach(load);
  } catch (error) {
    if (options.signal?.aborted) throw error;
    const backup =
      fallback ?? (await failoverValue(cache, state, options.failover));
    if (!backup) throw error;
    degrade(store, DEGRADED_REVALIDATE_S);
    if (fallback && isr) {
      healAfter(
        () => startLoad(hashed, options, context).promise,
        options.pageTags,
        HEAL_RETRY_MS
      );
    }
    return backup.value as T;
  }
  degrade(store, DEGRADED_REVALIDATE_S);
  healAfter(() => load.promise, options.pageTags);
  return fallback!.value as T;
}

/**
 * Called by a cached page after its reads: if a publication touching those reads arrived during the
 * render, the stored page is replaced at the next visit instead of being kept indefinitely.
 */
export const confirmCatalogRender = async () => {
  const store = renderStore();
  if (!store?.isStaticGeneration) return;
  const reads = renderReads.get(store);
  if (!reads?.length) return;
  try {
    const { state, confirmed } = await currentCatalogState(cacheOf(store), {
      authoritative: true
    });
    if (!confirmed) return degrade(store, DEGRADED_REVALIDATE_S);
    const changed = reads.some(
      ({ scopes, publication }) =>
        changePoints(state, scopes)[0][1] !== publication[1]
    );
    if (changed) degrade(store, STRADDLED_REVALIDATE_S);
  } catch {
    degrade(store, DEGRADED_REVALIDATE_S);
  }
};
