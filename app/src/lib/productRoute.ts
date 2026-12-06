import { GET_PRODUCT_ROUTE_QUERY } from "@/query/productRoute";
import { print } from "graphql";

import { cachedCatalog, fetchCatalogData } from "@/lib/server";
import { waitForRead, withReadDeadline } from "@/lib/withTimeout";
import {
  buildProductIndex,
  lookupProductPath,
  parseOdId
} from "@/utils/seo/productRoute";

type Locale = "uk" | "ru";
type Row = { attributes: any };
type Path = string[] | null;

const LOOKUP_TIMEOUT_MS = 5_000;
const QUERY_KEY = print(GET_PRODUCT_ROUTE_QUERY);

// Rejecting keeps the answer out of the data cache.
class NotStored {
  path: Path;
  constructor(path: Path) {
    this.path = path;
  }
}

const fetchRows = async (
  locale: Locale,
  filters: Record<string, unknown>,
  parent: AbortSignal
) => {
  const { products } = await withReadDeadline(
    (signal) =>
      fetchCatalogData(GET_PRODUCT_ROUTE_QUERY, { locale, filters }, signal),
    LOOKUP_TIMEOUT_MS,
    "Strapi did not answer the product route lookup",
    parent
  );
  const rows: Row[] | undefined = products?.data;
  const total = products?.meta?.pagination?.total;
  if (
    !Array.isArray(rows) ||
    typeof total !== "number" ||
    total > rows.length
  ) {
    throw new Error("Strapi returned an incomplete product route list");
  }
  return rows;
};

// Equality filters only, so each request reads a few indexed rows.
const resolvePath = async (
  locale: Locale,
  compositeId: string,
  odId: number,
  signal: AbortSignal
) => {
  const uk = await fetchRows(
    "uk",
    {
      or: [{ compositeId: { eq: compositeId } }, { odId: { eq: odId } }]
    },
    signal
  );
  const ids = Array.from(
    new Set(uk.map(({ attributes }) => attributes.compositeId))
  ).filter((id): id is string => typeof id === "string");
  const published =
    locale === "uk" || !ids.length
      ? uk
      : await fetchRows(locale, { compositeId: { in: ids } }, signal);
  const path = lookupProductPath(buildProductIndex(uk, published), compositeId);
  // Only existing compositeIds are stored, so arbitrary URLs add no entries.
  if (!ids.includes(compositeId)) throw new NotStored(path ?? null);
  return path ?? null;
};

type Lookup = {
  result: Promise<Path>;
  controller: AbortController;
  readers: number;
};
const inFlight = new Map<string, Lookup>();

export const findProductPath = async (
  locale: Locale,
  compositeId: string,
  signal?: AbortSignal
) => {
  signal?.throwIfAborted();
  const odId = parseOdId(compositeId);
  if (odId === undefined) return;
  const key = JSON.stringify([locale, compositeId]);
  let pending = inFlight.get(key);
  if (!pending) {
    const controller = new AbortController();
    const result = cachedCatalog([QUERY_KEY, locale, compositeId], () =>
      resolvePath(locale, compositeId, odId, controller.signal)
    ).catch((error) => {
      if (error instanceof NotStored) return error.path;
      throw error;
    });
    pending = { result, controller, readers: 0 };
    inFlight.set(key, pending);
  }
  pending.readers++;
  try {
    return (await waitForRead(pending.result, signal)) ?? undefined;
  } finally {
    if (--pending.readers === 0) {
      inFlight.delete(key);
      pending.controller.abort();
    }
  }
};
