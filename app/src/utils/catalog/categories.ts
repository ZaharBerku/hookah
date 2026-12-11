export const CATALOG_CATEGORIES = [
  "hookah",
  "tobacco",
  "coal",
  "accessory",
  "bong",
  "pod"
] as const;

export const NO_PROMO_CATEGORIES = ["pod"] as const;

export type CatalogCategory = (typeof CATALOG_CATEGORIES)[number];

export type ListingNamespace = "Coal" | "Accessory" | "Bong" | "Pod";

export function listingNamespace(
  category: string
): ListingNamespace | undefined {
  if (category === "coal") return "Coal";
  if (category === "accessory") return "Accessory";
  if (category === "bong") return "Bong";
  if (category === "pod") return "Pod";
}
