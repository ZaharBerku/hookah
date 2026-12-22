import type { TextSection } from "@/componets/organisms/SectionText";
import { getMessages } from "next-intl/server";

import {
  LANDING_SECTIONS,
  type LandingSection,
  type LandingSectionKey,
  getCatalogLandingMessages,
  landingCities,
  landingSectionOf,
  messageAt
} from "@/utils/catalog/catalogLandings";
import { cityForms } from "@/utils/catalog/cityDelivery";

export interface CityMenu {
  sections: TextSection[];
  summary: string;
  links: { href: string; name: string }[];
}

type MenuTexts = { sections?: unknown; summary?: unknown };

export const landingCityMenu = (
  messages: unknown,
  locale: "uk" | "ru",
  sectionKey: LandingSectionKey
): CityMenu | undefined => {
  const { cityLinks, path }: LandingSection = LANDING_SECTIONS[sectionKey];
  const texts = (cityLinks ? messageAt(messages, cityLinks) : undefined) as
    | MenuTexts
    | undefined;
  if (!Array.isArray(texts?.sections)) return;
  const links = landingCities(sectionKey).flatMap((slug) => {
    if (!getCatalogLandingMessages(messages, sectionKey, slug)) return [];
    const name = cityForms(messages, slug)?.name;
    return name ? [{ href: `/${locale}/${path}/${slug}`, name }] : [];
  });
  if (!links.length) return;
  return {
    sections: texts.sections as TextSection[],
    summary: typeof texts.summary === "string" ? texts.summary : "",
    links
  };
};

// The city menu of a section's own listing, when the section has indexable city pages.
export async function listingCityMenu(
  locale: "uk" | "ru",
  listing: Parameters<typeof landingSectionOf>[0]
) {
  const sectionKey = landingSectionOf(listing);
  if (!sectionKey) return;
  return landingCityMenu(await getMessages({ locale }), locale, sectionKey);
}
