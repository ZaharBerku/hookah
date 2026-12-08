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
  /** The listing the landings narrow down, relative to the locale. */
  path: string;
  category: Category.HOOKAH | Category.TOBACCO | Category.BONG;
  type?: string;
  brandSlug?: string;
  /** Message namespace holding one entry per landing slug. */
  namespace: string;
  /** Message key of the name of the last listing crumb when the navigation menu does not name it. */
  crumbName?: string;
  /** Message key of the text section with city links that the section listing shows below its grid. */
  cityLinks?: string;
  /** Whether the city delivery block opens the text below the grid, ahead of the topic sections. */
  deliveryFirst?: boolean;
  /** Cities with a live landing; a city is listed only once its texts exist in both locales. */
  cities: readonly CitySlug[];
  /** Landings other than cities, each with the filter it fixes over the section listing. */
  extra?: readonly { slug: string; filter: LandingFilter }[];
}

const priceFilter = (max: number): LandingFilter => ({
  field: "price",
  operator: "lte",
  value: max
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
    cities: CITY_SLUGS
  },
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
}

const sectionLandings = (section: LandingSectionKey): CatalogLanding[] => {
  const { cities, ...rest }: LandingSection = LANDING_SECTIONS[section];
  return [
    ...(rest.extra ?? []).map(({ slug, filter }) => ({
      section,
      slug,
      city: false,
      filter
    })),
    ...cities.map((slug) => ({ section, slug, city: true, filter: null }))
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

/** Whether a product path lies in a section that has landings. */
export const hasLandingSection = (productPath?: readonly string[] | null) =>
  Boolean(productPath) &&
  LANDING_SECTION_KEYS.some(
    (key) =>
      CATALOG_LANDINGS.some(({ section }) => section === key) &&
      LANDING_SECTIONS[key].path
        .split("/")
        .every((part, index) => productPath![index] === part)
  );

/** The landing section whose listing is the given category, brand or type page. */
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

export const landingPath = ({ section, slug }: CatalogLanding) =>
  `${LANDING_SECTIONS[section].path}/${slug}`;

/** The section listing's filters narrowed by the landing, as the grid and the totals read them. */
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
