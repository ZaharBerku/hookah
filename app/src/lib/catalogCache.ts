import { revalidatePath, revalidateTag } from "next/cache";

export const CATALOG_CACHE_TAG = "strapi-catalog";
export const CATALOG_CACHE_VERSION = "catalog-v2";

const ORDER_INVALIDATION_WAIT_MS = 1000;

type PendingRevalidates = Record<string, Promise<unknown>>;

const pendingRevalidates = (): PendingRevalidates | undefined =>
  (fetch as any).__nextGetStaticStore?.()?.getStore()?.pendingRevalidates;

export const refreshCatalog = () => {
  revalidateTag(CATALOG_CACHE_TAG);
  revalidatePath("/", "layout");
};

export const invalidateCatalogAfterOrder = () => {
  try {
    revalidateTag(CATALOG_CACHE_TAG);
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
