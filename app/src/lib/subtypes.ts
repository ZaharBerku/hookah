import { GET_SUBTYPE_BRANDS_QUERY } from "@/query/subtype";
import { getMessages } from "next-intl/server";

import { cachedQuery } from "@/lib/server";
import { getListingSubtypeMessages } from "@/utils/catalog/listingType";
import { subtypeSlugs } from "@/utils/catalog/subtypes";

export interface Subtype {
  slug: string;
  name: string;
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
