import { invalidateByTag } from "@vercel/functions";
import { staticGenerationAsyncStorage } from "next/dist/client/components/static-generation-async-storage.external";

import { previewDeployment } from "@/lib/catalogState";

export type PurgeMode = "invalidate" | "delete";

export const deploymentPageTag = (tag: string) =>
  previewDeployment ? `${previewDeployment}:${tag}` : tag;

export class PublishError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "PublishError";
    this.code = code;
  }
}

export const publishErrorCode = (error: unknown) =>
  (error as PublishError)?.name === "PublishError"
    ? (error as PublishError).code
    : undefined;

const PURGE_CHUNK = 16;
const REQUEST_CONTEXT = Symbol.for("@vercel/request-context");

const hostedPurge = () =>
  typeof (global as any)[REQUEST_CONTEXT]?.get?.()?.purge?.invalidateByTag ===
  "function";

const storage = () =>
  ((fetch as any).__nextGetStaticStore?.() ??
    staticGenerationAsyncStorage) as typeof staticGenerationAsyncStorage;

// Tags passed to `revalidateTag` are deleted only when the request ends, which renders and work
// after the response never reach, so pages are deleted through the data cache directly.
const deleteTags = async (tags: string[]) => {
  const cache =
    (storage().getStore() as any)?.incrementalCache ??
    (global as any).__incrementalCache;
  if (!cache) throw new Error("The data cache is unavailable");
  await cache.revalidateTag(tags);
};

// On Vercel pages are served while they are rebuilt; without the platform API a Vercel deployment
// fails instead of deleting warm pages, and a self-hosted server deletes them through Next.
export const purgePageTags = async (pageTags: string[]): Promise<PurgeMode> => {
  const tags = pageTags.map(deploymentPageTag);
  if (hostedPurge()) {
    try {
      for (let index = 0; index < tags.length; index += PURGE_CHUNK) {
        await invalidateByTag(tags.slice(index, index + PURGE_CHUNK));
      }
    } catch {
      throw new PublishError("PURGE_FAILED", "Page invalidation failed");
    }
    return "invalidate";
  }
  if (process.env.VERCEL) {
    throw new PublishError(
      "PURGE_UNAVAILABLE",
      "The hosting purge API is unavailable"
    );
  }
  await deleteTags(tags);
  return "delete";
};
