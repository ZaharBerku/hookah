import { getMessages, getTranslations } from "next-intl/server";

import type { BongTotals } from "@/lib/bongTotals";
import { BONG_TYPES, LANDING_GROUPS, landingsOf } from "@/utils/catalog/bong";

export type ChipGroup = {
  group: string;
  label: string;
  items: { slug: string; name: string; href: string }[];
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
    ({ slug }) => totals.landings[slug] > 0 && names?.[slug]?.name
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

type CategoryTypeEntry = { attributes: { slugType: string } };

export const bongHubTypes = <T extends CategoryTypeEntry>(types: T[]): T[] =>
  BONG_TYPES.flatMap((slug) =>
    types.filter(({ attributes }) => attributes.slugType === slug)
  );
