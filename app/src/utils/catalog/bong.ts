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

export const LANDING_GROUPS = ["material", "height", "percolator"] as const;

export type LandingGroup = (typeof LANDING_GROUPS)[number];

export interface Landing {
  slug: string;
  type: BongType;
  group: LandingGroup;
  filter: LandingFilter;
}

const typeLanding =
  (type: BongType) =>
  (slug: string, field: LandingGroup, value: string | boolean): Landing => ({
    slug,
    type,
    group: field,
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
  pipeLanding("sklyani", "material", "glass"),
  pipeLanding("derevyani", "material", "wood")
];

export const landingKey = ({ type, slug }: Pick<Landing, "type" | "slug">) =>
  `${type}/${slug}`;

export const landingsOf = (type: string): readonly Landing[] =>
  LANDINGS.filter((landing) => landing.type === type);

export const landingOf = (type: string, slug: string): Landing | undefined =>
  landingsOf(type).find((landing) => landing.slug === slug);
