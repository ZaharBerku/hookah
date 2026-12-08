import { getCache } from "@vercel/functions";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { baseUrl } from "@/utils/seo/alternates";

const scope = createHash("sha256")
  .update(
    JSON.stringify([
      process.env.STRAPI_URL || "http://127.0.0.1:1337",
      baseUrl(),
      process.env.VERCEL_PROJECT_ID,
      process.env.VERCEL_ENV === "preview"
        ? process.env.VERCEL_DEPLOYMENT_ID ??
          process.env.VERCEL_URL ??
          process.env.VERCEL_GIT_COMMIT_SHA
        : null
    ])
  )
  .digest("hex");

const directory = join(process.cwd(), ".next", "cache", "sitemap-v1", scope);
const remote =
  process.env.VERCEL === "1"
    ? getCache({
        namespace: "sitemap-v1",
        keyHashFunction: (key) => scope + "-" + key
      })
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
