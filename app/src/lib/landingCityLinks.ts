import { getMessages } from "next-intl/server";

import {
  LANDING_SECTIONS,
  type LandingSectionKey,
  getCatalogLandingMessages,
  indexableLandingCities,
  landingCityLinksTexts,
  landingSectionOf
} from "@/utils/catalog/catalogLandings";

export async function landingCityLinks(
  locale: "uk" | "ru",
  sectionKey: LandingSectionKey
) {
  const messages = await getMessages({ locale });
  return indexableLandingCities(sectionKey).flatMap((slug) => {
    const entry = getCatalogLandingMessages(messages, sectionKey, slug);
    return typeof entry?.name === "string"
      ? [
          {
            href: `/${locale}/${LANDING_SECTIONS[sectionKey].path}/${slug}`,
            name: entry.name
          }
        ]
      : [];
  });
}

export async function listingCityLinks(
  locale: "uk" | "ru",
  listing: Parameters<typeof landingSectionOf>[0]
) {
  const sectionKey = landingSectionOf(listing);
  if (!sectionKey) return;
  const texts = landingCityLinksTexts(
    await getMessages({ locale }),
    sectionKey
  );
  const links = await landingCityLinks(locale, sectionKey);
  if (!texts || !links.length) return;
  return {
    label: texts.label,
    sections: texts.sections as { title: string; paragraphs: string[] }[],
    links
  };
}
