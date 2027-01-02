import { waitUntil } from "@vercel/functions";
import { randomUUID } from "crypto";
import { notFound } from "next/navigation";

import {
  CACHE_ONE_YEAR,
  type CatalogCache,
  type CatalogState,
  type CurrentState,
  type Publication,
  catalogKeyPrefix,
  catalogNow,
  currentCatalogState,
  samePublication,
  snapshotOf
} from "@/lib/catalogState";
import {
  type RenderStore,
  cacheKey,
  currentWork,
  renderStore,
  runOutsidePrerender
} from "@/lib/nextStore";
import { deploymentPageTag, purgePageTags } from "@/lib/pagePurge";
import { describeRejection, isCatalogBusy } from "@/lib/rejectedQuery";
import { waitForRead, withTimeout } from "@/lib/withTimeout";

export type CatalogScope = "lists" | { c: string } | { n: number };
export type StorePolicy = "store" | "known" | "skip";

export type CatalogReadOptions<T> = {
  key: string[];
  // Reads that share one key: an entry answers only the read stored with the same id.
  id?: string;
  // Keys any of which may hold the answer, as for lists filtered from the URL.
  slots?: string[][];
  // Checks the publication state with the CMS first, as a page render does.
  fresh?: boolean;
  // A fresh dynamic read can wait for the full state check even on a warm worker.
  waitForState?: boolean;
  // A caller verifying a negative result can join the pending refresh until its own deadline.
  waitForLoad?: boolean;
  // Off: a dynamic read answers from an old remembered state without waiting for the CMS.
  idleCheck?: boolean;
  // Answers only from stored data and never loads from the CMS; a miss throws CatalogStoredMissError.
  storedOnly?: boolean;
  // A dynamic read gets the last answer at once while a newer one loads in the background.
  lastAnswerFirst?: boolean;
  load: (signal: AbortSignal) => Promise<T>;
  scopes?: CatalogScope[];
  // Identities (`locale:compositeId`) whose withdrawal or new publication by the CMS outdates the answer.
  identities?: (value: T) => string[];
  pageTags?: string[];
  signal?: AbortSignal;
  // "known" stores an answer only for a key stored before or an identity the CMS withdrew.
  storeWhen?: (value: T) => StorePolicy;
  alternate?: {
    key: string[];
    matches: (value: T) => boolean;
    storeWhen: (value: T) => StorePolicy;
  };
};

type Entry = {
  v: 4;
  id?: string;
  value?: unknown;
  // Parts take turns between two generations; each part starts with its write's token.
  parts?: { gen: 0 | 1; token: string; count: number; length: number };
  publication: Publication;
  loadedAt: string;
};

type Load = {
  promise: Promise<Entry>;
  // Settles once the answer is stored, or could not be; callers never wait for it.
  stored: Promise<boolean>;
  readers: number;
  detached: boolean;
  controller: AbortController;
};

type RenderRead = {
  scopes: CatalogScope[];
  latest: Publication;
  at: number;
  // A page tag of this read alone.
  tag: string;
  // Reads again for the latest publication: true when the answer is the one the page got.
  unchanged: () => Promise<boolean>;
};

const KEY_VERSION = "catalog-v4";
const LEGACY_VERSION = "catalog-v2";
// Shorter than the deadlines callers put around a read, so a late source still leaves them the last answer.
const FRESH_WAIT_MS = 2000;
const RECHECK_WAIT_MS = 1200;
const RECHECK_MS = 2000;
const DEGRADED_REVALIDATE_S = 60;
const UNCONFIRMED_MISSING_REVALIDATE_S = 300;
const RETRY_AFTER_FAILURE_MS = 30_000;
const LOAD_TIMEOUT_MS = 25_000;
const CACHE_TIMEOUT_MS = 1500;
const STORE_TIMEOUT_MS = 5000;
const PART_BYTES = 1_000_000;
export const MAX_PARTS = 16;
const MAX_TRACKED_FAILURES = 1000;
// Answers the data cache does not keep, such as a product URL that never existed, stay in memory.
const UNSTORED_MS = 60_000;
const MAX_UNSTORED = 1000;
const MAX_TAG_LENGTH = 256;
const HEAL_DELAY_MS = 2000;
const HEAL_RETRY_MS = 5000;
// Longer than a render takes after its check, so a page stored past the first deletion goes too.
const HEAL_AGAIN_MS = 10_000;
/** How long after a publication its previous answer may still be served while the new one fails to load. */
export const STALE_LIMIT_MS = 60 * 60 * 1000;

