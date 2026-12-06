import {
  GET_PUBLISHED_PRODUCT_ROUTE_KEYS_QUERY,
  GET_PRODUCT_ROUTE_CANDIDATES_QUERY,
  GET_PRODUCT_ROUTE_QUERY,
  PRODUCT_ROUTE_LIMIT
} from "@/query/productRoute";
import { createHash } from "node:crypto";

import { cachedCatalog, fetchCatalogData } from "@/lib/server";
import { getProductPath } from "@/utils/seo/productPath";
import { parseOdId } from "@/utils/seo/productRoute";

type Locale = "uk" | "ru";
type Lookup = { locale: Locale; signal: AbortSignal; cacheKey: string[] };
type Product = NonNullable<Parameters<typeof getProductPath>[0]> & {
  compositeId: string;
  odId: number | null;
};
type Row = { attributes: Product };
type Match = {
  segment: string;
  path: NonNullable<ReturnType<typeof getProductPath>>;
  odId: number | null;
};

const LOOKUP_TIMEOUT_MS = 4_000;
const missing = new Error("Product route not found");
const pending = new Map<string, Promise<Match | undefined>>();

let versionRead: Promise<string> | undefined;
const readVersion = () => {
  versionRead ??= cachedCatalog(["product-route-version"], async () =>
    crypto.randomUUID()
  ).finally(() => {
    versionRead = undefined;
  });
  return versionRead;
};

const cachedMatch = (
  key: string[],
  load: () => Promise<Match | undefined>,
  segment?: string
) => {
  const id = JSON.stringify([key, segment]);
  let result = pending.get(id);
  if (!result) {
    result = cachedCatalog(key, async () => {
      const match = await load();
      if (!match) throw missing;
      return match;
    })
      .catch((error) => {
        if (error !== missing) throw error;
        return undefined;
      })
      .finally(() => pending.delete(id));
    pending.set(id, result);
  }
  return result;
};

const readRoutes = async (
  ids: string[],
  locale: Locale,
  withPath: boolean,
  signal: AbortSignal
) => {
  const { paths, published } = await fetchCatalogData(
    GET_PRODUCT_ROUTE_QUERY,
    {
      ids,
      limit: withPath ? 1 : PRODUCT_ROUTE_LIMIT,
      translated: locale === "ru",
      withPath
    },
    signal
  );
  if (
    !Array.isArray(paths?.data) ||
    (locale === "ru" && !Array.isArray(published?.data))
  ) {
    throw new Error("Strapi returned incomplete product route data");
  }
  return {
    uk: paths.data as Row[],
    ru: locale === "ru" ? (published.data as Row[]) : undefined
  };
};

const readExact = (id: string, { locale, signal, cacheKey }: Lookup) =>
  cachedMatch([...cacheKey, "exact", id], async () => {
    const { uk, ru } = await readRoutes([id], locale, true, signal);
    if (!uk.length || (ru && !ru.length)) return;
    const product = uk[0].attributes;
    const path = getProductPath(product);
    if (!path) throw new Error("Strapi returned an incomplete product path");
    return { path, odId: product.odId, segment: id };
  });

// All three lists use the database's descending compositeId order. If a page is
// full, absence is conclusive only through its last returned key.
const knownKeys = (ids: string[], rows?: Row[]) =>
  rows?.length === PRODUCT_ROUTE_LIMIT
    ? ids.indexOf(rows[rows.length - 1].attributes.compositeId) + 1
    : ids.length;

const keysOf = (rows: Row[]) =>
  rows.map(({ attributes }) => attributes.compositeId);

const readCandidates = async (
  number: number,
  { locale, signal }: Lookup,
  before?: string
) => {
  const { candidates, lowest } = await fetchCatalogData(
    GET_PRODUCT_ROUTE_CANDIDATES_QUERY,
    {
      number,
      limit: before && locale === "ru" ? 1 : PRODUCT_ROUTE_LIMIT,
      before,
      bounds: before !== undefined
    },
    signal
  );
  return {
    keys: keysOf(candidates.data),
    first: lowest?.data[0]?.attributes.compositeId as string | undefined
  };
};

