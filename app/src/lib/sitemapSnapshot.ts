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
  seq?: number;
  retired?: string;
  fallback?: string;
  fallbackSeq?: number;
};

const NEWEST = "newest";

const readPublication = async (): Promise<Publication> => {
  const value = await readSitemapValue("publication");
  return value ? JSON.parse(value) : { current: "initial" };
};

// A generation superseded while it was being built is kept apart from the publication,
// so it can replace an older fallback without racing invalidations for that key.
const readNewest = async () => {
  const value = await readSitemapValue(NEWEST);
  const split = value?.indexOf(":") ?? -1;
  if (!value || split < 1) return undefined;
  return { seq: Number(value.slice(0, split)), value: value.slice(split + 1) };
};

const resolveFallback = async (state: Publication) => {
  const newest = await readNewest();
  return newest && newest.seq > (state.fallbackSeq ?? -1)
    ? newest.value
    : state.fallback;
};

export const invalidateSitemap = async () => {
  const state = await readPublication();
  const seq = state.seq ?? 0;
  const complete = await readSitemapValue(state.current);
  // Rotate the generation only after capturing the last complete response.
  const fallback = complete ?? state.fallback;
  const fallbackSeq = complete ? seq : state.fallbackSeq;
  const next = randomUUID();
  await writeSitemapValue(
    "publication",
    JSON.stringify({
      current: next,
      seq: seq + 1,
      retired: state.current,
      fallback,
      fallbackSeq
    })
  );
  const observed = await readPublication();
  if (observed.current === state.current)
    throw new Error("Sitemap invalidation was not stored");
  if (observed.current === next && state.retired) {
    await deleteSitemapValue(state.retired);
  }
};

let inFlight:
  | { revision: string; result: Promise<MetadataRoute.Sitemap> }
  | undefined;
let lastFailure: { revision: string; retryAt: number } | undefined;

const decode = (value: string): MetadataRoute.Sitemap =>
  JSON.parse(gunzipSync(Buffer.from(value, "base64")).toString());

const generateSnapshot = async (
  current: string,
  seq: number,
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
    const newest = await readNewest();
    if (seq > Math.max(newest?.seq ?? -1, state.fallbackSeq ?? -1)) {
      await writeSitemapValue(NEWEST, `${seq}:${packed}`);
    }
  }
  if (state.current !== current && state.retired !== current) {
    await deleteSitemapValue(current);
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
  const fallback = await resolveFallback(state);
  if (
    fallback &&
    lastFailure?.revision === current &&
    lastFailure.retryAt > Date.now()
  ) {
    return decode(fallback);
  }

  // One build per worker: builds for every rotation would pile up while the catalog keeps changing.
  if (!inFlight) {
    const result = generateSnapshot(current, state.seq ?? 0, generate)
      .catch((error) => {
        lastFailure = { revision: current, retryAt: Date.now() + 5000 };
        if (fallback) console.error("Sitemap refresh failed", error);
        throw error;
      })
      .finally(() => {
        if (inFlight?.revision === current) inFlight = undefined;
      });
    inFlight = { revision: current, result };
  }
  if (!fallback) return inFlight.result;
  waitUntil(inFlight.result.catch(() => {}));
  return decode(fallback);
};