export class CatalogStoredMissError extends Error {
  constructor() {
    super("No stored catalog answer");
    this.name = "CatalogStoredMissError";
  }
}

const loads = new Map<string, Load>();
const failures = new Map<string, number>();
const unstored = new Map<string, { entry: Entry; until: number }>();
const renderStates = new WeakMap<object, Promise<CurrentState>>();
const renderReads = new WeakMap<object, RenderRead[]>();
const renderWaits = new WeakMap<object, number>();
const healed = new Map<string, number>();

/** The publication a catalog fill belongs to; the transport sends it so the source can share identical fills. */
export const currentFillRevision = (): string | undefined =>
  currentWork()?.catalogRevision;

const tagValue = (value: string) => {
  const encoded = encodeURIComponent(value);
  return encoded.length <= 200 ? encoded : undefined;
};

export const productPageTag = (compositeId: string) => {
  const value = tagValue(compositeId);
  return value ? `catalog:c:${value}` : "catalog";
};

/** Pages that show data derived from a group of products, such as a brand's tobacco weights. */
export const groupPageTag = (group: string) => {
  const value = tagValue(group);
  return value ? `catalog:g:${value}` : "catalog";
};

export const LISTS_PAGE_TAG = "catalog:lists";

/** Listings across categories; a stock change can alter which products they show. */
export const STOCK_LISTS_PAGE_TAG = "catalog:lists:stock";

/** Home, top, new and discounted product lists. */
export const PROMO_LISTS_PAGE_TAG = "catalog:lists:promo";

export const PROMO_LIST_PAGE_TAGS = [LISTS_PAGE_TAG, PROMO_LISTS_PAGE_TAG];

/** Listings that show too many products to name each; every limited change refreshes them. */
export const UNBOUNDED_LISTS_PAGE_TAG = "catalog:lists:any";

const FIXED_LIST_MARK = "catalog:lists:fixed";

/** Tags of a hand-picked list: only a change of a product it shows alters it, and the caller tags those. */
export const FIXED_LIST_PAGE_TAGS = [LISTS_PAGE_TAG, FIXED_LIST_MARK];

const LIST_PAGE_TAG_PREFIX = "catalog:l:";
const READ_PAGE_TAG_PREFIX = "catalog:r:";
const STOCK_LIST_PAGE_TAG_PREFIX = "catalog:s:";
const LIST_KEY = /^[a-z0-9][a-z0-9-]{0,59}(?::[tb]:[a-z0-9][a-z0-9-]{0,59})?$/;
const MAX_SHOWN_PRODUCTS = 64;

export const isListKey = (key: unknown): key is string =>
  typeof key === "string" && LIST_KEY.test(key);

export const listPageTag = (key: string) => `${LIST_PAGE_TAG_PREFIX}${key}`;

export const stockListPageTag = (key: string) =>
  `${STOCK_LIST_PAGE_TAG_PREFIX}${key}`;

type ListRoute = {
  category?: string | null;
  type?: string | null;
  brandSlug?: string | null;
};

const listKeyOf = ({ category, type, brandSlug }: ListRoute = {}) => {
  const key = brandSlug
    ? `${category}:b:${brandSlug}`
    : type
      ? `${category}:t:${type}`
      : category;
  return category && isListKey(key) ? key : null;
};

/** Tags of a listing whose products all share the route's category, and its brand or type when given. */
export const listPageTags = (route?: ListRoute) => {
  const key = listKeyOf(route);
  return key ? [LISTS_PAGE_TAG, listPageTag(key)] : [LISTS_PAGE_TAG];
};

/** Tags of a selection out of one listing: a stock change inside that listing can alter which products it shows. The caller tags the products it ends up showing. */
export const selectionPageTags = (route?: ListRoute) => {
  const key = listKeyOf(route);
  return key ? [LISTS_PAGE_TAG, stockListPageTag(key)] : [LISTS_PAGE_TAG];
};

const unnamedList = (tags: string[]) =>
  tags.includes(LISTS_PAGE_TAG) &&
  !tags.some((tag) => tag.startsWith(LIST_PAGE_TAG_PREFIX));

const ofSelection = (tags: string[]) =>
  tags.some((tag) => tag.startsWith(STOCK_LIST_PAGE_TAG_PREFIX));

const withStockLists = (tags: string[]) =>
  unnamedList(tags) &&
  !tags.includes(FIXED_LIST_MARK) &&
  !tags.includes(PROMO_LISTS_PAGE_TAG) &&
  !ofSelection(tags)
    ? [...tags, STOCK_LISTS_PAGE_TAG]
    : tags;

