import type { LandingFilter } from "./filters";

export interface HookahLanding {
  slug: string;
  filter: LandingFilter | null;
}

const priceLanding = (slug: string, max: number): HookahLanding => ({
  slug,
  filter: { field: "price", operator: "lte", value: max }
});

export const HOOKAH_CITY_SLUGS = [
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

export const HOOKAH_LANDINGS: readonly HookahLanding[] = [
  priceLanding("kalyany-do-1500-hrn", 1500),
  priceLanding("kalyany-do-3000-hrn", 3000),
  {
    slug: "nerzhaviyucha-stal",
    filter: {
      field: "currentProduct.hookah.material",
      operator: "containsi",
      value: "stainless-steel"
    }
  },
  ...HOOKAH_CITY_SLUGS.map((slug) => ({ slug, filter: null }))
];

export const hookahLandingOf = (slug: string): HookahLanding | undefined =>
  HOOKAH_LANDINGS.find((landing) => landing.slug === slug);
