import { MetadataRoute } from "next";

import { listingNamespace } from "@/utils/catalog/categories";
import {
  getListingSubtypeMessages,
  getListingTypeMessages,
  hasTypeBrandDescription
} from "@/utils/catalog/listingType";
import {
  brandsListedUnderSubtypeOnly,
  isSubtypeOf
} from "@/utils/catalog/subtypes";
import { getProductPath } from "@/utils/seo/productPath";
import { type LastmodIndex, listingEntry } from "@/utils/seo/sitemapLastmod";

import ruMessages from "../../messages/ru.json";
import ukMessages from "../../messages/uk.json";

const messages = { uk: ukMessages, ru: ruMessages };
const locales = ["ru", "uk"] as const;

type SitemapTypeProduct = Parameters<typeof getProductPath>[0] & {
  subtype?: { data?: { attributes?: { slug?: string } } | null } | null;
};

export default function sitemapTypes(
  index: LastmodIndex,
  products: { attributes: SitemapTypeProduct }[]
): MetadataRoute.Sitemap {
  const paths = new Set<string>();
  const subtypePaths = new Set<string>();
  const podBrands = new Map<string, Set<string>>();
  for (const { attributes } of products) {
    const path = getProductPath(attributes);
    if (path?.length !== 4) continue;
    paths.add(path.slice(0, 2).join("/"));
    const subtype = attributes.subtype?.data?.attributes?.slug;
    const inSubtype =
      path[0] === "accessory" && subtype && isSubtypeOf(path[1], subtype);
    if (inSubtype) {
      subtypePaths.add(`${path[0]}/${path[1]}/${subtype}`);
      subtypePaths.add(`${path[0]}/${path[1]}/${subtype}/${path[2]}`);
    }
    if (path[0] === "pod") {
      const brands = podBrands.get(path[1]) ?? new Set<string>();
      podBrands.set(path[1], brands.add(path[2]));
    }
    if (!inSubtype || !brandsListedUnderSubtypeOnly(path[1])) {
      paths.add(path.slice(0, 3).join("/"));
    }
  }

  const typeEntries = Array.from(paths).flatMap((path) =>
    locales.flatMap((locale) => {
      const [category, type, brand] = path.split("/");
      if (category === "pod" && brand && (podBrands.get(type)?.size ?? 0) < 2) {
        return [];
      }
      const namespace = listingNamespace(category);
      if (!namespace) return [];
      const entry = getListingTypeMessages(messages[locale], namespace, type);
      const needsBrandText =
        category === "accessory" || category === "bong" || category === "pod";
      if (
        !entry ||
        (brand && needsBrandText && !hasTypeBrandDescription(entry))
      ) {
        return [];
      }
      return [listingEntry(index, locale, path, 0.5, "monthly")];
    })
  );

  const subtypeEntries = Array.from(subtypePaths).flatMap((path) =>
    locales.flatMap((locale) => {
      const [, type, subtype, brand] = path.split("/");
      const entry = getListingSubtypeMessages(
        messages[locale],
        "Accessory",
        type,
        subtype
      );
      if (!entry || (brand && !hasTypeBrandDescription(entry))) return [];
      return [listingEntry(index, locale, path, 0.5, "monthly")];
    })
  );

  return [...typeEntries, ...subtypeEntries];
}