/** Tags of the products a list shows, or the tag every limited change refreshes when they are too many to name. */
export const shownProductPageTags = (compositeIds: string[]) =>
  compositeIds.length > MAX_SHOWN_PRODUCTS
    ? [UNBOUNDED_LISTS_PAGE_TAG]
    : compositeIds.map(productPageTag);

/** A product named by its number, for a list that waits for it to come back in stock. */
export const productNumberPageTag = (odId: number) => `catalog:n:${odId}`;

const compositeIdsIn = (value: unknown, found = new Set<string>()) => {
  if (Array.isArray(value)) {
    for (const item of value) compositeIdsIn(item, found);
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      if (key !== "compositeId") compositeIdsIn(item, found);
      else if (typeof item === "string" && item) found.add(item);
    }
  }
  return found;
};

// A listing that names none of its own is refreshed with each product it shows.
const shownProductTags = (tags: string[], value: unknown) => {
  const own = ofSelection(tags) || tags.includes(FIXED_LIST_MARK);
  return unnamedList(tags) && !own
    ? shownProductPageTags(Array.from(compositeIdsIn(value)))
    : [];
};

const cacheOf = (store?: RenderStore) => {
  const cache = store?.incrementalCache ?? (global as any).__incrementalCache;
  if (!cache) throw new Error("The catalog data cache is unavailable");
  return cache as CatalogCache;
};

const scopeKey = (scope: Exclude<CatalogScope, "lists">) =>
  "c" in scope ? `c:${scope.c}` : `n:${scope.n}`;

export const latestFor = (state: CatalogState, scopes: CatalogScope[]) => {
  let latest = state.all;
  const consider = (publication: Publication | null | undefined) => {
    if (publication && publication[1] > latest[1]) latest = publication;
  };
  for (const scope of scopes) {
    if (scope === "lists") consider(state.lists);
    else consider(state.scopes[scopeKey(scope)] ?? state.floor);
  }
  return latest;
};

// The CMS withdrew or published again one of the answer's identities after it was loaded.
const outdatedBy = (
  state: CatalogState,
  publication: Publication,
  identities: string[]
) => identities.some((id) => (state.visibility[id]?.[0] ?? 0) > publication[1]);

const entryKey = (cache: CatalogCache, key: string[]) =>
  cacheKey(cache, JSON.stringify([KEY_VERSION, ...catalogKeyPrefix(), ...key]));

const partKey = (
  cache: CatalogCache,
  key: string[],
  gen: number,
  index: number
) =>
  cacheKey(
    cache,
    JSON.stringify([
      `${KEY_VERSION}-part`,
      ...catalogKeyPrefix(),
      ...key,
      gen,
      index
    ])
  );

const outdatedKey = (cache: CatalogCache, key: string[]) =>
  cacheKey(
    cache,
    JSON.stringify([`${KEY_VERSION}-outdated`, ...catalogKeyPrefix(), ...key])
  );

// The key unstable_cache gives the same read.
const legacyKey = (cache: CatalogCache, key: string[]) =>
  cacheKey(
    cache,
    `strapi-catalog-${JSON.stringify([
      LEGACY_VERSION,
      ...catalogKeyPrefix(),
      ...key
    ])}-[]`
  );

// A cache read that hangs or fails counts as missing; the reader's own cancellation ends it at once.
const readBody = async (
  cache: CatalogCache,
  hashed: string,
  signal?: AbortSignal
) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await waitForRead(
      Promise.race([
        cache
          .get(hashed, {
            kind: "FETCH",
            revalidate: false,
            tags: [],
            softTags: []
          })
          .then((cached) => {
            const body =
              cached?.value?.kind === "FETCH"
                ? cached.value.data?.body
                : undefined;
            return typeof body === "string" ? body : undefined;
          })
          .catch(() => undefined),
        new Promise<undefined>((resolve) => {
          timer = setTimeout(() => resolve(undefined), CACHE_TIMEOUT_MS);
        })
      ]),
      signal
    );
  } finally {
    clearTimeout(timer);
  }
};

const parse = (body: string | undefined) => {
  try {
    return body === undefined ? undefined : JSON.parse(body);
  } catch {
    return undefined;
  }
};

const isEntry = (stored: any): stored is Entry =>
  stored?.v === 4 &&
  Array.isArray(stored.publication) &&
  Number.isFinite(stored.publication[1]) &&
  ("value" in stored ||
    (Number.isInteger(stored.parts?.count) &&
      typeof stored.parts.token === "string" &&
      (stored.parts.gen === 0 || stored.parts.gen === 1)));

