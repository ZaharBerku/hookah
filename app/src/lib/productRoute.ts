import { totalsQuery } from "@/query/totals";

import {
  catalogReadResult,
  confirmCatalogPublication
} from "@/lib/catalogRead";
import { samePublication } from "@/lib/catalogState";
import { readProductRoute, sourcePath } from "@/lib/productRouteSource";
import { fetchCatalogData } from "@/lib/server";
import { formerBrand, parseOdId } from "@/utils/seo/productRoute";

type RouteAnswer = { segment: string; path: string[] | null; exact: boolean };
const RETIRED_BRAND_TOTAL = totalsQuery("GetRetiredBrandTotal", ["brand"]);

// Reserve the bare number's slot. Historical suffixes can replace at most seven other entries per number.
const aliasSlot = (segment: string, number: number) => {
  if (segment === String(number)) return "number";
  let hash = 0;
  for (let index = 0; index < segment.length; index++) {
    hash = (Math.imul(31, hash) + segment.charCodeAt(index)) >>> 0;
  }
  return String(hash % 7);
};

/** The canonical path of a URL segment and whether a permanent redirect may rely on it. */
export const findProductRoute = async (
  locale: "uk" | "ru",
  compositeId: string,
  {
    signal,
    fresh = false,
    verifyRetirement = false,
    storedOnly = false
  }: {
    signal?: AbortSignal;
    fresh?: boolean;
    verifyRetirement?: boolean;
    storedOnly?: boolean;
  } = {}
): Promise<{ path?: string[]; current: boolean; retired?: true }> => {
  signal?.throwIfAborted();
  const number = parseOdId(compositeId);
  if (number === undefined) return { current: true };
  const former =
    fresh && verifyRetirement && !storedOnly && formerBrand(compositeId);
  const result = await catalogReadResult<RouteAnswer>({
    key: ["product-path", locale, compositeId],
    scopes: [{ c: compositeId }, { n: number }],
    identities: ({ path }) => [
      `${locale}:${compositeId}`,
      ...(path ? [`${locale}:${path[path.length - 1]}`] : [])
    ],
    signal,
    fresh: fresh && !storedOnly,
    waitForState: Boolean(former),
    storedOnly,
    idleCheck: false,
    // A historical URL needs a confirmed absence before it can redirect.
    lastAnswerFirst: !former,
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
  const { value, current, state, confirmed } = result;
  const path = value.path ?? undefined;
  if (former && !path && current && confirmed) {
    const [category, slug] = former;
    const count = await catalogReadResult<number>({
      key: ["retired-brand-total", locale, category, slug],
      scopes: ["lists"],
      fresh: true,
      waitForState: true,
      waitForLoad: true,
      signal,
      load: async (loadSignal) => {
        const { brand } = await fetchCatalogData(
          RETIRED_BRAND_TOTAL,
          {
            locale,
            brand: {
              category: { name: { eq: category } },
              brand: { slug: { eq: slug } }
            }
          },
          loadSignal
        );
        const total = brand?.meta?.pagination?.total;
        if (!Number.isInteger(total) || total < 0) {
          throw new Error("Strapi returned an invalid brand total");
        }
        return total;
      }
    });
    if (
      count.current &&
      count.confirmed &&
      count.value > 0 &&
      samePublication(state, count.state) &&
      (await confirmCatalogPublication(state, signal))
    ) {
      return { current: true, retired: true };
    }
  }
  // Without the CMS, a path ending in the requested segment may be the one the product just left.
  return {
    path,
    current: current && (confirmed || path?.at(-1) !== compositeId)
  };
};

export const findProductPath = async (
  locale: "uk" | "ru",
  compositeId: string,
  signal?: AbortSignal
) => (await findProductRoute(locale, compositeId, { signal })).path;
