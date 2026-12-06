import { waitUntil } from "@vercel/functions";
import type { MetadataRoute } from "next";
import { randomUUID } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

import {
  deleteSitemapValue,
  readSitemapValue,
  writeSitemapValue
} from "./sitemapStorage";

type Publication = { current: string; retired?: string; fallback?: string };

const readPublication = async (): Promise<Publication> => {
  const value = await readSitemapValue("publication");
  return value ? JSON.parse(value) : { current: "initial" };
};

export const invalidateSitemap = async () => {
  const state = await readPublication();
  const complete = await readSitemapValue(state.current);
  // Rotate the generation only after capturing the last complete response.
  const fallback = complete ?? state.fallback;
  const next = randomUUID();
  await writeSitemapValue(
    "publication",
    JSON.stringify({ current: next, retired: state.current, fallback })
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
  const { current, fallback } = await readPublication();
  const complete = await readSitemapValue(current);
  if (complete) return decode(complete);
  if (
    fallback &&
    lastFailure?.revision === current &&
    lastFailure.retryAt > Date.now()
  ) {
    return decode(fallback);
  }

  if (inFlight?.revision !== current) {
    const result = generateSnapshot(current, generate)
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