const readEntry = async (
  cache: CatalogCache,
  key: string[],
  signal?: AbortSignal
): Promise<Entry | undefined> => {
  const stored = parse(
    await readBody(cache, await entryKey(cache, key), signal)
  );
  if (!isEntry(stored)) return undefined;
  if (!stored.parts) return stored;
  const { gen, token, count, length } = stored.parts;
  const parts = await Promise.all(
    Array.from({ length: count }, async (_, index) =>
      readBody(cache, await partKey(cache, key, gen, index), signal)
    )
  );
  if (parts.some((part) => !part?.startsWith(token))) return undefined;
  const body = parts.map((part) => part!.slice(token.length)).join("");
  const value = body.length === length ? parse(body) : undefined;
  return value === undefined ? undefined : { ...stored, value };
};

const setBody = (cache: CatalogCache, hashed: string, body: string) =>
  cache.set(
    hashed,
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

// UTF-8 bytes of one code point once the cache escapes it inside its JSON item.
const storedSize = (code: number) =>
  code === 0x22 || code === 0x5c
    ? 2
    : code < 0x20 || (code >= 0xd800 && code <= 0xdfff)
      ? 6
      : code < 0x80
        ? 1
        : code < 0x800
          ? 2
          : code > 0xffff
            ? 4
            : 3;

// Splits at code point boundaries so that every part, as stored, stays within the item limit.
export const splitStored = (text: string) => {
  const parts: string[] = [];
  let start = 0;
  let index = 0;
  let bytes = 0;
  for (const char of text) {
    const size = storedSize(char.codePointAt(0)!);
    if (bytes + size > PART_BYTES) {
      parts.push(text.slice(start, index));
      start = index;
      bytes = 0;
    }
    bytes += size;
    index += char.length;
  }
  parts.push(text.slice(start));
  return parts;
};

const fitsOnePart = (text: string) =>
  text.length * 6 <= PART_BYTES || splitStored(text).length === 1;

// One slot per key. A slot already holding an answer of the same or a newer publication is kept.
const writeEntry = async (
  cache: CatalogCache,
  key: string[],
  { id, value, publication, loadedAt }: Entry
) => {
  const hashed = await entryKey(cache, key);
  const present = parse(await readBody(cache, hashed));
  if (
    isEntry(present) &&
    present.id === id &&
    present.publication[1] >= publication[1]
  ) {
    return true;
  }
  const inline = JSON.stringify({ v: 4, id, value, publication, loadedAt });
  if (fitsOnePart(inline)) {
    await setBody(cache, hashed, inline);
    return true;
  }
  const body = JSON.stringify(value);
  const parts = splitStored(body);
  if (parts.length > MAX_PARTS) {
    console.error("A catalog read is too large for the data cache", {
      bytes: new TextEncoder().encode(body).length
    });
    return false;
  }
  const gen = isEntry(present) && present.parts?.gen === 0 ? 1 : 0;
  const token = `${randomUUID()}:`;
  await Promise.all(
    parts.map(async (part, index) =>
      setBody(cache, await partKey(cache, key, gen, index), token + part)
    )
  );
  await setBody(
    cache,
    hashed,
    JSON.stringify({
      v: 4,
      id,
      parts: { gen, token, count: parts.length, length: body.length },
      publication,
      loadedAt
    })
  );
  return true;
};

// An answer stored under the unstable_cache key counts as loaded at the state's origin, so it stays
// current until a publication touches it.
const readLegacy = async (
  cache: CatalogCache,
  key: string[],
  state: CatalogState,
  signal?: AbortSignal
): Promise<Entry | undefined> => {
  const value = parse(
    await readBody(cache, await legacyKey(cache, key), signal)
  );
  return value === undefined
    ? undefined
    : { v: 4, value, publication: state.origin, loadedAt: "" };
};

export const addPageTags = (tags: string[]) => {
  const store = renderStore();
  if (!store) return;
  store.tags ??= [];
  for (const pageTag of tags) {
    const tag = deploymentPageTag(pageTag);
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

const renderMemos = new WeakMap<object, Map<string, Promise<unknown>>>();

/** One answer per key for everything a request renders, such as a page and its metadata. */
export const memoizeInRender = <T>(
  key: string,
  load: () => Promise<T>
): Promise<T> => {
  const store = renderStore();
  if (!store) return load();
  let memo = renderMemos.get(store);
  if (!memo) {
    memo = new Map();
    renderMemos.set(store, memo);
  }
  let pending = memo.get(key) as Promise<T> | undefined;
  if (!pending) {
    pending = load();
    memo.set(key, pending);
  }
  return pending;
};

/** A stored page that shows a fallback for missing catalog data is replaced again within a minute. */
export const markCatalogDegraded = () =>
  degrade(renderStore(), DEGRADED_REVALIDATE_S);

const stateFor = (
  store: RenderStore | undefined,
  cache: CatalogCache,
  {
    authoritative,
    brief = false,
    idleCheck,
    offline
  }: {
    authoritative: boolean;
    brief?: boolean;
    idleCheck?: boolean;
    offline?: boolean;
  },
  signal?: AbortSignal
) => {
  if (!store || !authoritative || offline) {
    return currentCatalogState(cache, {
      authoritative,
      brief,
      idleCheck,
      offline,
      signal
    });
  }
  let pending = renderStates.get(store);
  if (!pending) {
    pending = currentCatalogState(cache, { authoritative, brief });
    renderStates.set(store, pending);
    pending.catch(() => renderStates.delete(store));
  }
  return waitForRead(pending, signal);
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
  if (!store) return runOutsidePrerender({ catalogRevision: revision }, run);
  // As in unstable_cache: fetches inside the load bypass the fetch cache and keep the page's settings.
  return runOutsidePrerender(
    { fetchCache: "force-no-store", catalogRevision: revision },
    run
  );
};

type LoadContext = {
  cache: CatalogCache;
  store?: RenderStore;
  state: CatalogState;
  target: string[];
  known: boolean;
  alternateKnown: boolean;
  memoryKey: string;
};

const rememberUnstored = (memoryKey: string, entry: Entry) => {
  unstored.delete(memoryKey);
  if (unstored.size >= MAX_UNSTORED) {
    unstored.forEach(({ until }, key) => {
      if (until <= Date.now()) unstored.delete(key);
    });
    const oldest = unstored.keys().next();
    if (!oldest.done && unstored.size >= MAX_UNSTORED) {
      unstored.delete(oldest.value);
    }
  }
  unstored.set(memoryKey, { entry, until: Date.now() + UNSTORED_MS });
};

const recallUnstored = <T>(
  options: CatalogReadOptions<T>,
  memoryKey: string,
  state: CatalogState,
  latest: Publication
) => {
  const kept = unstored.get(memoryKey);
  if (!kept) return;
  const { entry, until } = kept;
  if (
    until > Date.now() &&
    entry.publication[1] >= latest[1] &&
    !outdatedBy(
      state,
      entry.publication,
      options.identities?.(entry.value as T) ?? []
    )
  ) {
    return entry;
  }
  unstored.delete(memoryKey);
};

const storeLoaded = async <T>(
  options: CatalogReadOptions<T>,
  entry: Entry,
  { cache, state, target, known, alternateKnown, memoryKey }: LoadContext
) => {
  const value = entry.value as T;
  const withdrawn = (options.identities?.(value) ?? []).some(
    (id) => state.visibility[id]?.[1] === 0
  );
  const admit = (policy: StorePolicy | undefined, seen: boolean) =>
    policy === "store" || (policy === "known" && (seen || withdrawn));
  const own = admit(options.storeWhen?.(value) ?? "store", known);
  if (!own) rememberUnstored(memoryKey, entry);
  const keys = [
    ...(own ? [target] : []),
    ...(options.alternate &&
    admit(options.alternate.storeWhen(value), alternateKnown)
      ? [options.alternate.key]
      : [])
  ];
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const written = await Promise.race([
      Promise.all(keys.map((key) => writeEntry(cache, key, entry))),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("The data cache did not answer")),
          STORE_TIMEOUT_MS
        );
      })
    ]);
    return written.every(Boolean);
  } catch (error) {
    console.error(
      "A catalog read could not be stored",
      error instanceof Error ? error.message : "unknown error"
    );
    return false;
  } finally {
    clearTimeout(timer);
  }
};

