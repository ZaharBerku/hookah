import { waitUntil } from "@vercel/functions";
import type { MetadataRoute } from "next";
import { randomUUID } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

import { isDegraded } from "./degradedMark";
import {
  deleteSitemapValue,
  deploymentFallback,
  readSitemapValue,
  writeSitemapValue
} from "./sitemapStorage";

type Publication = {
  current: string;
  epoch?: string;
  seq?: number;
  retired?: string;
  fallback?: string;
  fallbackSeq?: number;
};
type Line = { epoch: string; seq: number };
type Newest = Line & { key: string };

const NEWEST = "newest";
const BUILD_TIMEOUT_MS = 55_000;
const MAX_VIEW_ATTEMPTS = 4;
const SUPERSEDED_TTL_SECONDS = 86_400;
const DEGRADED_TTL_SECONDS = 600;

const readPublication = async (): Promise<Publication> => {
  const value = await readSitemapValue("publication");
  return value ? JSON.parse(value) : { current: "initial" };
};

// Sequence numbers compare only within one epoch; a publication without one (lost from the
// cache, or written by an older deployment) starts a new epoch.
const lineOf = (state: Publication): Line | undefined =>
  typeof state.epoch === "string" && Number.isSafeInteger(state.seq)
    ? { epoch: state.epoch, seq: state.seq as number }
    : undefined;

const readNewest = async (): Promise<Newest | undefined> => {
  const value = await readSitemapValue(NEWEST);
  if (!value) return undefined;
  try {
    const newest = JSON.parse(value);
    return typeof newest?.epoch === "string" &&
      Number.isSafeInteger(newest.seq) &&
      typeof newest.key === "string"
      ? newest
      : undefined;
  } catch {
    return undefined;
  }
};

// A build superseded while it ran is newer than the fallback until the next invalidation folds it in.
const isAhead = (build: Line, state: Publication) => {
  const line = lineOf(state);
  return (
    !!line &&
    build.epoch === line.epoch &&
    build.seq < line.seq &&
    build.seq > (state.fallbackSeq ?? -1)
  );
};

// The newest complete sitemap besides the current one: a build kept after it was superseded, or
// the retired generation when it completed after the invalidation looked at it.
const newerFallback = async (state: Publication, newest?: Newest) => {
  const line = lineOf(state);
  let best: { seq: number; value: string } | undefined;
  let missing = false;
  if (newest && isAhead(newest, state)) {
    const value = await readSitemapValue(newest.key);
    if (value) best = { seq: newest.seq, value };
    else missing = true;
  }
  // A record from an older deployment has no sequence; its retired snapshot is never older than its fallback.
  const retiredSeq = line ? line.seq - 1 : 0;
  if (
    state.retired &&
    retiredSeq > Math.max(state.fallbackSeq ?? -1, best?.seq ?? -1)
  ) {
    const value = await readSitemapValue(state.retired);
    if (value) return { best: { seq: retiredSeq, value }, missing: false };
    missing = true;
  }
  return { best, missing };
};

const hasMoved = async (state: Publication, newest?: Newest) =>
  (await readPublication()).current !== state.current ||
  (await readNewest())?.key !== newest?.key;

// A snapshot can be promoted or replaced between reading the record and reading the snapshot;
// reading again then avoids serving the older fallback.
const readView = async () => {
  for (let attempt = 1; ; attempt++) {
    const state = await readPublication();
    const complete = await readSitemapValue(state.current);
    if (complete) return { state, complete };
    const newest = await readNewest();
    const { best, missing } = await newerFallback(state, newest);
    if (
      missing &&
      attempt < MAX_VIEW_ATTEMPTS &&
      (await hasMoved(state, newest))
    ) {
      continue;
    }
    return {
      state,
      newest,
      fallback: best?.value ?? state.fallback,
      fallbackSeq: best
        ? best.seq
        : lineOf(state)
          ? state.fallbackSeq
          : undefined
    };
  }
};

