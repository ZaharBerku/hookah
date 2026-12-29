import { waitUntil } from "@vercel/functions";

import {
  LISTS_PAGE_TAG,
  PROMO_LISTS_PAGE_TAG,
  STOCK_LISTS_PAGE_TAG,
  UNBOUNDED_LISTS_PAGE_TAG,
  groupPageTag,
  isListKey,
  listPageTag,
  productNumberPageTag,
  productPageTag,
  stockListPageTag
} from "@/lib/catalogRead";
import {
  type CatalogCache,
  type CatalogState,
  confirmPublishedState,
  previewDeployment,
  publishPreviewOverlay
} from "@/lib/catalogState";
import { fetchCatalog } from "@/lib/catalogTransport";
import { incrementalCacheOf } from "@/lib/nextStore";
import { PublishError, publishErrorCode, purgePageTags } from "@/lib/pagePurge";
import { invalidateSitemap } from "@/lib/sitemapSnapshot";
import { NO_PROMO_CATEGORIES } from "@/utils/catalog/categories";
import { parseOdId } from "@/utils/seo/productRoute";

export { PublishError, publishErrorCode };

export type CatalogProduct = { odId?: number; compositeId?: string };

export type CatalogChange = {
  all?: boolean;
  products?: CatalogProduct[];
  groups?: string[];
  lists?: string[];
  stockLists?: string[];
  stockProducts?: number[];
};

export type PublishRequest = CatalogChange & {
  revision?: number;
  epoch?: string;
  settle?: boolean;
};

const STRAPI_URL = process.env.STRAPI_URL || "http://127.0.0.1:1337";
const PUBLICATION_PATH = "/api/storefront/catalog-publications";
const ORDER_PUBLICATION_PATH = "/api/storefront/order-publications";
const PUBLICATION_TIMEOUT_MS = 5000;
const MAX_PRODUCTS = 200;
const MAX_GROUPS = 50;
const MAX_LISTS = 150;
const GROUP = /^tobacco:[a-z0-9][a-z0-9-]{0,99}$/;
const ORDER_PUBLISH_TIMEOUT_MS = 8000;
// Pages whose render was already past its publication check when the first purge arrived are
// deleted once more.
const SECOND_PURGE_MS = 3000;

// Listings a change is limited to; anything else leaves every listing in scope.
const normalizeLists = (lists: unknown) => {
  if (!Array.isArray(lists) || !lists.every(isListKey)) return undefined;
  const keys = Array.from(new Set<string>(lists)).sort();
  return keys.length <= MAX_LISTS ? keys : undefined;
};

/** A change the CMS can scope; anything it cannot describe is a full refresh. */
// Numbers of the products whose stock moved; anything else leaves every listing in scope.
const normalizeNumbers = (numbers: unknown) => {
  if (numbers === undefined) return [];
  if (
    !Array.isArray(numbers) ||
    numbers.length > MAX_PRODUCTS ||
    !numbers.every((number) => parseOdId(String(number)) === number)
  ) {
    return undefined;
  }
  return Array.from(new Set<number>(numbers)).sort((a, b) => a - b);
};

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
      ).sort()
    : [];
  if (groups.length > MAX_GROUPS) return { all: true };
  const stockLists =
    change.stockLists === undefined ? [] : normalizeLists(change.stockLists);
  const stockProducts = normalizeNumbers(change.stockProducts);
  const lists = stockLists && stockProducts && normalizeLists(change.lists);
  return {
    products,
    ...(groups.length && { groups }),
    ...(lists && { lists }),
    ...(lists && stockLists?.length && { stockLists }),
    ...(lists && stockProducts?.length && { stockProducts })
  };
};

const inPromoLists = (key: string) =>
  !(NO_PROMO_CATEGORIES as readonly string[]).includes(key.split(":")[0]);

/** Public page tags affected by a change: the products and every page that shows one, listings they can enter or leave, pages derived from their group, or every catalog page. */
export const pageTagsFor = (change: CatalogChange) => {
  if (change.all || !change.products) return ["catalog"];
  const tags = new Set<string>([LISTS_PAGE_TAG]);
  if (change.lists) {
    const stock = change.stockLists ?? [];
    tags.clear();
    tags.add(UNBOUNDED_LISTS_PAGE_TAG);
    if (stock.length) tags.add(STOCK_LISTS_PAGE_TAG);
    if (stock.some(inPromoLists)) tags.add(PROMO_LISTS_PAGE_TAG);
    for (const key of stock) tags.add(stockListPageTag(key));
    for (const odId of change.stockProducts ?? []) {
      tags.add(productNumberPageTag(odId));
    }
    for (const key of change.lists) tags.add(listPageTag(key));
  }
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
  } catch (error) {
    throw new PublishError(
      "PUBLICATION_FAILED",
      "The CMS did not answer",
      error
    );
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
  const cache = incrementalCacheOf();
  if (!cache) {
    throw new PublishError("STATE_UNAVAILABLE", "The data cache is missing");
  }
  return cache as unknown as CatalogCache;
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
      "The publication state could not be confirmed",
      error
    );
  }
};

const markSitemapStale = async () => {
  try {
    await invalidateSitemap();
  } catch (error) {
    throw new PublishError(
      "SITEMAP_FAILED",
      "The sitemap was not marked stale",
      error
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

// Records a publication, or confirms that the CMS state covers `revision` (0: its current state);
// workers get the confirmed state before pages are deleted.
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
  await purgePageTags(tags);
  purgeAgainLater(tags);
  if (!request.settle) await markSitemapStale();
  return { revision: state.revision, scope };
};

// Without the CMS's revision for the order, its current state is confirmed; that can predate a deferred stock move.
const CURRENT_STATE = 0;

// The CMS reads the order as it is now, which may no longer hold every product the storefront accepted.
const namesEvery = (named: unknown, accepted: CatalogProduct[]) => {
  if (!Array.isArray(named)) return false;
  const ids = new Set(named.map((product) => product?.compositeId));
  return accepted.every(
    ({ compositeId }) => compositeId !== undefined && ids.has(compositeId)
  );
};

/** The publication the CMS made, or makes now, for an accepted order's stock moves, with the listings they are limited to when it read them for every accepted product. */
const orderPublication = async (
  orderId: number,
  accepted: CatalogProduct[]
) => {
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
  const { epoch, revision, products, lists, stockLists, stockProducts } =
    (await response.json()) as CatalogChange & {
      epoch?: unknown;
      revision?: unknown;
    };
  return typeof epoch === "string" &&
    typeof revision === "number" &&
    Number.isInteger(revision) &&
    revision > 0
    ? {
        epoch,
        revision,
        ...(lists &&
          namesEvery(products, accepted) && {
            lists,
            stockLists,
            stockProducts
          })
      }
    : undefined;
};

// Refreshes this deployment's pages of an order's products in the background, against the revision
// that covers its stock moves; never publishes.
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
          ? await orderPublication(order, scope.products ?? []).catch(
              () => undefined
            )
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
