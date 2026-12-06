import { GET_PRODUCT_ROUTE_QUERY } from "@/query/productRoute";

import {
  type CatalogScope,
  type ReadAtLoad,
  catalogRead
} from "@/lib/catalogRead";
import { fetchCatalogData } from "@/lib/server";
import { withReadDeadline } from "@/lib/withTimeout";
import {
  buildProductIndex,
  lookupProductPath,
  parseOdId
} from "@/utils/seo/productRoute";

type Locale = "uk" | "ru";
type Row = { attributes: any };
type Path = string[] | null;

// One lookup confirms, at one publication, the answer for the requested id, whether a UK product
// has exactly that compositeId, and where the id's number leads when no exact product wins.
export type RouteAnswer = { path: Path; exact: boolean; numberPath: Path };
type NumberAnswer = RouteAnswer & { aliases?: string[] };

const LOOKUP_TIMEOUT_MS = 5_000;
// A few confirmed old ids per number are stored, so visited legacy URLs need no source read.
const STORED_ALIASES = 8;
const FAILOVER_AFTER_MS = 800;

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
const resolveRoute = async (
  locale: Locale,
  compositeId: string,
  odId: number,
  signal: AbortSignal
): Promise<RouteAnswer> => {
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
  const index = buildProductIndex(uk, published);
  return {
    path: lookupProductPath(index, compositeId) ?? null,
    exact: ids.includes(compositeId),
    numberPath: index.byOdId.get(odId) ?? null
  };
};

const numberKey = (locale: Locale, odId: number) => [
  "product-number",
  locale,
  String(odId)
];

/**
 * The canonical path for a product URL id. Answers are stored per publication: under the exact id
 * when a product has it, under the first few old ids that reached a product through their number,
 * and under the number itself. Other ids are not stored, so arbitrary suffixes add a bounded number
 * of entries; while the source fails or is slow, an id without a stored answer uses the last answer
 * for its number.
 */
export const findProductPath = async (
  locale: Locale,
  compositeId: string,
  signal?: AbortSignal
) => {
  signal?.throwIfAborted();
  const odId = parseOdId(compositeId);
  if (odId === undefined) return;
  const scopes: CatalogScope[] = [{ product: odId }];
  const numbered = numberKey(locale, odId);
  const aliasesAtLoad = async (readAtLoad: ReadAtLoad) =>
    ((await readAtLoad(numbered, scopes)) as NumberAnswer | undefined)
      ?.aliases ?? [];
  const keepsAlias = (aliases: string[]) =>
    aliases.includes(compositeId) || aliases.length < STORED_ALIASES;
  const answer = await catalogRead<RouteAnswer>({
    key: ["product-path", locale, compositeId],
    scopes,
    signal,
    load: (loadSignal) => resolveRoute(locale, compositeId, odId, loadSignal),
    storeWhen: async (answer, readAtLoad) =>
      answer.exact ||
      (answer.path && keepsAlias(await aliasesAtLoad(readAtLoad)))
        ? "store"
        : "known",
    companions: async (answer, readAtLoad) => {
      const aliases = await aliasesAtLoad(readAtLoad);
      const alias =
        !answer.exact &&
        answer.path &&
        !aliases.includes(compositeId) &&
        aliases.length < STORED_ALIASES;
      return [
        {
          key: numbered,
          scopes,
          value: {
            path: answer.numberPath,
            exact: false,
            numberPath: answer.numberPath,
            aliases: alias ? [...aliases, compositeId] : aliases
          },
          storeWhen: answer.numberPath ? "store" : "known"
        }
      ];
    },
    failover: [{ key: numbered, scopes }],
    failoverAfterMs: FAILOVER_AFTER_MS
  });
  return answer.path ?? undefined;
};
