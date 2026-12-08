import { CATALOG_LANDINGS } from "./catalogLandings";
import type { LandingFilter } from "./filters";

export interface HookahLanding {
  slug: string;
  filter: LandingFilter | null;
}

export const HOOKAH_LANDINGS: readonly HookahLanding[] =
  CATALOG_LANDINGS.filter(({ section }) => section === "hookah").map(
    ({ slug, filter }) => ({ slug, filter })
  );
