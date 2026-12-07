import {
  GET_SUBTYPE_BRANDS_QUERY,
  GET_SUBTYPE_LOGOS_QUERY
} from "@/query/subtype";
import { getMessages } from "next-intl/server";

import { cachedQuery } from "@/lib/server";
import { withTimeout } from "@/lib/withTimeout";
import { getListingSubtypeMessages } from "@/utils/catalog/listingType";
import { subtypeSlugs } from "@/utils/catalog/subtypes";

export interface Subtype {
  slug: string;
  name: string;
  logo?: string;
}

const LOGO_TIMEOUT_MS = 3000;

async function subtypeLogos(type: string): Promise<Map<string, string>> {
  const logos = new Map<string, string>();
  const controller = new AbortController();
  try {
    const { data } = await withTimeout(
      cachedQuery({
        query: GET_SUBTYPE_LOGOS_QUERY,
        variables: { type },
        signal: controller.signal
      }),
      LOGO_TIMEOUT_MS,
      "Subtype logos timed out",
      () => controller.abort()
    );
    for (const row of data?.subtypes?.data ?? []) {
      const slug = row?.attributes?.slug;
      const url = row?.attributes?.logo?.data?.attributes?.url;
      if (typeof slug === "string" && typeof url === "string" && url) {
        logos.set(slug, url);
      }
    }
  } catch {
    // Chips stay name-only when the logos cannot be loaded.
  }
  return logos;
}

export async function subtypeChips(
  locale: "uk" | "ru",
  type: string
): Promise<Subtype[]> {
  const registry = subtypeSlugs(type);
  if (registry.length === 0) return [];
  const [messages, logos] = await Promise.all([
    getMessages({ locale }),
    subtypeLogos(type)
  ]);
  return registry.flatMap((slug) => {
    const name = getListingSubtypeMessages(
      messages,
      "Accessory",
      type,
      slug
    )?.name;
    if (typeof name !== "string" || !name) return [];
    const logo = logos.get(slug);
    return [logo ? { slug, name, logo } : { slug, name }];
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
