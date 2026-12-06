import { waitUntil } from "@vercel/functions";
import { revalidatePath, revalidateTag } from "next/cache";

import { CATALOG_CACHE_TAG } from "./catalogCacheKeys";
import { invalidateSitemap } from "./sitemapSnapshot";

export { CATALOG_CACHE_TAG, CATALOG_CACHE_VERSION } from "./catalogCacheKeys";

const ORDER_INVALIDATION_WAIT_MS = 1000;

type PendingRevalidates = Record<string, Promise<unknown>>;

const pendingRevalidates = (): PendingRevalidates | undefined =>
  (fetch as any).__nextGetStaticStore?.()?.getStore()?.pendingRevalidates;

export const refreshCatalog = () => {
  revalidateTag(CATALOG_CACHE_TAG);
  revalidatePath("/", "layout");
  return invalidateSitemap();
};

export const invalidateCatalogAfterOrder = () => {
  try {
    revalidateTag(CATALOG_CACHE_TAG);
    waitUntil(
      invalidateSitemap().catch((error) =>
        console.error("Sitemap invalidation failed", error)
      )
    );
    const pending = pendingRevalidates();
    const call = pending?.[CATALOG_CACHE_TAG];
    if (!pending || !call) return;
    // Next holds the response open until pending revalidations settle.
    let timer: ReturnType<typeof setTimeout> | undefined;
    pending[CATALOG_CACHE_TAG] = Promise.race([
      call,
      new Promise((resolve) => {
        timer = setTimeout(resolve, ORDER_INVALIDATION_WAIT_MS);
      })
    ]).finally(() => clearTimeout(timer));
  } catch (error) {
    console.error("Catalog cache invalidation after an order failed", error);
  }
};