const matchKeys = async (keys: string[], number: number, lookup: Lookup) => {
  const { locale, signal } = lookup;
  const ids = Array.from(new Set(keys));
  if (!ids.length) return;
  if (ids.length === 1) {
    const match = await readExact(ids[0], lookup);
    return match?.odId === number ? match : undefined;
  }
  const { uk, ru } = await readRoutes(ids, locale, false, signal);
  const owners = new Map<string, number | null>();
  for (const {
    attributes: { compositeId, odId }
  } of uk) {
    if (!owners.has(compositeId)) owners.set(compositeId, odId);
  }
  const published =
    ru && new Set(ru.map(({ attributes }) => attributes.compositeId));
  const ukKnown = knownKeys(ids, uk);
  const ruKnown = knownKeys(ids, ru);
  for (let index = 0; index < ids.length; index++) {
    const id = ids[index];
    if (index < ukKnown && owners.get(id) !== number) continue;
    if (published && index < ruKnown && !published.has(id)) continue;
    if (index >= ukKnown || index >= ruKnown)
      throw new Error("Product route lookup limit reached");
    const match = await readExact(id, lookup);
    if (match?.odId !== number)
      throw new Error("Product path changed during lookup");
    return match;
  }
};

const readNumber = async (number: number, lookup: Lookup) => {
  const { keys } = await readCandidates(number, lookup);
  const match = await matchKeys(keys, number, lookup);
  if (match || keys.length < PRODUCT_ROUTE_LIMIT) return match;

  const tail = await readCandidates(number, lookup, keys[keys.length - 1]);
  if (!tail.keys.length) return;
  if (!tail.first) throw new Error("Product route range changed during lookup");

  // A sparse translation can fall below every UK key in the first page.
  // Seek directly to publications inside the remaining numeric key range.
  let remaining = tail.keys;
  if (lookup.locale === "ru") {
    const { published } = await fetchCatalogData(
      GET_PUBLISHED_PRODUCT_ROUTE_KEYS_QUERY,
      {
        first: tail.first,
        last: tail.keys[0]
      },
      lookup.signal
    );
    remaining = keysOf(published.data);
  }
  const next = await matchKeys(remaining, number, lookup);
  if (
    !next &&
    remaining.length === PRODUCT_ROUTE_LIMIT &&
    remaining[remaining.length - 1] !== tail.first
  ) {
    throw new Error("Product route lookup limit reached");
  }
  return next;
};

const resolveSegment = async (
  compositeId: string,
  number: number,
  lookup: Lookup
) => {
  const resolve = async () => {
    const match =
      (await readExact(compositeId, lookup)) ??
      (await cachedMatch([...lookup.cacheKey, "number", String(number)], () =>
        readNumber(number, lookup)
      ));
    return match && { ...match, segment: compositeId };
  };
  // A fixed number of slots per product keeps arbitrary historical suffixes out
  // of the cache key space. A colliding segment must prove its own exact match.
  const slot =
    compositeId === String(number)
      ? "bare"
      : createHash("sha256").update(compositeId).digest("hex")[0];
  const stored = await cachedMatch(
    [...lookup.cacheKey, "segment", String(number), slot],
    resolve,
    compositeId
  );
  return stored && stored.segment !== compositeId ? resolve() : stored;
};

export const findProductPath = async (locale: Locale, compositeId: string) => {
  const number = parseOdId(compositeId);
  if (number === undefined) return;
  const signal = AbortSignal.timeout(LOOKUP_TIMEOUT_MS);
  let version = await readVersion();
  for (let attempt = 0; attempt < 2; attempt++) {
    const match = await resolveSegment(compositeId, number, {
      locale,
      signal,
      cacheKey: ["product-route-v1", version, locale]
    });
    const current = await readVersion();
    if (current === version) return match?.path;
    version = current;
  }
  throw new Error("Catalog changed during product lookup");
};