// Callers get the answer as soon as it loads. The load stays joinable until its answer is stored, and
// an answer that could not be stored is retried no sooner than a failed load.
const startLoad = <T>(
  hashed: string,
  options: CatalogReadOptions<T>,
  context: LoadContext
) => {
  const running = loads.get(hashed);
  if (running) return running;
  const controller = new AbortController();
  const timer = setTimeout(
    () => controller.abort(new Error("The catalog load timed out")),
    LOAD_TIMEOUT_MS
  );
  // Everything the snapshot knows was published before the load started, so the answer reflects it.
  const publication = snapshotOf(context.state);
  const promise = inLoadContext(
    context.store,
    `${publication[0]}:${publication[1]}`,
    () => options.load(controller.signal)
  )
    .then(
      (value): Entry => ({
        v: 4,
        ...(options.id !== undefined && { id: options.id }),
        value,
        publication,
        loadedAt: new Date().toISOString()
      })
    )
    .finally(() => clearTimeout(timer));
  promise.catch((error) => {
    if (isCatalogBusy(error)) {
      console.warn(
        `The CMS stayed busy for a catalog load (${describeRejection(error)})`
      );
    }
  });
  const stored = promise.then(
    (entry) => storeLoaded(options, entry, context),
    () => false
  );
  const load: Load = {
    promise,
    stored,
    readers: 0,
    detached: false,
    controller
  };
  loads.set(hashed, load);
  waitUntil(
    stored
      .then((ok) => {
        if (ok) failures.delete(hashed);
        else recordFailure(hashed);
      })
      .finally(() => {
        if (loads.get(hashed) === load) loads.delete(hashed);
      })
  );
  return load;
};

