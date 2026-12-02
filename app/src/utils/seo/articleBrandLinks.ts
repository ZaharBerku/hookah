import type {
  ArticleBrand,
  ArticleCategory,
  ArticleLocale
} from "@/utils/types/query/article";

const LINKED_CATEGORIES = ["hookah", "coal", "accessory"] as const;

type BrandPath = { category: ArticleCategory; path: string };

const brandPaths = (brand: ArticleBrand): BrandPath[] => {
  const brandCategories = new Set(
    brand.categories.data.map(({ attributes }) => attributes.name)
  );
  return LINKED_CATEGORIES.filter((category) =>
    brandCategories.has(category)
  ).flatMap((category): BrandPath[] => {
    if (category === "hookah")
      return [{ category, path: `hookah/${brand.slug}` }];
    return brand.types.data
      .filter(
        ({ attributes }) =>
          attributes.slugType &&
          attributes.categories.data.some(
            (type) => type.attributes.name === category
          )
      )
      .map(({ attributes }) => ({
        category,
        path: `${category}/${attributes.slugType}/${brand.slug}`
      }));
  });
};

// One link per brand, preferring the article's own category; tobacco brands get none.
export const articleBrandLinks = (
  locale: ArticleLocale,
  category: ArticleCategory,
  brands: ArticleBrand[]
) =>
  brands.flatMap((brand) => {
    const paths = brandPaths(brand);
    const match = paths.find((path) => path.category === category) ?? paths[0];
    return match
      ? [{ name: brand.name, href: `/${locale}/${match.path}` }]
      : [];
  });
