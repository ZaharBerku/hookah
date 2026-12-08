import { getMessages } from "next-intl/server";

import {
  LANDING_SECTIONS,
  type LandingSectionKey,
  getCatalogLandingMessages,
  landingCities,
  landingCityLinksTexts,
  landingSectionOf
} from "@/utils/catalog/catalogLandings";

/** Links to every city landing of a section, named by the landing texts. */
export async function landingCityLinks(
  locale: "uk" | "ru",
  sectionKey: LandingSectionKey
) {
  const messages = await getMessages({ locale });
  return landingCities(sectionKey).flatMap((slug) => {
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

/** The text and city links a section listing shows below its grid, when it has city landings. */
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
