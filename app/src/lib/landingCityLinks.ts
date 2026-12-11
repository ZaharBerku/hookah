import { getMessages } from "next-intl/server";

import {
  LANDING_SECTIONS,
  type LandingSectionKey,
  getCatalogLandingMessages,
  indexableLandingCities,
  landingCityLinksTexts,
  landingSectionOf
} from "@/utils/catalog/catalogLandings";
import {
  CITY_FORMS,
  type CityLists,
  cityListMarkdown,
  fillCityList
} from "@/utils/catalog/cityListText";

type CityForm = (typeof CITY_FORMS)[keyof typeof CITY_FORMS];

const cityLinks = (
  messages: unknown,
  locale: "uk" | "ru",
  sectionKey: LandingSectionKey,
  form: CityForm = "of",
  exclude?: string
) =>
  indexableLandingCities(sectionKey).flatMap((slug) => {
    if (slug === exclude) return [];
    const name = getCatalogLandingMessages(messages, sectionKey, slug)?.[form];
    return typeof name === "string"
      ? [
          {
            href: `/${locale}/${LANDING_SECTIONS[sectionKey].path}/${slug}`,
            name
          }
        ]
      : [];
  });

const conjunction = (messages: unknown) => {
  const and = (messages as { CityLandings?: { and?: unknown } })?.CityLandings
    ?.and;
  return typeof and === "string" ? and : "";
};

export async function landingCityLists(
  locale: "uk" | "ru",
  sectionKey: LandingSectionKey,
  exclude?: string
): Promise<CityLists> {
  const messages = await getMessages({ locale });
  const and = conjunction(messages);
  const list = (form: CityForm) =>
    cityListMarkdown(
      cityLinks(messages, locale, sectionKey, form, exclude),
      and
    );
  return { citiesOf: list(CITY_FORMS.citiesOf) };
}

export async function landingCityFiller(
  locale: "uk" | "ru",
  sectionKey: LandingSectionKey,
  exclude?: string
) {
  const lists = await landingCityLists(locale, sectionKey, exclude);
  return (text: string) => fillCityList(text, lists);
}

export async function withLandingCitySections<
  Section extends { title?: string; paragraphs: string[]; items?: string[] }
>(
  locale: "uk" | "ru",
  sectionKey: LandingSectionKey,
  sections: Section[],
  exclude?: string
) {
  const fill = await landingCityFiller(locale, sectionKey, exclude);
  return sections.flatMap((section) => {
    const paragraphs = section.paragraphs.map(fill).filter(Boolean);
    return paragraphs.length || section.items?.length
      ? [{ ...section, paragraphs }]
      : [];
  });
}

export async function listingCityTexts(
  locale: "uk" | "ru",
  listing: Parameters<typeof landingSectionOf>[0]
) {
  const sectionKey = landingSectionOf(listing);
  if (!sectionKey) return;
  const messages = await getMessages({ locale });
  const texts = landingCityLinksTexts(messages, sectionKey);
  if (!texts || !cityLinks(messages, locale, sectionKey).length) return;
  return withLandingCitySections(
    locale,
    sectionKey,
    texts.sections as { title: string; paragraphs: string[] }[]
  );
}
