import { Category } from "../types/enum";
import {
  type LandingFilter,
  type ListFilters,
  buildListFilters
} from "./filters";
import {
  HOOKAH_CITY_SELECTION,
  LANDING_SELECTIONS,
  type LandingSelection,
  selectionCountFilters,
  selectionFilters
} from "./landingSelections";
import { POD_CITIES, POD_LANDINGS } from "./pod";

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

// Bump with every edit of city texts or selections: no city sitemap entry is older.
export const CITY_PAGES_EDITED_AT = new Date("2026-12-11T14:40:00.000Z");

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
  cityLinks?: string;
  allProducts?: string;
  selections?: Partial<Record<CitySlug, LandingSelection>>;
  excludedBrands?: readonly string[];
  // Add a city only together with its texts in both locales.
  cities: readonly CitySlug[];
  // Cities left out render noindex and drop out of the sitemap and city links; omitted means all.
  indexable?: readonly CitySlug[];
  extra?: readonly { slug: string; filter: LandingFilter }[];
  // One text template for every city page; the city entry then holds only the city's name forms.
  cityTemplate?: string;
  courierCities?: readonly CitySlug[];
  // A city page links this section's page of the same city while that page is indexable.
  sisterSection?: string;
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

// The owner's list of brands the store does not sell; brands missing from the CMS carry the slug they would get.
const EXCLUDED_HOOKAH_BRANDS = [
  "hi-tech",
  "t-hookah",
  "oduman",
  "2x2-hookah",
  "koress",
  "mamay-custom",
  "hoob",
  "khalil-mamoon",
  "maklaud",
  "khmara",
  "alpha-hookah",
  "sky-hookah",
  "amy",
  "cascade",
  "kaya",
  "dud",
  "nube",
  "easy-blow",
  "soft-smoke",
  "snake",
  "paradise",
  "sunpipe"
];

// Cities where Nova Poshta also delivers by courier, as the store's delivery texts state.
const COURIER_CITIES = [
  "kyiv",
  "lviv",
  "kharkiv",
  "odesa",
  "dnipro",
  "zaporizhzhia",
  "vinnytsia",
  "poltava"
] as const satisfies readonly CitySlug[];

