import {
  HTTPAccessErrorStatus,
  getAccessFallbackHTTPStatus,
  isHTTPAccessFallbackError
} from "next/dist/client/components/http-access-fallback/http-access-fallback";
import {
  type WorkStore,
  workAsyncStorage
} from "next/dist/server/app-render/work-async-storage.external";
import {
  type PrerenderStoreLegacy,
  workUnitAsyncStorage
} from "next/dist/server/app-render/work-unit-async-storage.external";
import type { IncrementalCache } from "next/dist/server/lib/incremental-cache";

export type RenderStore = {
  readonly incrementalCache?: IncrementalCache;
  readonly isStaticGeneration: boolean;
  readonly isPrerendering: boolean;
  revalidate?: number | false;
  tags?: string[];
};

const renderStores = new WeakMap<WorkStore, RenderStore>();

const prerenderStore = () => {
  const unit = workUnitAsyncStorage.getStore();
  return unit?.type === "prerender-legacy"
    ? (unit as PrerenderStoreLegacy)
    : undefined;
};

export const currentWork = (): any => workAsyncStorage.getStore();

const createRenderStore = (
  work: WorkStore,
  prerender: PrerenderStoreLegacy | undefined
): RenderStore => {
  // Tags set outside a static render are kept here so readers see what they set.
  let spareTags: string[] | undefined;
  return {
    incrementalCache: work.incrementalCache,
    isStaticGeneration: Boolean(prerender),
    isPrerendering: Boolean(work.isBuildTimePrerendering),
    get revalidate() {
      return prerender?.revalidate;
    },
    set revalidate(value) {
      if (prerender && typeof value === "number") prerender.revalidate = value;
    },
    get tags() {
      return prerender ? prerender.tags ?? undefined : spareTags;
    },
    set tags(value) {
      if (prerender) prerender.tags = value ?? null;
      else spareTags = value;
    }
  };
};

const prerenderOf = new WeakMap<RenderStore, PrerenderStoreLegacy>();

/** One object per render: what the catalog cache reads and sets on the page being rendered. */
export const renderStore = (): RenderStore | undefined => {
  const work = workAsyncStorage.getStore();
  if (!work) return undefined;
  let store = renderStores.get(work);
  if (!store) {
    const prerender = prerenderStore();
    store = createRenderStore(work, prerender);
    if (prerender) prerenderOf.set(store, prerender);
    renderStores.set(work, store);
  }
  return store;
};

/**
 * Runs `run` with the page's work-unit store exited, so its fetches neither tag the page nor end its
 * static generation, while reads inside still see the page's render flags.
 */
export const runOutsidePrerender = <R>(
  extra: Record<string, unknown>,
  run: () => R
): R => {
  const work = workAsyncStorage.getStore();
  const copy = { ...work, ...extra } as WorkStore;
  if (work) {
    const parent = renderStore()!;
    renderStores.set(copy, createRenderStore(copy, prerenderOf.get(parent)));
  }
  return workUnitAsyncStorage.exit(() => workAsyncStorage.run(copy, run));
};

export const incrementalCacheOf = (): IncrementalCache | undefined =>
  workAsyncStorage.getStore()?.incrementalCache ??
  (globalThis as any).__incrementalCache;

type KeyedCache = Pick<IncrementalCache, "generateCacheKey">;

export const cacheKey = (cache: KeyedCache, url: string, init?: RequestInit) =>
  cache.generateCacheKey(url, init);

export const isNotFound = (error: unknown) =>
  isHTTPAccessFallbackError(error) &&
  getAccessFallbackHTTPStatus(error) === HTTPAccessErrorStatus.NOT_FOUND;
