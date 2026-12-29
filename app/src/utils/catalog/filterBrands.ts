import { CATALOG_CATEGORIES, NO_PROMO_CATEGORIES } from "./categories";
import { isUnbranded } from "./unbranded";

const CATEGORIES: readonly string[] = CATALOG_CATEGORIES;
const SHARED_PAGE_CATEGORIES = CATEGORIES.filter(
  (category) => !(NO_PROMO_CATEGORIES as readonly string[]).includes(category)
);
export const BRAND_FIELD = "brand.slug.in";

export interface FilterBrand {
  name: string;
  slug: string;
}

export interface FilterOption {
  label: string;
  value: unknown;
  [key: string]: unknown;
}

export interface FilterGroup {
  generalName?: string;
  data?: FilterOption[];
  [key: string]: unknown;
}

export interface InitialFilter {
  filter: FilterGroup[];
  brands: FilterBrand[];
}

export const filterPageCategory = (page: string) => {
  const segment = page.split("/").filter(Boolean)[0];
  return segment && CATEGORIES.includes(segment) ? segment : null;
};

// Brands are taken from the products of the category, because a brand's own
// categories do not always match where its products are listed.
export const brandFiltersForPage = (
  page: string,
  type?: string | null,
  subtype?: string | null
) => {
  const category = filterPageCategory(page);
  return {
    products: {
      category: {
        name: category ? { eq: category } : { in: SHARED_PAGE_CATEGORIES }
      },
      ...(type ? { type: { slugType: { eq: type } } } : {}),
      ...(subtype ? { subtype: { slug: { eq: subtype } } } : {})
    }
  };
};

export const withBrandOptions = (
  groups: FilterGroup[],
  brands: FilterBrand[] | undefined
) => {
  if (!brands?.length) return groups;
  return groups.map((group) => {
    if (group.generalName !== BRAND_FIELD) return group;
    const current = group.data ?? [];
    const slugs = new Set(brands.map(({ slug }) => slug));
    const kept = current.filter((option) => slugs.has(String(option.value)));
    const known = new Set(kept.map((option) => String(option.value)));
    const added = brands
      .filter(({ slug }) => !known.has(slug))
      .map(({ name, slug }) => ({
        type: "Checkbox",
        label: name,
        value: slug
      }));
    return { ...group, data: [...kept, ...added] };
  });
};

export const withUnbrandedLabel = (groups: FilterGroup[], label: string) =>
  groups.map((group) =>
    group.generalName !== BRAND_FIELD
      ? group
      : {
          ...group,
          data: group.data?.map((option) =>
            isUnbranded(String(option.value)) ? { ...option, label } : option
          )
        }
  );