export const LANDING_SECTIONS = {
  hookah: {
    path: "hookah",
    category: Category.HOOKAH,
    namespace: "Hookah.Landings",
    allProducts: "CityLandings.hookah.all",
    selections: Object.fromEntries(
      CITY_SLUGS.map((slug) => [slug, HOOKAH_CITY_SELECTION])
    ),
    excludedBrands: EXCLUDED_HOOKAH_BRANDS,
    cities: CITY_SLUGS,
    indexable: CITY_SLUGS,
    cityTemplate: "Hookah.CityPage",
    courierCities: COURIER_CITIES,
    sisterSection: "swipe",
    extra: [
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
    allProducts: "CityLandings.swipe.all",
    selections: LANDING_SELECTIONS.swipe,
    cities: CITY_SLUGS,
    indexable: CITY_SLUGS
  },
  bong: {
    path: "bong/bonhy",
    category: Category.BONG,
    type: "bonhy",
    namespace: "CityLandings.bong.Cities",
    cityLinks: "CityLandings.bong.Links",
    cities: ["kyiv"]
  },
  coal: {
    path: "coal",
    category: Category.COAL,
    namespace: "CityLandings.coal.Cities",
    cities: ["kyiv"]
  },
  pod: {
    path: "pod/pod-systemy",
    category: Category.POD,
    type: "pod-systemy",
    namespace: "Pod.Types.pod-systemy.Landings",
    cityLinks: "CityLandings.pod.Links",
    allProducts: "CityLandings.pod.all",
    selections: LANDING_SELECTIONS.pod,
    cities: POD_CITIES,
    indexable: POD_CITIES,
    cityTemplate: "Pod.CityPage",
    courierCities: POD_CITIES.filter((city) =>
      (COURIER_CITIES as readonly CitySlug[]).includes(city)
    ),
    sisterSection: "hookah",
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
  indexable: boolean;
}

const hasProducts = (selection?: LandingSelection) =>
  Boolean(
    selection?.products.length || selection?.fill?.length || selection?.rule
  );

const sectionLandings = (section: LandingSectionKey): CatalogLanding[] => {
  const { cities, indexable, extra, selections }: LandingSection =
    LANDING_SECTIONS[section];
  return [
    ...(extra ?? []).map(({ slug, filter }) => ({
      section,
      slug,
      city: false,
      filter,
      selection: null,
      indexable: true
    })),
    ...cities.map((slug) => ({
      section,
      slug,
      city: true,
      filter: null,
      selection: hasProducts(selections?.[slug]) ? selections![slug]! : null,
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

export const landingSelectionFilters = (
  landing: CatalogLanding,
  ruleIds?: readonly number[]
) => {
  if (!landing.selection) return null;
  const { excludedBrands }: LandingSection = LANDING_SECTIONS[landing.section];
  return selectionFilters(
    landing.selection,
    landingListFilters(landing),
    excludedBrands,
    ruleIds
  );
};

export const landingCountFilters = (
  landing: CatalogLanding,
  { picksOnly = false } = {}
): ListFilters => {
  const selection = landingSelectionFilters(landing);
  if (!selection) return landingListFilters(landing);
  // Without a rule's own conditions, its city counts every in-stock product of the section.
  if (picksOnly && selection.candidates) return selection.inStock;
  return selectionCountFilters(
    picksOnly && selection.picked ? { ...selection, fill: null } : selection
  );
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

const isMessageObject = (node: unknown): node is MessageObject =>
  node !== null && typeof node === "object" && !Array.isArray(node);

const fillForms = (node: unknown, forms: Record<string, string>): unknown => {
  if (typeof node === "string")
    return node.replace(/\{(\w+)\}/g, (match, key: string) =>
      Object.hasOwn(forms, key) ? forms[key] : match
    );
  if (Array.isArray(node)) return node.map((item) => fillForms(item, forms));
  if (isMessageObject(node))
    return Object.fromEntries(
      Object.entries(node).map(([key, value]) => [key, fillForms(value, forms)])
    );
  return node;
};

interface CityTemplate {
  title: string;
  Metadata: { title: string; description: string };
  delivery: {
    title: string;
    paragraphs: string[];
    items: string[];
    courier: string;
  };
  prices: Record<string, string>;
  shafts: { title: string; note: string };
  faqTitle: string;
  faq: unknown[];
  courierFaq: unknown;
  links?: { title: string; paragraphs: string[]; sister?: string };
}

// A city entry may replace the template's metadata and FAQ and add sections of its own.
interface CityOwnTexts {
  Metadata?: CityTemplate["Metadata"];
  sections?: unknown[];
  faq?: unknown[];
}

const cityTemplateEntry = (
  messages: unknown,
  landing: CatalogLanding,
  templatePath: string
) => {
  const section: LandingSection = LANDING_SECTIONS[landing.section];
  const city = messageAt(messages, landingNamespace(landing));
  const template = messageAt(messages, templatePath);
  if (
    !isMessageObject(city) ||
    typeof city.name !== "string" ||
    !isMessageObject(template) ||
    !isMessageObject(template.delivery) ||
    !Array.isArray(template.delivery.items) ||
    !isMessageObject(template.prices) ||
    !Array.isArray(template.faq)
  )
    return;
  const cityForms = Object.fromEntries(
    Object.entries(city).filter(
      (pair): pair is [string, string] => typeof pair[1] === "string"
    )
  );
  const forms = { ...cityForms, slug: landing.slug };
  const { delivery, prices, courierFaq, faq, links, ...texts } = fillForms(
    template,
    forms
  ) as CityTemplate;
  const own = fillForms(
    Object.fromEntries(
      Object.entries(city).filter(([, value]) => typeof value !== "string")
    ),
    forms
  ) as CityOwnTexts;
  const courier = Boolean(
    section.courierCities?.includes(landing.slug as CitySlug)
  );
  const sister = section.sisterSection
    ? catalogLandingOf(section.sisterSection as LandingSectionKey, landing.slug)
        ?.indexable
    : false;
  const { sister: sisterText, ...ownPrices } = prices;
  const [firstItem, ...items] = delivery.items;
  return {
    ...cityForms,
    ...texts,
    ...(own.Metadata ? { Metadata: own.Metadata } : {}),
    delivery: [
      {
        title: delivery.title,
        paragraphs: delivery.paragraphs,
        items: courier
          ? [firstItem, delivery.courier, ...items]
          : delivery.items
      }
    ],
    sections: [
      ...(own.sections ?? []),
      ...(links
        ? [
            {
              title: links.title,
              paragraphs: [
                ...links.paragraphs,
                ...(sister && links.sister ? [links.sister] : [])
              ]
            }
          ]
        : [])
    ],
    prices: sister ? { ...ownPrices, sister: sisterText } : ownPrices,
    faq:
      own.faq ??
      (courier ? [...faq.slice(0, 2), courierFaq, ...faq.slice(2)] : faq)
  } as MessageObject;
};

export function getCatalogLandingMessages(
  messages: unknown,
  section: LandingSectionKey,
  slug: string
) {
  const landing = catalogLandingOf(section, slug);
  if (!landing) return;
  const { cityTemplate }: LandingSection = LANDING_SECTIONS[section];
  const entry =
    cityTemplate && landing.city
      ? cityTemplateEntry(messages, landing, cityTemplate)
      : messageAt(messages, landingNamespace(landing));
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

export const landingSectionText = (
  messages: unknown,
  section: LandingSectionKey,
  key: "allProducts"
) => {
  const path = (LANDING_SECTIONS[section] as LandingSection)[key];
  const text = path ? messageAt(messages, path) : undefined;
  return typeof text === "string" ? text : undefined;
};

export const landingCityLinksTexts = (
  messages: unknown,
  section: LandingSectionKey
) => {
  const { cityLinks }: LandingSection = LANDING_SECTIONS[section];
  const texts = (cityLinks ? messageAt(messages, cityLinks) : undefined) as
    | { sections?: unknown }
    | undefined;
  return Array.isArray(texts?.sections)
    ? { sections: texts.sections }
    : undefined;
};
