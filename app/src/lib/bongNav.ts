import { getMessages, getTranslations } from "next-intl/server";

import type { BongTotals } from "@/lib/bongTotals";
import {
  BONG_TYPES,
  LANDING_GROUPS,
  landingKey,
  landingsOf
} from "@/utils/catalog/bong";

export type ChipGroup = {
  group: string;
  label: string;
  items: { slug: string; name: string; href: string }[];
};

export type TypeTile = {
  slug: string;
  name: string;
  href: string;
  countText: string;
};

export const landingChipGroups = async (
  locale: "uk" | "ru",
  type: string,
  totals: BongTotals
): Promise<ChipGroup[]> => {
  const [messages, t] = await Promise.all([
    getMessages({ locale }) as Promise<any>,
    getTranslations({ locale, namespace: "Bong.LandingGroups" })
  ]);
  const names = messages.Bong?.Types?.[type]?.Landings;
  const landings = landingsOf(type).filter(
    (landing) =>
      totals.landings[landingKey(landing)] > 0 && names?.[landing.slug]?.name
  );
  return LANDING_GROUPS.flatMap((group) => {
    const items = landings
      .filter((landing) => landing.group === group)
      .map(({ slug }) => ({
        slug,
        name: names[slug].name as string,
        href: `/${locale}/bong/${type}/${slug}`
      }));
    return items.length ? [{ group, label: t(group), items }] : [];
  });
};

export const landingChipsLabel = async (
  locale: "uk" | "ru",
  type: string
): Promise<string> => {
  const { Bong } = (await getMessages({ locale })) as any;
  const own = Bong?.Types?.[type]?.landingsLabel;
  return typeof own === "string" && own ? own : Bong.landingsLabel;
};

export const bongTypeTiles = async (
  locale: "uk" | "ru",
  totals: BongTotals
): Promise<TypeTile[]> => {
  const [t, tNames] = await Promise.all([
    getTranslations({ locale, namespace: "Bong" }),
    getTranslations({ locale, namespace: "Breadcrumb" })
  ]);
  return BONG_TYPES.filter((type) => totals.types[type] > 0).map((type) => ({
    slug: type,
    name: tNames(type),
    href: `/${locale}/bong/${type}`,
    countText: t("productCount", { count: totals.types[type] })
  }));
};
