import { waitUntil } from "@vercel/functions";
import { staticGenerationAsyncStorage } from "next/dist/client/components/static-generation-async-storage.external";

import {
  LISTS_PAGE_TAG,
  groupPageTag,
  productPageTag
} from "@/lib/catalogRead";
import {
  type CatalogCache,
  type CatalogState,
  confirmPublishedState,
  previewDeployment,
  publishPreviewOverlay
} from "@/lib/catalogState";
import { fetchCatalog } from "@/lib/catalogTransport";
import {
  PublishError,
  type PurgeMode,
  publishErrorCode,
  purgePageTags
} from "@/lib/pagePurge";
import { invalidateSitemap } from "@/lib/sitemapSnapshot";
import { parseOdId } from "@/utils/seo/productRoute";

export { PublishError, publishErrorCode };

export type CatalogProduct = { odId?: number; compositeId?: string };

export type CatalogChange = {
  all?: boolean;
  products?: CatalogProduct[];
  groups?: string[];
};

export type PublishRequest = CatalogChange & {
  revision?: number;
  epoch?: string;
  settle?: boolean;
};

export type PublishMode = PurgeMode;

const STRAPI_URL = process.env.STRAPI_URL || "http://127.0.0.1:1337";
const PUBLICATION_PATH = "/api/storefront/catalog-publications";
const ORDER_PUBLICATION_PATH = "/api/storefront/order-publications";
const PUBLICATION_TIMEOUT_MS = 5000;
const MAX_PRODUCTS = 200;
const MAX_GROUPS = 50;
const GROUP = /^tobacco:[a-z0-9][a-z0-9-]{0,99}$/;
const ORDER_PUBLISH_TIMEOUT_MS = 8000;
// Pages whose render was already past its publication check when the first purge arrived are
// marked stale once more.
const SECOND_PURGE_MS = 3000;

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
      product.compositeId.length > 0 &&
      product.compositeId.length <= 200
        ? product.compositeId
        : undefined;
    if (knownOdId === undefined && compositeId === undefined) {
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
  const groups = Array.isArray(change.groups)
    ? Array.from(
        new Set(
          change.groups.filter(
            (group): group is string =>
              typeof group === "string" && GROUP.test(group)
          )
        )
      )
        .sort()
        .slice(0, MAX_GROUPS)
    : [];
  return groups.length ? { products, groups } : { products };
};

/** Public page tags affected by a change: the products, pages that list them or derive from their group, or every catalog page. */
export const pageTagsFor = (change: CatalogChange) => {
  if (change.all || !change.products) return ["catalog"];
  const tags = new Set<string>([LISTS_PAGE_TAG]);
  for (const { compositeId } of change.products) {
    if (compositeId) tags.add(productPageTag(compositeId));
  }
  for (const group of change.groups ?? []) tags.add(groupPageTag(group));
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
  if (!Number.isInteger(state?.revision) || typeof state?.epoch !== "string") {
    throw new PublishError("PUBLICATION_FAILED", "The CMS answer is malformed");
  }
  return { scope: normalizeChange(scope), state };
};

const currentCache = () => {
  const store =
    (fetch as any).__nextGetStaticStore?.()?.getStore() ??
    staticGenerationAsyncStorage.getStore();
  const cache = store?.incrementalCache ?? (global as any).__incrementalCache;
  if (!cache) {
    throw new PublishError("STATE_UNAVAILABLE", "The data cache is missing");
  }
  return cache as CatalogCache;
};

const confirm = async (
  cache: CatalogCache,
  minimum: { epoch?: string; revision: number }
) => {
  try {
    return await confirmPublishedState(cache, minimum);
  } catch (error) {
    throw new PublishError(
      (error as { code?: string })?.code ?? "STATE_UNAVAILABLE",
      "The publication state could not be confirmed"
    );
  }
};

const markSitemapStale = async () => {
  try {
    await invalidateSitemap();
  } catch {
    throw new PublishError(
      "SITEMAP_FAILED",
      "The sitemap was not marked stale"
    );
  }
};

const purgeAgainLater = (tags: string[]) => {
  waitUntil(
    new Promise((resolve) => setTimeout(resolve, SECOND_PURGE_MS))
      .then(() => purgePageTags(tags))
      .catch(() => undefined)
  );
};

/**
 * Makes a catalog change public: records a publication, or confirms that the CMS state covers a given
 * revision (0 means its current state). Workers get the confirmed state before pages are marked stale.
 */
export const publishCatalogChange = async (request: PublishRequest) => {
  const cache = currentCache();
  let scope = normalizeChange(request);
  let state: CatalogState;
  if (request.revision !== undefined) {
    state = await confirm(cache, {
      epoch: request.epoch,
      revision: request.revision
    });
  } else if (previewDeployment) {
    scope = { all: true };
    state = await confirm(cache, { revision: 0 });
    if (!(await publishPreviewOverlay(cache).catch(() => false))) {
      throw new PublishError(
        "STATE_UNAVAILABLE",
        "The preview publication could not be stored"
      );
    }
  } else {
    const published = await requestPublication(scope);
    scope = published.scope;
    state = await confirm(cache, {
      epoch: published.state.epoch,
      revision: published.state.revision
    });
  }
  const tags = pageTagsFor(scope);
  const mode = await purgePageTags(tags);
  purgeAgainLater(tags);
  if (!request.settle) await markSitemapStale();
  return { mode, revision: state.revision, scope };
};

// Without the CMS's revision for the order, its current state is confirmed; that can predate a deferred stock move.
const CURRENT_STATE = 0;

/** The publication the CMS made, or makes now, for an accepted order's stock moves. */
const orderPublication = async (orderId: number) => {
  const response = await fetchCatalog(
    `${STRAPI_URL}${ORDER_PUBLICATION_PATH}`,
    {
      method: "POST",
      headers: {
        authorization: `Bearer ${process.env.REVALIDATE_SECRET ?? ""}`,
        "content-type": "application/json"
      },
      body: JSON.stringify({ order: orderId }),
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(PUBLICATION_TIMEOUT_MS)
    }
  );
  if (response.status !== 200) {
    await response.body?.cancel().catch(() => {});
    return undefined;
  }
  const { epoch, revision } = (await response.json()) as {
    epoch?: unknown;
    revision?: unknown;
  };
  return typeof epoch === "string" &&
    typeof revision === "number" &&
    Number.isInteger(revision) &&
    revision > 0
    ? { epoch, revision }
    : undefined;
};

/**
 * Refreshes this deployment's pages of an accepted order's products in the background, confirming
 * the revision that covers the order's stock moves; never publishes.
 */
export const publishAfterOrder = (
  products: CatalogProduct[],
  orderId?: string
) => {
  const scope = normalizeChange({ products });
  if (scope.all) return Promise.resolve();
  const order = Number(orderId);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = Promise.race([
    (async () => {
      const covering =
        Number.isInteger(order) && order > 0
          ? await orderPublication(order).catch(() => undefined)
          : undefined;
      return publishCatalogChange({
        ...scope,
        ...(covering ?? { revision: CURRENT_STATE })
      });
    })(),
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
