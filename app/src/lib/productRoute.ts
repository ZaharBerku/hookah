import { GET_PRODUCT_ROUTE_QUERY } from "@/query/productRoute";
import { print } from "graphql";

import { readProductRoute, sourcePath } from "@/lib/productRouteSource";
import { cachedCatalog } from "@/lib/server";
import { waitForRead } from "@/lib/withTimeout";
import { parseOdId } from "@/utils/seo/productRoute";

type Locale = "uk" | "ru";
type Path = string[] | null;

const QUERY_KEY = print(GET_PRODUCT_ROUTE_QUERY);

// Rejecting keeps the answer out of the data cache.
class NotStored {
  path: Path;
  constructor(path: Path) {
    this.path = path;
  }
}

const resolvePath = async (
  locale: Locale,
  compositeId: string,
  signal: AbortSignal
) => {
  const route = await readProductRoute(locale, compositeId, signal);
  const path = sourcePath(route);
  // Only existing compositeIds are stored, so arbitrary URLs add no entries.
  if (!route.exact) throw new NotStored(path);
  return path;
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
  if (parseOdId(compositeId) === undefined) return;
  const key = JSON.stringify([locale, compositeId]);
  let pending = inFlight.get(key);
  if (!pending) {
    const controller = new AbortController();
    const result = cachedCatalog([QUERY_KEY, locale, compositeId], () =>
      resolvePath(locale, compositeId, controller.signal)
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
