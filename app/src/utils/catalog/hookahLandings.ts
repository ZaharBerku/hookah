import type { LandingFilter } from "./filters";

export interface HookahLanding {
  slug: string;
  filter: LandingFilter | null;
}

const priceLanding = (slug: string, max: number): HookahLanding => ({
  slug,
  filter: { field: "price", operator: "lte", value: max }
});

const cityLanding = (slug: string): HookahLanding => ({
  slug,
  filter: null
});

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
  cityLanding("kyiv"),
  cityLanding("kharkiv")
];

export const hookahLandingOf = (slug: string): HookahLanding | undefined =>
  HOOKAH_LANDINGS.find((landing) => landing.slug === slug);
