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

const buyPhrase = (messages: unknown, sectionKey: LandingSectionKey) => {
  const buy = (messages as { CityLandings?: Record<string, { buy?: unknown }> })
    ?.CityLandings?.[sectionKey]?.buy;
  return typeof buy === "string" ? buy : undefined;
};

const cityLinks = (
  messages: unknown,
  locale: "uk" | "ru",
  sectionKey: LandingSectionKey,
  form: CityForm = "to"
) => {
  const buy = form === "in" ? buyPhrase(messages, sectionKey) : "";
  if (buy === undefined) return [];
  return indexableLandingCities(sectionKey).flatMap((slug) => {
    const name = getCatalogLandingMessages(messages, sectionKey, slug)?.[form];
    return typeof name === "string"
      ? [
          {
            href: `/${locale}/${LANDING_SECTIONS[sectionKey].path}/${slug}`,
            name: buy ? `${buy} ${name}` : name
          }
        ]
      : [];
  });
};

const conjunction = (messages: unknown) => {
  const and = (messages as { CityLandings?: { and?: unknown } })?.CityLandings
    ?.and;
  return typeof and === "string" ? and : "";
};

export async function landingCityLists(
  locale: "uk" | "ru",
  sectionKey: LandingSectionKey
): Promise<CityLists> {
  const messages = await getMessages({ locale });
  const and = conjunction(messages);
  const list = (form: CityForm) =>
    cityListMarkdown(cityLinks(messages, locale, sectionKey, form), and);
  return {
    cities: list(CITY_FORMS.cities),
    citiesOf: list(CITY_FORMS.citiesOf),
    citiesBuy: list(CITY_FORMS.citiesBuy)
  };
}

export async function landingCityFiller(
  locale: "uk" | "ru",
  sectionKey: LandingSectionKey
) {
  const lists = await landingCityLists(locale, sectionKey);
  return (text: string) => fillCityList(text, lists);
}

export async function withLandingCityFaq(
  locale: "uk" | "ru",
  sectionKey: LandingSectionKey,
  faq: { title: string; subtitle: string }[]
) {
  const fill = await landingCityFiller(locale, sectionKey);
  return faq.map(({ title, subtitle }) => ({
    title,
    subtitle: fill(subtitle)
  }));
}

export async function withLandingCitySections<
  Section extends { paragraphs: string[] }
>(locale: "uk" | "ru", sectionKey: LandingSectionKey, sections: Section[]) {
  const fill = await landingCityFiller(locale, sectionKey);
  return sections.map((section) => ({
    ...section,
    paragraphs: section.paragraphs.map(fill)
  }));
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
