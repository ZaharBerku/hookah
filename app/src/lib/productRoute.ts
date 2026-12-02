import { loadCatalogProducts } from "@/lib/catalogProducts";
import {
  buildProductIndex,
  lookupProductPath,
  parseOdId
} from "@/utils/seo/productRoute";

export const findProductPath = async (
  locale: "uk" | "ru",
  compositeId: string
) => {
  if (parseOdId(compositeId) === undefined) return;
  const { uk, ru } = await loadCatalogProducts();
  const index = buildProductIndex(uk, locale === "ru" ? ru : uk);
  return lookupProductPath(index, compositeId);
};
