import { waitUntil } from "@vercel/functions";
import { staticGenerationAsyncStorage } from "next/dist/client/components/static-generation-async-storage.external";

import { LISTS_PAGE_TAG, productPageTag } from "@/lib/catalogRead";
import {
  type CatalogCache,
  type CatalogState,
  confirmPublishedState
} from "@/lib/catalogState";
import { fetchCatalog } from "@/lib/catalogTransport";
import {
  PublishError,
  type PurgeMode,
  publishErrorCode,
  purgePageTags
} from "@/lib/pagePurge";
import { parseOdId } from "@/utils/seo/productRoute";

export { PublishError, publishErrorCode };

export type CatalogProduct = { odId?: number; compositeId?: string };

export type CatalogChange = {
  all?: boolean;
  products?: CatalogProduct[];
};

export type PublishRequest = CatalogChange & {
  revision?: number;
  epoch?: string;
  settle?: boolean;
};

export type PublishMode = PurgeMode;

const STRAPI_URL = process.env.STRAPI_URL || "http://127.0.0.1:1337";
const PUBLICATION_PATH = "/api/storefront/catalog-publications";
const PUBLICATION_TIMEOUT_MS = 5000;
const MAX_PRODUCTS = 200;
const ORDER_PUBLISH_TIMEOUT_MS = 8000;

/** A change the CMS can scope; anything it cannot describe is a full refresh. */
export const normalizeChange = (change: CatalogChange = {}): CatalogChange => {
  if (change.all === true || !Array.isArray(change.products)) {
    return { all: true };
  }
  const products: CatalogProduct[] = [];
  const seen = new Set<string>();
  for (const product of change.products) {
    const odId = Number(product?.odId);
    const knownOdId =
      Number.isInteger(odId) && parseOdId(String(odId)) !== undefined
        ? odId
        : undefined;
    const compositeId =
      typeof product?.compositeId === "string" &&
      product.compositeId.length <= 200
        ? product.compositeId
        : undefined;
    if (
      knownOdId === undefined &&
      (compositeId === undefined || parseOdId(compositeId) === undefined)
    ) {
      return { all: true };
    }
    const key = `${knownOdId ?? ""}:${compositeId ?? ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    products.push({
      ...(knownOdId !== undefined && { odId: knownOdId }),
      ...(compositeId && { compositeId })
    });
  }
  if (!products.length || products.length > MAX_PRODUCTS) return { all: true };
  return { products };
};

/** Public page tags affected by a change: the products, pages that list them, or every catalog page. */
export const pageTagsFor = (change: CatalogChange) => {
  if (change.all || !change.products) return ["catalog"];
  const tags = new Set<string>();
  for (const { odId, compositeId } of change.products) {
    if (odId !== undefined) tags.add(productPageTag(odId));
    const number = compositeId ? parseOdId(compositeId) : undefined;
    if (number !== undefined) tags.add(productPageTag(number));
  }
  tags.add(LISTS_PAGE_TAG);
  return Array.from(tags);
};

const requestPublication = async (change: CatalogChange) => {
  const secret = process.env.REVALIDATE_SECRET;
  let response: Response;
  try {
    response = await fetchCatalog(`${STRAPI_URL}${PUBLICATION_PATH}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${secret ?? ""}`,
        "content-type": "application/json"
      },
      body: JSON.stringify(change),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(PUBLICATION_TIMEOUT_MS)
    });
  } catch {
    throw new PublishError("PUBLICATION_FAILED", "The CMS did not answer");
  }
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    throw new PublishError(
      "PUBLICATION_FAILED",
      `The CMS answered ${response.status}`
    );
  }
  const { scope, state } = (await response.json()) as {
    scope: CatalogChange;
    state: CatalogState;
  };
  return { scope: normalizeChange(scope), state };
};

const currentCache = () => {
  const store =
    (fetch as any).__nextGetStaticStore?.()?.getStore() ??
    staticGenerationAsyncStorage.getStore();
  const cache =
    store?.incrementalCache ?? (global as any).__incrementalCache;
  if (!cache) {
    throw new PublishError("STATE_UNAVAILABLE", "The data cache is missing");
  }
  return cache as CatalogCache;
};

/**
 * Makes a catalog change public: records a publication with the CMS unless the CMS already did,
 * stores the confirmed publication state for every worker, then marks the affected pages stale.
 */
export const publishCatalogChange = async (request: PublishRequest) => {
  const cache = currentCache();
  let scope = normalizeChange(request);
  let minimum: { epoch?: string; revision?: number } | undefined;
  if (request.revision === undefined) {
    const published = await requestPublication(scope);
    scope = published.scope;
    minimum = {
      epoch: published.state.epoch,
      revision: published.state.revision
    };
  } else {
    minimum = { epoch: request.epoch, revision: request.revision };
  }
  let confirmed;
  try {
    confirmed = await confirmPublishedState(cache, minimum);
  } catch {
    throw new PublishError(
      "STATE_UNAVAILABLE",
      "The publication state could not be confirmed"
    );
  }
  if (!confirmed.stored) {
    console.error("The shared catalog publication state was not stored");
  }
  const mode = await purgePageTags(pageTagsFor(scope));
  return { mode, revision: confirmed.state.revision, scope };
};

// The CMS publishes an order's stock move in the order's own transaction, so any state read after
// the order was accepted already includes it.
const ALREADY_PUBLISHED = 0;

/** Refreshes this deployment's pages of an accepted order's products in the background; never publishes. */
export const publishAfterOrder = (products: CatalogProduct[]) => {
  const scope = normalizeChange({ products });
  if (scope.all) return Promise.resolve();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = Promise.race([
    publishCatalogChange({ ...scope, revision: ALREADY_PUBLISHED }),
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new PublishError("TIMEOUT", "Publication took too long")),
        ORDER_PUBLISH_TIMEOUT_MS
      );
    })
  ])
    .catch((error) => {
      console.error("Catalog publication after an order failed", {
        code: publishErrorCode(error) ?? "UNKNOWN"
      });
    })
    .finally(() => clearTimeout(timer));
  waitUntil(work);
  return work;
};
