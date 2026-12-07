import { catalogReadResult } from "@/lib/catalogRead";
import { readProductRoute, sourcePath } from "@/lib/productRouteSource";
import { parseOdId } from "@/utils/seo/productRoute";

type RouteAnswer = { segment: string; path: string[] | null; exact: boolean };

// Reserve the bare number's slot. Historical suffixes can replace at most seven other entries per number.
const aliasSlot = (segment: string, number: number) => {
  if (segment === String(number)) return "number";
  let hash = 0;
  for (let index = 0; index < segment.length; index++) {
    hash = (Math.imul(31, hash) + segment.charCodeAt(index)) >>> 0;
  }
  return String(hash % 7);
};

/** The canonical path of a URL segment and whether it reflects the latest known publication. */
export const findProductRoute = async (
  locale: "uk" | "ru",
  compositeId: string,
  { signal, fresh = false }: { signal?: AbortSignal; fresh?: boolean } = {}
): Promise<{ path?: string[]; current: boolean }> => {
  signal?.throwIfAborted();
  const number = parseOdId(compositeId);
  if (number === undefined) return { current: true };
  const { value, current } = await catalogReadResult<RouteAnswer>({
    key: ["product-path", locale, compositeId],
    scopes: [{ c: compositeId }, { n: number }],
    identities: ({ path }) => [
      `${locale}:${compositeId}`,
      ...(path ? [`${locale}:${path[path.length - 1]}`] : [])
    ],
    signal,
    fresh,
    idleCheck: false,
    load: async (loadSignal) => {
      const route = await readProductRoute(locale, compositeId, loadSignal);
      return {
        segment: compositeId,
        path: sourcePath(route),
        exact: route.exact !== null
      };
    },
    storeWhen: (value) => (value.exact ? "store" : "known"),
    alternate: {
      key: [
        "product-alias",
        locale,
        String(number),
        aliasSlot(compositeId, number)
      ],
      matches: (value) => value.segment === compositeId,
      storeWhen: (value) => (!value.exact && value.path ? "store" : "known")
    }
  });
  return { path: value.path ?? undefined, current };
};

export const findProductPath = async (
  locale: "uk" | "ru",
  compositeId: string,
  signal?: AbortSignal
) => (await findProductRoute(locale, compositeId, { signal })).path;
