import { GET_PRODUCT_PATH_QUERY } from "@/query/productPath";

import { cachedQuery } from "@/lib/server";
import { getProductPath } from "@/utils/seo/productPath";
import { parseOdId, pickProductPath } from "@/utils/seo/productRoute";

const pathBy = async (locale: string, filters: Record<string, unknown>) => {
  const { data } = await cachedQuery({
    query: GET_PRODUCT_PATH_QUERY,
    variables: { locale, filters }
  });
  return getProductPath(data?.products?.data?.at(0)?.attributes);
};

export const findProductPath = async (locale: string, compositeId: string) => {
  const found = await pathBy(locale, { compositeId: { eq: compositeId } });
  if (found) return found;
  const odId = parseOdId(compositeId);
  const byOdId = odId
    ? await pathBy(locale, { odId: { eq: odId } })
    : undefined;
  return pickProductPath({ compositeId, found, byOdId });
};
