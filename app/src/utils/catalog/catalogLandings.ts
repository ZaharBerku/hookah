import { Category } from "../types/enum";
import {
  type LandingFilter,
  type ListFilters,
  buildListFilters
} from "./filters";
import {
  HOOKAH_HOME_SELECTION,
  LANDING_SELECTIONS,
  type LandingSelection,
  selectionCountFilters,
  selectionFilters
} from "./landingSelections";
import { POD_LANDINGS } from "./pod";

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
  "rivne",
  "ivano-frankivsk",
  "ternopil",
  "lutsk",
  "uzhhorod",
  "chernivtsi"
] as const;

export type CitySlug = (typeof CITY_SLUGS)[number];

export const MAIN_CITIES = [
  "kyiv",
  "kharkiv",
  "odesa",
  "dnipro",
  "lviv"
] as const satisfies readonly CitySlug[];

// Bump with every edit of city texts or delivery data: no city sitemap entry is older.
export const CITY_PAGES_EDITED_AT = new Date("2026-12-22T22:54:00.586Z");

export interface LandingSection {
  path: string;
  category:
    | Category.HOOKAH
    | Category.TOBACCO
    | Category.BONG
    | Category.COAL
    | Category.POD;
  type?: string;
  brandSlug?: string;
  namespace: string;
  crumbName?: string;
  // Texts of the city menu on the section's own listing.
  cityLinks?: string;
  // Sold only to buyers from 18; city pages say so in their delivery block.
  adultsOnly?: boolean;
  // A city listed here shows its own selection instead of the section listing.
  selections?: Partial<Record<CitySlug, LandingSelection>>;
  cities: readonly CitySlug[];
  extra?: readonly {
    slug: string;
    filter: LandingFilter | null;
    selection?: LandingSelection;
  }[];
}

const priceFilter = (max: number): LandingFilter => ({
  field: "price",
  operator: "lte",
  value: max
});

const hookahFilter = (
  attribute: "height" | "connectionType" | "material",
  value: string
): LandingFilter => ({
  field: `currentProduct.hookah.${attribute}`,
  operator: attribute === "material" ? "containsi" : "eq",
  value
});

export const LANDING_SECTIONS = {
  hookah: {
    path: "hookah",
    category: Category.HOOKAH,
    namespace: "Hookah.Landings",
    selections: LANDING_SELECTIONS.hookah,
    cities: CITY_SLUGS,
    extra: [
      {
        slug: "shakhty",
        filter: { field: "name", operator: "containsi", value: "шахта" }
      },
      {
        slug: "kalyany-dlia-domu",
        filter: null,
        selection: HOOKAH_HOME_SELECTION
      },
      { slug: "kalyany-do-1000-hrn", filter: priceFilter(1000) },
      { slug: "kalyany-do-1500-hrn", filter: priceFilter(1500) },
      { slug: "kalyany-do-3000-hrn", filter: priceFilter(3000) },
      {
        slug: "nerzhaviyucha-stal",
        filter: hookahFilter("material", "stainless-steel")
      },
      {
        slug: "aliuminii",
        filter: hookahFilter("material", "anodized-aluminum")
      },
      { slug: "derevo", filter: hookahFilter("material", "wood") },
      { slug: "poliatsetal", filter: hookahFilter("material", "polyacetal") },
      { slug: "plastyk", filter: hookahFilter("material", "plastic") },
      { slug: "kalyany-do-30-sm", filter: hookahFilter("height", "to30") },
      {
        slug: "kalyany-30-55-sm",
        filter: hookahFilter("height", "from30-to55")
      },
      { slug: "kalyany-vid-55-sm", filter: hookahFilter("height", "from55") },
      {
        slug: "kalyany-z-klik-zyednannyam",
        filter: hookahFilter("connectionType", "click")
      },
      {
        slug: "kalyany-pid-ushchilnyuvach",
        filter: hookahFilter("connectionType", "seal")
      }
    ]
  },
  swipe: {
    path: "tobacco/swipe",
    category: Category.TOBACCO,
    brandSlug: "swipe",
    namespace: "CityLandings.swipe.Cities",
    crumbName: "CityLandings.swipe.crumb",
    cityLinks: "CityLandings.swipe.Links",
    selections: LANDING_SELECTIONS.swipe,
    adultsOnly: true,
    cities: CITY_SLUGS
  },
  bong: {
    path: "bong/bonhy",
    category: Category.BONG,
    type: "bonhy",
    namespace: "CityLandings.bong.Cities",
    cityLinks: "CityLandings.bong.Links",
    adultsOnly: true,
    selections: LANDING_SELECTIONS.bong,
    cities: CITY_SLUGS
  },
  coal: {
    path: "coal",
    category: Category.COAL,
    namespace: "CityLandings.coal.Cities",
    cityLinks: "CityLandings.coal.Links",
    selections: LANDING_SELECTIONS.coal,
    cities: CITY_SLUGS
  },
  pod: {
    path: "pod/pod-systemy",
    category: Category.POD,
    type: "pod-systemy",
    namespace: "Pod.Types.pod-systemy.Landings",
    cityLinks: "CityLandings.pod.Links",
    selections: LANDING_SELECTIONS.pod,
    adultsOnly: true,
    cities: CITY_SLUGS,
    extra: POD_LANDINGS["pod-systemy"]
  },
  cartridge: {
    path: "pod/kartrydzhi",
    category: Category.POD,
    type: "kartrydzhi",
    namespace: "Pod.Types.kartrydzhi.Landings",
    cities: [],
    extra: POD_LANDINGS.kartrydzhi
  }
} as const satisfies Record<string, LandingSection>;

