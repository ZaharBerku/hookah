// Supplier items without a brand are filed under the store's own brand record only because product URLs need a brand.
export const UNBRANDED_BRAND_SLUG = "hookah-store";

export const isUnbranded = (slug?: string | null) =>
  slug === UNBRANDED_BRAND_SLUG;
