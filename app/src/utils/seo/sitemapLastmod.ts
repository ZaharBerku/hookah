import type { MetadataRoute } from "next";

import { isSubtypeOf } from "@/utils/catalog/subtypes";

import { buildAlternates } from "./alternates";
import { getProductPath } from "./productPath";

export type SitemapLocale = "uk" | "ru";
export type LastmodIndex = Record<SitemapLocale, Map<string, Date>>;

type Dated = { data?: { attributes?: { updatedAt?: string | null } } | null };

interface SitemapProductAttributes {
  compositeId?: string;
  updatedAt?: string | null;
  ruUpdatedAt?: string | null;
  category?: Dated & {
    data?: { attributes?: { name?: string } } | null;
  };
  type?: Dated & { data?: { attributes?: { slugType?: string } } | null };
  brand?: Dated & { data?: { attributes?: { slug?: string } } | null };
  subtype?: Dated & { data?: { attributes?: { slug?: string } } | null };
}

const toDate = (value?: string | null) => {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date;
};

const bump = (map: Map<string, Date>, key: string, date?: Date) => {
  if (!date) return;
  const current = map.get(key);
  if (!current || current < date) map.set(key, date);
};

export const productDates = (
  attributes: SitemapProductAttributes
): Record<SitemapLocale, Date | undefined> => {
  const uk = toDate(attributes.updatedAt);
  return { uk, ru: toDate(attributes.ruUpdatedAt) ?? uk };
};

export const buildLastmodIndex = (
  products: { attributes: SitemapProductAttributes }[]
): LastmodIndex => {
  const index: LastmodIndex = { uk: new Map(), ru: new Map() };
  for (const { attributes } of products) {
    const path = getProductPath(attributes as any);
    if (!path) continue;
    const listings = path.slice(0, -1);
    const owners =
      listings.length === 3
        ? [attributes.category, attributes.type, attributes.brand]
        : [attributes.category, attributes.brand];
    const dates = productDates(attributes);
    const subtype = attributes.subtype?.data?.attributes?.slug;
    const subtypeListings =
      listings.length === 3 &&
      listings[0] === "accessory" &&
      subtype &&
      isSubtypeOf(listings[1], subtype)
        ? [
            `${listings[0]}/${listings[1]}/${subtype}`,
            `${listings[0]}/${listings[1]}/${subtype}/${listings[2]}`
          ]
        : [];
    const subtypeDate = toDate(attributes.subtype?.data?.attributes?.updatedAt);
    const brandDate = toDate(attributes.brand?.data?.attributes?.updatedAt);
    for (const locale of ["uk", "ru"] as const) {
      const map = index[locale];
      bump(map, "", dates[locale]);
      listings.forEach((_, level) => {
        const key = listings.slice(0, level + 1).join("/");
        bump(map, key, dates[locale]);
        bump(map, key, toDate(owners[level]?.data?.attributes?.updatedAt));
      });
      subtypeListings.forEach((key, level) => {
        bump(map, key, dates[locale]);
        bump(map, key, subtypeDate);
        if (level === 1) bump(map, key, brandDate);
      });
    }
  }
  return index;
};

type SitemapEntry = MetadataRoute.Sitemap[number];

export const listingEntry = (
  index: LastmodIndex,
  locale: SitemapLocale,
  path: string,
  priority: number,
  changeFrequency: SitemapEntry["changeFrequency"]
): SitemapEntry => ({
  url: buildAlternates(locale, path).canonical,
  lastModified: index[locale].get(path),
  priority,
  changeFrequency
});
