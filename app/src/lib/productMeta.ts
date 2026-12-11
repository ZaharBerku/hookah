import { getMessages } from "next-intl/server";

import {
  type ProductSeoInput,
  type ProductSeoTexts,
  buildProductMetaText
} from "@/utils/seo/productMeta";

export async function getProductMetaText(
  locale: "uk" | "ru",
  product: ProductSeoInput,
  path: string[]
) {
  const messages = await getMessages({ locale });
  const texts = messages.ProductSeo as unknown as ProductSeoTexts;
  return buildProductMetaText(texts, product, path);
}
