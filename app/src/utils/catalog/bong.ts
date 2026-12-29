import type { LandingFilter } from "./filters";

export const BONG_TYPES = [
  "bonhy",
  "hryndery",
  "trubky",
  "shlify",
  "sitky",
  "papir-ta-konusy",
  "vaporaizery"
] as const;

export type BongType = (typeof BONG_TYPES)[number];

const GRAVITY_BONG_WORD = "водник";

export const isGravityBong = (name: unknown): boolean =>
  typeof name === "string" && name.toLowerCase().includes(GRAVITY_BONG_WORD);

type LandingField = "material" | "height" | "percolator";

export interface Landing {
  slug: string;
  type: BongType;
  filter: LandingFilter;
}

const typeLanding =
  (type: BongType) =>
  (slug: string, field: LandingField, value: string | boolean): Landing => ({
    slug,
    type,
    filter: { field: `currentProduct.bong.${field}`, operator: "eq", value }
  });

const bongLanding = typeLanding("bonhy");
const pipeLanding = typeLanding("trubky");

export const LANDINGS: readonly Landing[] = [
  bongLanding("sklyani", "material", "glass"),
  bongLanding("akrylovi", "material", "acrylic"),
  bongLanding("sylikonovi", "material", "silicone"),
  bongLanding("keramichni", "material", "ceramics"),
  bongLanding("do-20-sm", "height", "to20"),
  bongLanding("21-35-sm", "height", "from21to35"),
  bongLanding("vid-36-sm", "height", "from36"),
  bongLanding("z-perkolyatorom", "percolator", true),
  {
    slug: "vodnyky",
    type: "bonhy",
    filter: { field: "name", operator: "containsi", value: GRAVITY_BONG_WORD }
  },
  pipeLanding("sklyani", "material", "glass"),
  pipeLanding("derevyani", "material", "wood")
];

export const landingKey = ({ type, slug }: Pick<Landing, "type" | "slug">) =>
  `${type}/${slug}`;

export const landingsOf = (type: string): readonly Landing[] =>
  LANDINGS.filter((landing) => landing.type === type);

export const landingOf = (type: string, slug: string): Landing | undefined =>
  landingsOf(type).find((landing) => landing.slug === slug);

// Blog articles shown on a type page once they are published; unpublished slugs are skipped.
const TYPE_ARTICLES: Partial<Record<BongType, readonly string[]>> = {
  bonhy: ["yak-vybraty-bonh", "yak-chystyty-bonh", "perkolyator-u-bonhu"],
  trubky: ["yak-vybraty-trubku"]
};

export const typeArticleSlugs = (type: string): readonly string[] =>
  TYPE_ARTICLES[type as BongType] ?? [];
