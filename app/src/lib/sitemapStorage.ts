import { getCache } from "@vercel/functions";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { baseUrl } from "@/utils/seo/alternates";

const scopeOf = (deployment?: string) =>
  createHash("sha256")
    .update(
      JSON.stringify([
        process.env.STRAPI_URL || "http://127.0.0.1:1337",
        baseUrl(),
        process.env.VERCEL_PROJECT_ID,
        deployment ?? null
      ])
    )
    .digest("hex");

const environment = process.env.VERCEL_ENV;
const deployment =
  environment === "production" || environment === "preview"
    ? process.env.VERCEL_DEPLOYMENT_ID ??
      process.env.VERCEL_URL ??
      process.env.VERCEL_GIT_COMMIT_SHA
    : undefined;
const scope = scopeOf(deployment);
const cacheFor = (scope: string) =>
  getCache({
    namespace: "sitemap-v1",
    keyHashFunction: (key) => scope + "-" + key
  });

const directory = join(process.cwd(), ".next", "cache", "sitemap-v1", scope);
const remote = process.env.VERCEL === "1" ? cacheFor(scope) : null;
const shared =
  remote && environment === "production" && deployment
    ? cacheFor(scopeOf())
    : null;

export const deploymentFallback = shared
  ? {
      async read(): Promise<string | undefined> {
        const latest = await shared.get("last-complete");
        if (typeof latest === "string") return latest;
        const previous = await shared.get("publication");
        const legacy =
          typeof previous === "string"
            ? (JSON.parse(previous) as { current?: string; fallback?: string })
            : undefined;
        const complete = await shared.get(legacy?.current ?? "initial");
        return typeof complete === "string" ? complete : legacy?.fallback;
      },
      async write(value: string) {
        await shared.set("last-complete", value);
      }
    }
  : null;

export const readSitemapValue = async (key: string): Promise<string | null> => {
  if (remote) {
    const value = await remote.get(key);
    return typeof value === "string" ? value : null;
  }
  try {
    return await readFile(join(directory, key), "utf8");
  } catch (error) {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  }
};

export const writeSitemapValue = async (
  key: string,
  value: string,
  ttl?: number
) => {
  if (remote) return remote.set(key, value, ttl ? { ttl } : undefined);
  await mkdir(directory, { recursive: true });
  const temporary = join(directory, randomUUID() + ".tmp");
  try {
    await writeFile(temporary, value);
    await rename(temporary, join(directory, key));
  } finally {
    await rm(temporary, { force: true });
  }
};

export const deleteSitemapValue = async (key: string) => {
  if (remote) return remote.delete(key);
  await rm(join(directory, key), { force: true });
};