const detach = (load: Load) => {
  load.detached = true;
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

// Waits up to `ms` for a load that runs on without its callers; undefined means it is still running.
const settleWithin = async (load: Load, ms: number, signal?: AbortSignal) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = Symbol("late");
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
  }
};

// A request waits for new answers once: later reads share the first one's deadline.
const renderWait = (store: RenderStore) => {
  const deadline = renderWaits.get(store) ?? performance.now() + FRESH_WAIT_MS;
  renderWaits.set(store, deadline);
  return Math.max(0, deadline - performance.now());
};

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const markHealed = (tags: string[]) => {
  const now = performance.now();
  if (healed.size >= MAX_TRACKED_FAILURES) {
    healed.forEach((at, tag) => {
      if (now - at > HEAL_RETRY_MS) healed.delete(tag);
    });
    if (healed.size >= MAX_TRACKED_FAILURES) healed.clear();
  }
  for (const tag of tags) healed.set(tag, now);
};

// A page stored with a previous answer is deleted once the new one is in the data cache;
// a failed load is retried once for this.
// A list shown from an older answer is refreshed through a tag of that read alone.
const healTagsOf = (tags: string[] = [], key: string) =>
  tags.includes(LISTS_PAGE_TAG) ? [`${READ_PAGE_TAG_PREFIX}${key}`] : tags;

const healAfter = (
  stored: () => Promise<boolean>,
  tags: string[] = [],
  delay = 0
) => {
  if (!tags.length) return;
  waitUntil(
    pause(delay)
      .then(stored)
      .then(async (ok) => {
        if (!ok) return;
        const storedAt = performance.now();
        await pause(HEAL_DELAY_MS);
        // A page deleted after the answer was stored is rebuilt with it anyway.
        const due = tags.filter((tag) => (healed.get(tag) ?? -1) < storedAt);
        if (!due.length) return;
        markHealed(due);
        await purgePageTags(due);
      })
      .catch(() => undefined)
  );
};

// The CMS time a reader first found the answer at `key` outdated: later publications do not extend
// how long it may be served.
const outdatedSince = async (
  cache: CatalogCache,
  key: string[],
  { id, publication }: Entry,
  latest: Publication,
  signal?: AbortSignal
) => {
  const hashed = await outdatedKey(cache, key);
  const mark = parse(await readBody(cache, hashed, signal));
  if (
    mark?.id === id &&
    mark?.publication?.[0] === publication[0] &&
    mark?.publication?.[1] === publication[1] &&
    Number.isFinite(mark?.since)
  ) {
    return Math.min(mark.since, latest[1]);
  }
  waitUntil(
    setBody(
      cache,
      hashed,
      JSON.stringify({ id, publication, since: latest[1] })
    ).catch(() => undefined)
  );
  return latest[1];
};

const newer = (a?: Entry, b?: Entry) =>
  !a ? b : !b ? a : b.publication[1] > a.publication[1] ? b : a;

// The slot holding the read's own answer, else an empty one, else the one loaded longest ago.
const slotFor = (found: (Entry | undefined)[], id?: string) => {
  let own: number | undefined;
  found.forEach((entry, index) => {
    if (
      entry &&
      entry.id === id &&
      (own === undefined || entry.publication[1] > found[own]!.publication[1])
    ) {
      own = index;
    }
  });
  if (own !== undefined) return { index: own, own: found[own] };
  const empty = found.findIndex((entry) => !entry);
  if (empty >= 0) return { index: empty, own: undefined };
  const oldest = found.reduce<number>(
    (best, entry, index) =>
      entry!.loadedAt < found[best]!.loadedAt ? index : best,
    0
  );
  return { index: oldest, own: undefined };
};

