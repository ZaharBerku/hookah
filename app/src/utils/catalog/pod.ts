import type { CitySlug } from "./catalogLandings";
import type { LandingFilter } from "./filters";

export const POD_TYPES = ["pod-systemy", "kartrydzhi"] as const;

export type PodType = (typeof POD_TYPES)[number];

export const POD_CITIES = [
  "kyiv",
  "kharkiv",
  "odesa",
  "dnipro",
  "lviv"
] as const satisfies readonly CitySlug[];

const podFilter = (
  field: string,
  operator: LandingFilter["operator"],
  value: LandingFilter["value"]
): LandingFilter => ({ field: `currentProduct.pod.${field}`, operator, value });

export const POD_LANDINGS: Record<
  PodType,
  readonly { slug: string; filter: LandingFilter }[]
> = {
  "pod-systemy": [
    {
      slug: "do-500-hrn",
      filter: { field: "price", operator: "lte", value: 500 }
    },
    { slug: "z-ekranom", filter: podFilter("screen", "eq", true) },
    {
      slug: "z-knopkoiu",
      filter: podFilter("activation", "in", ["button", "both"])
    }
  ],
  kartrydzhi: [
    {
      slug: "dlia-elfx",
      filter: podFilter("compatibleSeries", "eq", "elfx")
    },
    { slug: "0-6-om", filter: podFilter("resistanceOhm", "eq", 0.6) },
    { slug: "0-8-om", filter: podFilter("resistanceOhm", "eq", 0.8) }
  ]
};