export type LandingSectionKey = keyof typeof LANDING_SECTIONS;

export interface CatalogLanding {
  section: LandingSectionKey;
  slug: string;
  city: boolean;
  filter: LandingFilter | null;
  selection: LandingSelection | null;
}

const sectionLandings = (section: LandingSectionKey): CatalogLanding[] => {
  const { cities, extra, selections }: LandingSection =
    LANDING_SECTIONS[section];
  return [
    ...(extra ?? []).map(({ slug, filter, selection }) => ({
      section,
      slug,
      city: false,
      filter,
      selection: selection ?? null
    })),
    ...cities.map((slug) => ({
      section,
      slug,
      city: true,
      filter: null,
      selection: selections?.[slug] ?? null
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

export const sameCityLandings = (
  { section, slug }: CatalogLanding,
  messages: unknown
) =>
  CATALOG_LANDINGS.filter(
    (landing) =>
      landing.city &&
      landing.slug === slug &&
      landing.section !== section &&
      getCatalogLandingMessages(messages, landing.section, slug)
  );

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

export const landingSelectionFilters = (landing: CatalogLanding) =>
  landing.selection
    ? selectionFilters(landing.selection, landingListFilters(landing))
    : null;

// What a landing can show: its selection, or its whole listing.
export const landingCountFilters = (landing: CatalogLanding): ListFilters => {
  const selection = landingSelectionFilters(landing);
  return selection
    ? selectionCountFilters(selection)
    : landingListFilters(landing);
};

type MessageObject = Record<string, unknown>;

export const messageAt = (messages: unknown, path: string): unknown =>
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

const hasText = (value: unknown) =>
  typeof value === "string" && value.trim().length > 0;

const cityTextsReady = (entry: MessageObject, landing: CatalogLanding) =>
  hasText(entry.name) &&
  hasText(entry.title) &&
  hasText(messageAt(entry, "Metadata.title")) &&
  hasText(messageAt(entry, "Metadata.description")) &&
  (!landing.selection || hasText(entry.selectionText)) &&
  Array.isArray(entry.sections) &&
  entry.sections.length > 0 &&
  entry.sections.every(
    (section) =>
      Array.isArray(section?.paragraphs) &&
      section.paragraphs.length > 0 &&
      section.paragraphs.every(hasText)
  ) &&
  Array.isArray(entry.faq) &&
  entry.faq.length > 0 &&
  entry.faq.every((item) => hasText(item?.title) && hasText(item?.subtitle));

export function getCatalogLandingMessages(
  messages: unknown,
  section: LandingSectionKey,
  slug: string
) {
  const landing = catalogLandingOf(section, slug);
  if (!landing) return;
  const entry = messageAt(messages, landingNamespace(landing));
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) return;
  const texts = entry as MessageObject;
  if (
    landing.city
      ? cityTextsReady(texts, landing)
      : typeof texts.title === "string"
  )
    return texts;
}

export const landingCrumbName = (
  messages: unknown,
  section: LandingSectionKey
) => {
  const { crumbName }: LandingSection = LANDING_SECTIONS[section];
  const name = crumbName ? messageAt(messages, crumbName) : undefined;
  return typeof name === "string" ? name : undefined;
};