/** An answer, whether it reflects the latest publication the reader knows of, and whether the CMS confirmed that state. */
export type CatalogReadResult<T> = CurrentState & {
  value: T;
  current: boolean;
};

const confirmedCatalogState = async (signal?: AbortSignal) => {
  const { state, confirmed } = await currentCatalogState(
    cacheOf(renderStore()),
    {
      authoritative: true,
      notBefore: Date.now(),
      requireSource: true,
      signal
    }
  );
  signal?.throwIfAborted();
  return confirmed ? state : undefined;
};

// An in-render state can predate the last read used to decide a permanent redirect.
export const confirmCatalogPublication = async (
  expected: CatalogState,
  signal?: AbortSignal
) => {
  const state = await confirmedCatalogState(signal);
  return !!state && samePublication(expected, state);
};

export const confirmCatalogFill = async (signal: AbortSignal) => {
  const state = await confirmedCatalogState(signal);
  return !!state && currentFillRevision() === snapshotOf(state).join(":");
};

/** Reads catalog data kept in one slot per key, stamped with the publication it was loaded at. */
export async function catalogReadResult<T>(
  options: CatalogReadOptions<T>
): Promise<CatalogReadResult<T>> {
  const { value, current, state, confirmed, scopes, latest, at, tag } =
    await readCatalog(options);
  addPageTags(shownProductTags(options.pageTags ?? [], value));
  const store = renderStore();
  if (store?.isStaticGeneration) {
    const reads = renderReads.get(store) ?? [];
    reads.push({
      scopes,
      latest,
      at,
      tag,
      unchanged: async () => {
        const again = await readCatalog(options, true);
        return (
          again.current && JSON.stringify(again.value) === JSON.stringify(value)
        );
      }
    });
    renderReads.set(store, reads);
  }
  return { value, current, state, confirmed };
}

export const catalogRead = async <T>(options: CatalogReadOptions<T>) =>
  (await catalogReadResult(options)).value;

