import { Category } from "../types/enum";
import {
  type LandingFilter,
  type ListFilters,
  buildListFilters
} from "./filters";

export const CITY_SLUGS = [
  "kyiv",
  "kharkiv",
  "lviv",
  "odesa",
  "dnipro",
  "zaporizhzhia",
  "vinnytsia",
  "zhytomyr",
  "khmelnytskyi",
  "poltava",
  "cherkasy",
  "rivne"
] as const;

export type CitySlug = (typeof CITY_SLUGS)[number];

export interface LandingSection {
  path: string;
  category: Category.HOOKAH | Category.TOBACCO | Category.BONG;
  type?: string;
  brandSlug?: string;
  namespace: string;
  crumbName?: string;
  cityLinks?: string;
  deliveryFirst?: boolean;
  // Add a city only together with its texts in both locales.
  cities: readonly CitySlug[];
  // Cities left out render noindex and drop out of the sitemap and city links; omitted means all.
  indexable?: readonly CitySlug[];
  cityFilters?: Partial<Record<CitySlug, LandingFilter>>;
  extra?: readonly { slug: string; filter: LandingFilter }[];
}

const priceFilter = (max: number): LandingFilter => ({
  field: "price",
  operator: "lte",
  value: max
});

const tasteFilter = (slug: string): LandingFilter => ({
  field: "currentProduct.tobacco.tastes.slug",
  operator: "eq",
  value: slug
});

export const LANDING_SECTIONS = {
  hookah: {
    path: "hookah",
    category: Category.HOOKAH,
    namespace: "Hookah.Landings",
    cities: CITY_SLUGS,
    extra: [
      { slug: "kalyany-do-1500-hrn", filter: priceFilter(1500) },
      { slug: "kalyany-do-3000-hrn", filter: priceFilter(3000) },
      {
        slug: "nerzhaviyucha-stal",
        filter: {
          field: "currentProduct.hookah.material",
          operator: "containsi",
          value: "stainless-steel"
        }
      }
    ]
  },
  swipe: {
    path: "tobacco/swipe",
    category: Category.TOBACCO,
    brandSlug: "swipe",
    namespace: "CityLandings.swipe.Cities",
    crumbName: "CityLandings.swipe.crumb",
    deliveryFirst: true,
    cityLinks: "CityLandings.swipe.Links",
    cities: CITY_SLUGS,
    indexable: CITY_SLUGS,
    cityFilters: {
      dnipro: tasteFilter("pryanij"),
      zaporizhzhia: tasteFilter("svizhij"),
      vinnytsia: tasteFilter("kislij")
    }
  },
  // Bong cities go live with: their slugs here, CityLandings.bong.Cities.<city> and
  // CityLandings.bong.Links in both locales, the city page.tsx and its cached-listing copy, a texts test.
  bong: {
    path: "bong/bonhy",
    category: Category.BONG,
    type: "bonhy",
    namespace: "CityLandings.bong.Cities",
    deliveryFirst: true,
    cityLinks: "CityLandings.bong.Links",
    cities: []
  }
} as const satisfies Record<string, LandingSection>;

export type LandingSectionKey = keyof typeof LANDING_SECTIONS;

export interface CatalogLanding {
  section: LandingSectionKey;
  slug: string;
  city: boolean;
  filter: LandingFilter | null;
  indexable: boolean;
}

const sectionLandings = (section: LandingSectionKey): CatalogLanding[] => {
  const { cities, indexable, cityFilters, extra }: LandingSection =
    LANDING_SECTIONS[section];
  return [
    ...(extra ?? []).map(({ slug, filter }) => ({
      section,
      slug,
      city: false,
      filter,
      indexable: true
    })),
    ...cities.map((slug) => ({
      section,
      slug,
      city: true,
      filter: cityFilters?.[slug] ?? null,
      indexable: indexable?.includes(slug) ?? true
    }))
  ];
};

export const LANDING_SECTION_KEYS = Object.keys(
  LANDING_SECTIONS
) as LandingSectionKey[];

export const CATALOG_LANDINGS: readonly CatalogLanding[] =
  LANDING_SECTION_KEYS.flatMap(sectionLandings);

export const catalogLandingOf = (
  section: LandingSectionKey,
  slug: string
): CatalogLanding | undefined =>
  CATALOG_LANDINGS.find(
    (landing) => landing.section === section && landing.slug === slug
  );

export const hasLandingSection = (productPath?: readonly string[] | null) =>
  Boolean(productPath) &&
  LANDING_SECTION_KEYS.some(
    (key) =>
      CATALOG_LANDINGS.some(({ section }) => section === key) &&
      LANDING_SECTIONS[key].path
        .split("/")
        .every((part, index) => productPath![index] === part)
  );

export const landingSectionOf = (listing: {
  category: string;
  type?: string;
  brandSlug?: string;
}): LandingSectionKey | undefined =>
  LANDING_SECTION_KEYS.find((key) => {
    const section: LandingSection = LANDING_SECTIONS[key];
    return (
      section.category === listing.category &&
      section.type === listing.type &&
      section.brandSlug === listing.brandSlug
    );
  });

export const landingCities = (section: LandingSectionKey) =>
  CATALOG_LANDINGS.filter(
    (landing) => landing.section === section && landing.city
  ).map(({ slug }) => slug);

export const indexableLandingCities = (section: LandingSectionKey) =>
  CATALOG_LANDINGS.filter(
    (landing) =>
      landing.section === section && landing.city && landing.indexable
  ).map(({ slug }) => slug);

export const landingPath = ({ section, slug }: CatalogLanding) =>
  `${LANDING_SECTIONS[section].path}/${slug}`;

export const landingListFilters = (
  { section, filter }: CatalogLanding,
  urlFilters?: ListFilters
): ListFilters => {
  const { category, type, brandSlug }: LandingSection =
    LANDING_SECTIONS[section];
  return buildListFilters({
    category,
    type,
    brandSlug,
    urlFilters,
    landing: filter
  });
};

type MessageObject = Record<string, unknown>;

const messageAt = (messages: unknown, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>(
      (node, key) =>
        node !== null &&
        typeof node === "object" &&
        !Array.isArray(node) &&
        Object.prototype.hasOwnProperty.call(node, key)
          ? (node as MessageObject)[key]
          : undefined,
      messages
    );

export const landingNamespace = ({ section, slug }: CatalogLanding) =>
  `${LANDING_SECTIONS[section].namespace}.${slug}`;

export function getCatalogLandingMessages(
  messages: unknown,
  section: LandingSectionKey,
  slug: string
) {
  const landing = catalogLandingOf(section, slug);
  if (!landing) return;
  const entry = messageAt(messages, landingNamespace(landing));
  if (
    entry !== null &&
    typeof entry === "object" &&
    typeof (entry as MessageObject).title === "string"
  ) {
    return entry as MessageObject;
  }
}

export const landingCrumbName = (
  messages: unknown,
  section: LandingSectionKey
) => {
  const { crumbName }: LandingSection = LANDING_SECTIONS[section];
  const name = crumbName ? messageAt(messages, crumbName) : undefined;
  return typeof name === "string" ? name : undefined;
};

export const landingCityLinksTexts = (
  messages: unknown,
  section: LandingSectionKey
) => {
  const { cityLinks }: LandingSection = LANDING_SECTIONS[section];
  const texts = (cityLinks ? messageAt(messages, cityLinks) : undefined) as
    | { label?: unknown; sections?: unknown }
    | undefined;
  return typeof texts?.label === "string" && Array.isArray(texts.sections)
    ? { label: texts.label, sections: texts.sections }
    : undefined;
};
