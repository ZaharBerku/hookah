// Supplier items without a brand are filed under the store's own brand record only because product URLs need a brand.
export const UNBRANDED_BRAND_SLUG = "hookah-store";

export const isUnbranded = (slug?: string | null) =>
  slug === UNBRANDED_BRAND_SLUG;

interface LinkTile {
  attributes: { slug?: string | null; slugType?: string | null };
}

export const tileSlug = ({ attributes }: LinkTile) =>
  attributes.slugType || attributes.slug || "";

export const withoutUnbrandedTiles = <T extends LinkTile>(list: T[]) =>
  list.filter((item) => !isUnbranded(tileSlug(item)));