// After a publication a request waits for the new answer and gets the last one only when the source
// fails or stays late; a first-ever read waits for the source.
async function readCatalog<T>(options: CatalogReadOptions<T>, recheck = false) {
  const { signal } = options;
  signal?.throwIfAborted();
  const store = renderStore();
  const cache = cacheOf(store);
  const isr = Boolean(store?.isStaticGeneration);
  addPageTags(["catalog", ...withStockLists(options.pageTags ?? [])]);
  const { state, confirmed } = await stateFor(
    store,
    cache,
    {
      authoritative: !options.storedOnly && (isr || Boolean(options.fresh)),
      brief: !isr && !options.waitForState,
      idleCheck: options.idleCheck,
      offline: options.storedOnly
    },
    signal
  );
  const scopes = options.scopes ?? ["lists"];
  const latest = latestFor(state, scopes);
  const at = Date.now();
  const alternate = options.alternate;
  const keys = options.slots ?? [options.key];
  const [found, slot] = await Promise.all([
    Promise.all(keys.map((key) => readEntry(cache, key, signal))),
    alternate ? readEntry(cache, alternate.key, signal) : undefined
  ]);
  const { index, own } = slotFor(found, options.id);
  const previous =
    own ??
    (options.id === undefined
      ? await readLegacy(cache, options.key, state, signal)
      : undefined);
  const matching =
    alternate && slot && alternate.matches(slot.value as T) ? slot : undefined;
  const ownKey = await entryKey(cache, options.key);
  const answer = (value: T, current: boolean) => ({
    value,
    current,
    state,
    confirmed,
    scopes,
    latest,
    at,
    tag: `${READ_PAGE_TAG_PREFIX}${ownKey}`
  });
  const memoryKey = `${ownKey}#${options.id ?? ""}`;
  const identitiesOf = (entry: Entry) =>
    options.identities?.(entry.value as T) ?? [];
  const stored = newer(previous, matching);
  const remembered = stored
    ? undefined
    : recallUnstored(options, memoryKey, state, latest);
  if (remembered) {
    if (!confirmed) degrade(store, DEGRADED_REVALIDATE_S);
    return answer(remembered.value as T, true);
  }
  const usable =
    stored && !outdatedBy(state, stored.publication, identitiesOf(stored))
      ? stored
      : undefined;
  if (usable && usable.publication[1] >= latest[1]) {
    if (!confirmed) degrade(store, DEGRADED_REVALIDATE_S);
    return answer(usable.value as T, true);
  }
  const fallback =
    usable &&
    !(
      identitiesOf(usable).length &&
      usable.publication[1] < state.visibilityFloor
    ) &&
    catalogNow() -
      (await outdatedSince(
        cache,
        usable === matching ? alternate!.key : keys[index],
        usable,
        latest,
        signal
      )) <
      STALE_LIMIT_MS
      ? usable
      : undefined;
  // Past the limit only an answer naming no products, such as a list, stands in for a busy CMS.
  const lastResort =
    !fallback && usable && !identitiesOf(usable).length ? usable : undefined;
  if (options.storedOnly) {
    if (fallback) return answer(fallback.value as T, false);
    throw new CatalogStoredMissError();
  }
  const publication = snapshotOf(state);
  const hashed = `${ownKey}${
    options.id === undefined ? "" : `#${options.id}`
  }@${publication[1]}`;
  const context = {
    cache,
    store,
    state,
    target: keys[index],
    known: Boolean(previous),
    alternateKnown: Boolean(matching),
    memoryKey
  };
  const healTags = healTagsOf(options.pageTags, ownKey);
  const previousAnswer = (entry = fallback!) => answer(entry.value as T, false);
  if (fallback && !isr && (options.lastAnswerFirst || recentlyFailed(hashed))) {
    if (!recentlyFailed(hashed)) detach(startLoad(hashed, options, context));
    return previousAnswer();
  }
  const load = startLoad(hashed, options, context);
  try {
    if (!fallback || options.waitForLoad) {
      return answer((await join(load, signal)).value as T, true);
    }
    // A reader that leaves does not stop the load: the next reader needs its answer.
    detach(load);
    const settled = await settleWithin(
      load,
      recheck ? RECHECK_WAIT_MS : store ? renderWait(store) : FRESH_WAIT_MS,
      signal
    );
    if (settled) return answer(settled.value as T, true);
  } catch (error) {
    if (signal?.aborted) throw error;
    const standIn = fallback ?? (isCatalogBusy(error) ? lastResort : undefined);
    if (!standIn) throw error;
    degrade(store, DEGRADED_REVALIDATE_S);
    if (isr && fallback) {
      addPageTags(healTags);
      healAfter(
        () => startLoad(hashed, options, context).stored,
        healTags,
        HEAL_RETRY_MS
      );
    }
    return previousAnswer(standIn);
  }
  if (isr) {
    degrade(store, DEGRADED_REVALIDATE_S);
    addPageTags(healTags);
    healAfter(() => load.stored, healTags);
  }
  return previousAnswer();
}

// Called before a cached page or its 404 is stored: reads a publication touched during the render are
// read again, and a page whose answer changed is kept a minute at most and deleted once it is stored.
export const confirmCatalogRender = async () => {
  const store = renderStore();
  if (!store?.isStaticGeneration) return;
  const reads = renderReads.get(store);
  if (!reads?.length) return;
  let current: CurrentState;
  try {
    current = await currentCatalogState(cacheOf(store), {
      authoritative: true,
      notBefore: Math.max(...reads.map(({ at }) => at))
    });
  } catch {
    return degrade(store, DEGRADED_REVALIDATE_S);
  }
  if (!current.confirmed) return degrade(store, DEGRADED_REVALIDATE_S);
  const touched = reads.filter(
    ({ scopes, latest }) => latestFor(current.state, scopes)[1] > latest[1]
  );
  if (!touched.length) return;
  renderStates.set(store, Promise.resolve(current));
  const unchanged = await Promise.all(
    touched.map((read) =>
      withTimeout(
        read.unchanged(),
        RECHECK_MS,
        "The catalog read was not checked in time"
      ).catch(() => false)
    )
  );
  for (const read of touched) {
    read.latest = latestFor(current.state, read.scopes);
  }
  if (unchanged.every(Boolean)) return;
  degrade(store, DEGRADED_REVALIDATE_S);
  if (store.isPrerendering) return;
  const tags = touched
    .filter((_, index) => !unchanged[index])
    .map(({ tag }) => tag);
  addPageTags(tags);
  healAfter(async () => true, tags);
  healAfter(async () => true, tags, HEAL_AGAIN_MS);
};

// Only an identity the CMS withdrew keeps its 404 until a publication; any other missing product is
// stored for a few minutes.
export const catalogNotFound = async (identity?: string): Promise<never> => {
  await confirmCatalogRender();
  const store = renderStore();
  const pending = store && renderStates.get(store);
  const state = pending
    ? (await pending.catch(() => undefined))?.state
    : undefined;
  if (!identity || state?.visibility[identity]?.[1] !== 0) {
    degrade(store, UNCONFIRMED_MISSING_REVALIDATE_S);
  }
  notFound();
};
