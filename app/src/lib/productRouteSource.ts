import { GET_PRODUCT_ROUTE_QUERY } from "@/query/productRoute";

import { fetchCatalogData } from "@/lib/server";
import { withReadDeadline } from "@/lib/withTimeout";
import { parseOdId } from "@/utils/seo/productRoute";

const LOOKUP_TIMEOUT_MS = 5_000;

// `number` is the winning UK row's odId, which can differ from the composite ID's prefix.
export type ProductRoute = {
  compositeId: string;
  number: number | null;
  path: string[];
};

/**
 * The two identities of one URL segment, read by Strapi from one snapshot: the product with that
 * exact composite ID and the product that owns the segment's number. `null` is a verified absence.
 */
export type ProductRouteSource = {
  exact: ProductRoute | null;
  byNumber: ProductRoute | null;
};

const isRoute = (route: any) =>
  route !== null &&
  typeof route?.compositeId === "string" &&
  (route.number === null || Number.isInteger(route.number)) &&
  Array.isArray(route.path) &&
  route.path.every((segment: unknown) => typeof segment === "string") &&
  route.path[route.path.length - 1] === route.compositeId;

const copy = ({ compositeId, number, path }: ProductRoute): ProductRoute => ({
  compositeId,
  number,
  path
});

// Throws when Strapi cannot answer, so a failure is never taken for an absence.
export const readProductRoute = async (
  locale: "uk" | "ru",
  compositeId: string,
  signal?: AbortSignal
): Promise<ProductRouteSource> => {
  const number = parseOdId(compositeId);
  if (number === undefined) return { exact: null, byNumber: null };
  const { productRoute } = await withReadDeadline(
    (deadline) =>
      fetchCatalogData(
        GET_PRODUCT_ROUTE_QUERY,
        { locale, compositeId },
        deadline
      ),
    LOOKUP_TIMEOUT_MS,
    "Strapi did not answer the product route lookup",
    signal
  );
  const exact = productRoute?.exact;
  const byNumber = productRoute?.byNumber;
  const valid =
    productRoute &&
    (exact === null || (isRoute(exact) && exact.compositeId === compositeId)) &&
    (byNumber === null || (isRoute(byNumber) && byNumber.number === number));
  if (!valid) throw new Error("Strapi returned an invalid product route");
  return {
    exact: exact && copy(exact),
    byNumber: byNumber && copy(byNumber)
  };
};

// The storefront route of a segment: its own product first, else the owner of its number.
export const sourcePath = ({ exact, byNumber }: ProductRouteSource) =>
  (exact ?? byNumber)?.path ?? null;
