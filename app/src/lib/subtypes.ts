import {
  GET_POPULATED_SUBTYPES_QUERY,
  GET_SUBTYPE_BRANDS_QUERY
} from "@/query/subtype";
import { getMessages } from "next-intl/server";

import { cachedQuery } from "@/lib/server";
import { getListingSubtypeMessages } from "@/utils/catalog/listingType";
import { subtypeSlugs } from "@/utils/catalog/subtypes";

export interface Subtype {
  slug: string;
  name: string;
}

interface SubtypeRow {
  attributes?: { name?: string | null; slug?: string | null } | null;
}

export async function loadSubtypes(
  locale: "uk" | "ru",
  type: string
): Promise<Subtype[]> {
  const registry = subtypeSlugs(type);
  if (registry.length === 0) return [];
  const { data } = await cachedQuery({
    query: GET_POPULATED_SUBTYPES_QUERY,
    variables: { type, locale }
  });
  const rows: unknown = data?.subtypes?.data;
  if (!Array.isArray(rows)) {
    throw new Error("Strapi returned no sub-categories");
  }
  const messages = await getMessages({ locale });
  const bySlug = new Map<string, Subtype>();
  for (const row of rows as SubtypeRow[]) {
    const slug = row?.attributes?.slug;
    if (!slug || bySlug.has(slug) || !registry.includes(slug)) continue;
    if (!getListingSubtypeMessages(messages, "Accessory", type, slug)) continue;
    bySlug.set(slug, { slug, name: row.attributes?.name || slug });
  }
  return registry.flatMap((slug) => bySlug.get(slug) ?? []);
}

export async function subtypeChips(
  locale: "uk" | "ru",
  type: string
): Promise<Subtype[]> {
  const registry = subtypeSlugs(type);
  if (registry.length === 0) return [];
  const messages = await getMessages({ locale });
  return registry.flatMap((slug) => {
    const name = getListingSubtypeMessages(
      messages,
      "Accessory",
      type,
      slug
    )?.name;
    return typeof name === "string" && name ? [{ slug, name }] : [];
  });
}

export async function loadSubtypeBrands(
  locale: "uk" | "ru",
  type: string,
  subtype: string
): Promise<any[]> {
  const { data } = await cachedQuery({
    query: GET_SUBTYPE_BRANDS_QUERY,
    variables: { locale, type, subtype }
  });
  return data.brands.data;
}
