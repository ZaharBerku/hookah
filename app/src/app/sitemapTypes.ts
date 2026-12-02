import { MetadataRoute } from "next";

import {
  getListingTypeMessages,
  hasTypeBrandDescription
} from "@/utils/catalog/listingType";
import { getProductPath } from "@/utils/seo/productPath";
import { type LastmodIndex, listingEntry } from "@/utils/seo/sitemapLastmod";

import ruMessages from "../../messages/ru.json";
import ukMessages from "../../messages/uk.json";

const messages = { uk: ukMessages, ru: ruMessages };

type BrandTypes = {
  types?: { data?: { attributes?: { slugType?: string } }[] | null } | null;
};
type ProductAttributes = NonNullable<Parameters<typeof getProductPath>[0]> & {
  brand?: { data?: { attributes?: BrandTypes } | null };
};

export default function sitemapTypes(
  index: LastmodIndex,
  products: { attributes: ProductAttributes }[]
): MetadataRoute.Sitemap {
  const paths = new Set<string>();
  for (const { attributes } of products) {
    const path = getProductPath(attributes);
    if (path?.length !== 4) continue;
    paths.add(path.slice(0, 2).join("/"));
    const types = attributes.brand?.data?.attributes?.types;
    if (
      types === undefined ||
      types?.data?.some(({ attributes }) => attributes?.slugType === path[1])
    ) {
      paths.add(path.slice(0, 3).join("/"));
    }
  }

  return Array.from(paths).flatMap((path) =>
    (["ru", "uk"] as const).flatMap((locale) => {
      const [category, type, brand] = path.split("/");
      const entry = getListingTypeMessages(
        messages[locale],
        category === "coal" ? "Coal" : "Accessory",
        type
      );
      if (
        !entry ||
        (brand && category === "accessory" && !hasTypeBrandDescription(entry))
      ) {
        return [];
      }
      return [listingEntry(index, locale, path, 0.5, "monthly")];
    })
  );
}
