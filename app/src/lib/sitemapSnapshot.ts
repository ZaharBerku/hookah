import { waitUntil } from "@vercel/functions";
import type { MetadataRoute } from "next";
import { randomUUID } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

import {
  deleteSitemapValue,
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

const newerFallback = async (state: Publication, newest?: Newest) => {
  if (!newest || !isAhead(newest, state)) return undefined;
  const value = await readSitemapValue(newest.key);
  return value ? { seq: newest.seq, value } : undefined;
};

export const invalidateSitemap = async () => {
  const state = await readPublication();
  const line = lineOf(state);
  const complete = await readSitemapValue(state.current);
  const newest = await readNewest();
  const promoted = complete ? undefined : await newerFallback(state, newest);
  // Rotate the generation only after capturing the last complete response.
  const fallback = complete ?? promoted?.value ?? state.fallback;
  const fallbackSeq = complete
    ? line?.seq ?? 0
    : promoted?.seq ?? (line ? state.fallbackSeq : undefined);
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
  await writeSitemapValue(current, packed);
  const state = await readPublication();
  if (state.current !== current) {
    const kept = build && (await keepAsNewest(current, build, state));
    if (!kept && state.retired !== current) await deleteSitemapValue(current);
  } else if (!(await readSitemapValue(current))) {
    throw new Error("Sitemap snapshot was not stored");
  }
  return entries;
};

export const readSitemap = async (
  generate: () => Promise<MetadataRoute.Sitemap>
) => {
  const state = await readPublication();
  const { current } = state;
  const complete = await readSitemapValue(current);
  if (complete) return decode(complete);
  const fallback =
    (await newerFallback(state, await readNewest()))?.value ?? state.fallback;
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
