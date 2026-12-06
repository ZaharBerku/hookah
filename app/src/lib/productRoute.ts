import {
  type CatalogScope,
  type ReadAtLoad,
  catalogRead
} from "@/lib/catalogRead";
import { readProductRoute, sourcePath } from "@/lib/productRouteSource";
import { parseOdId } from "@/utils/seo/productRoute";

type Locale = "uk" | "ru";
type Path = string[] | null;

// One lookup confirms, at one publication, the answer for the requested id, whether a UK product
// has exactly that compositeId, and where the id's number leads when no exact product wins.
export type RouteAnswer = { path: Path; exact: boolean; numberPath: Path };
type NumberAnswer = RouteAnswer & { aliases?: string[] };

// A few confirmed old ids per number are stored, so visited legacy URLs need no source read.
const STORED_ALIASES = 8;
const FAILOVER_AFTER_MS = 800;

const resolveRoute = async (
  locale: Locale,
  compositeId: string,
  signal: AbortSignal
): Promise<RouteAnswer> => {
  const route = await readProductRoute(locale, compositeId, signal);
  return {
    path: sourcePath(route),
    exact: route.exact !== null,
    numberPath: route.byNumber?.path ?? null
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
    load: (loadSignal) => resolveRoute(locale, compositeId, loadSignal),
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
