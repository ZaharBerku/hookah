import { MetadataRoute } from "next";

import { buildAlternates } from "@/utils/seo/alternates";
import { getProductPath } from "@/utils/seo/productPath";
import { productDates } from "@/utils/seo/sitemapLastmod";

export default function sitemapProducts(
  products: { attributes: any }[]
): MetadataRoute.Sitemap {
  return products.flatMap(({ attributes }) => {
    const path = getProductPath(attributes);
    if (!path) return [];

    const { languages } = buildAlternates("uk", path.join("/"));
    const dates = productDates(attributes);
    return (["uk", "ru"] as const).map((locale) => ({
      url: languages[locale],
      lastModified: dates[locale],
      priority: 0.5,
      changeFrequency: "monthly" as const
    }));
  });
}