export const invalidateSitemap = async () => {
  const view = await readView();
  const { state, complete } = view;
  const line = lineOf(state);
  const newest = complete ? await readNewest() : view.newest;
  // Rotate the generation only after capturing the last complete response.
  const fallback = complete ?? view.fallback;
  const fallbackSeq = complete ? line?.seq ?? 0 : view.fallbackSeq;
  const next = randomUUID();
  await writeSitemapValue(
    "publication",
    JSON.stringify({
      current: next,
      epoch: line?.epoch ?? randomUUID(),
      seq: (line?.seq ?? 0) + 1,
      retired: state.current,
      fallback,
      fallbackSeq
    })
  );
  const observed = await readPublication();
  if (observed.current === state.current)
    throw new Error("Sitemap invalidation was not stored");
  if (observed.current === next) {
    if (state.retired) await deleteSitemapValue(state.retired);
    if (newest && newest.key !== state.retired) {
      await deleteSitemapValue(newest.key);
    }
  }
};

// Two builds finishing together may race; the higher one rewrites once, and a lost race only
// leaves an older, still valid build until the next invalidation.
const keepAsNewest = async (key: string, build: Line, state: Publication) => {
  if (!isAhead(build, state)) return false;
  const previous = await readNewest();
  if (
    previous?.epoch === build.epoch &&
    previous.seq >= build.seq &&
    previous.key !== key
  ) {
    return false;
  }
  const pointer = JSON.stringify({ ...build, key });
  await writeSitemapValue(NEWEST, pointer);
  const stored = await readNewest();
  if (stored && stored.key !== key) {
    if (stored.epoch === build.epoch && stored.seq >= build.seq) return false;
    await writeSitemapValue(NEWEST, pointer);
  }
  if (previous && previous.key !== key && previous.key !== state.retired) {
    await deleteSitemapValue(previous.key);
  }
  return true;
};

const withBuildDeadline = <T>(build: Promise<T>) =>
  new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("Sitemap build timed out")),
      BUILD_TIMEOUT_MS
    );
    timer.unref?.();
    build.then(resolve, reject).finally(() => clearTimeout(timer));
  });

let inFlight: Promise<MetadataRoute.Sitemap> | undefined;
let lastFailure: { revision: string; retryAt: number } | undefined;

const decode = (value: string): MetadataRoute.Sitemap =>
  JSON.parse(gunzipSync(Buffer.from(value, "base64")).toString());

const generateSnapshot = async (
  current: string,
  build: Line | undefined,
  generate: () => Promise<MetadataRoute.Sitemap>
) => {
  const entries = await generate();
  const packed = gzipSync(JSON.stringify(entries)).toString("base64");
  if (packed.length >= 2_000_000)
    throw new Error("Sitemap exceeds the shared cache item limit");
  const existing = await readSitemapValue(current);
  if (existing) return decode(existing);
  const superseded = (await readPublication()).current !== current;
  const degraded = isDegraded(entries);
  // A superseded build can lose the race for the pointer and be left behind; let the cache drop it.
  // A build from failed landing totals expires soon so the next read rebuilds it.
  const ttl = superseded
    ? SUPERSEDED_TTL_SECONDS
    : degraded
      ? DEGRADED_TTL_SECONDS
      : undefined;
  await writeSitemapValue(current, packed, ttl);
  const state = await readPublication();
  if (state.current !== current) {
    const kept = build && (await keepAsNewest(current, build, state));
    if (!kept && state.retired !== current) await deleteSitemapValue(current);
  } else if (!(await readSitemapValue(current))) {
    throw new Error("Sitemap snapshot was not stored");
  } else if (!degraded) {
    await deploymentFallback?.write(packed).catch(() => {});
  }
  return entries;
};

export const readSitemap = async (
  generate: () => Promise<MetadataRoute.Sitemap>
) => {
  const view = await readView();
  if (view.complete) return decode(view.complete);
  const { state } = view;
  const fallback =
    view.fallback ?? (await deploymentFallback?.read().catch(() => undefined));
  const { current } = state;
  if (
    fallback &&
    lastFailure?.revision === current &&
    lastFailure.retryAt > Date.now()
  ) {
    return decode(fallback);
  }

  // One build per worker: builds for every rotation would pile up while the catalog keeps changing.
  if (!inFlight) {
    inFlight = withBuildDeadline(
      generateSnapshot(current, lineOf(state), generate)
    )
      .catch((error) => {
        lastFailure = { revision: current, retryAt: Date.now() + 5000 };
        if (fallback) console.error("Sitemap refresh failed", error);
        throw error;
      })
      .finally(() => {
        inFlight = undefined;
      });
  }
  if (!fallback) return inFlight;
  waitUntil(inFlight.catch(() => {}));
  return decode(fallback);
};
