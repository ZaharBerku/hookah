import { CATALOG_LANDINGS, CITY_SLUGS } from "./catalogLandings";
import type { LandingFilter } from "./filters";

export interface HookahLanding {
  slug: string;
  filter: LandingFilter | null;
}

export const HOOKAH_CITY_SLUGS = CITY_SLUGS;

export const HOOKAH_LANDINGS: readonly HookahLanding[] =
  CATALOG_LANDINGS.filter(({ section }) => section === "hookah").map(
    ({ slug, filter }) => ({ slug, filter })
  );

export const hookahLandingOf = (slug: string): HookahLanding | undefined =>
  HOOKAH_LANDINGS.find((landing) => landing.slug === slug);
