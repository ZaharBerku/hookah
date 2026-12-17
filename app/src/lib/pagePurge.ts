import { invalidateByTag } from "@vercel/functions";
import { revalidateTag } from "next/cache";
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

// Next records revalidated tags on a request scope and deletes them only when the request ends,
// so tags revalidated later (renders, background work) are deleted here from a scope of their own.
const deleteTags = async (tags: string[]) => {
  const current = storage().getStore() as any;
  const scope: any = {
    incrementalCache: current?.incrementalCache,
    isStaticGeneration: false,
    urlPathname: "/"
  };
  storage().run(scope, () => {
    for (const tag of tags) revalidateTag(tag);
  });
  await Promise.all([
    scope.incrementalCache.revalidateTag(scope.revalidatedTags ?? []),
    ...Object.values(scope.pendingRevalidates ?? {})
  ]);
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
