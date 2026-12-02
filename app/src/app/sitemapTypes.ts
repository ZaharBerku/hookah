import { MetadataRoute } from "next";

import { getProductPath } from "@/utils/seo/productPath";
import { type LastmodIndex, listingEntry } from "@/utils/seo/sitemapLastmod";

export default function sitemapTypes(
  index: LastmodIndex,
  products: { attributes: Parameters<typeof getProductPath>[0] }[]
): MetadataRoute.Sitemap {
  const paths = new Set<string>();
  for (const { attributes } of products) {
    const path = getProductPath(attributes);
    if (path?.length !== 4) continue;
    paths.add(path.slice(0, 2).join("/"));
    paths.add(path.slice(0, 3).join("/"));
  }

  return Array.from(paths).flatMap((path) =>
    (["ru", "uk"] as const).map((locale) =>
      listingEntry(index, locale, path, 0.5, "monthly")
    )
  );
}
