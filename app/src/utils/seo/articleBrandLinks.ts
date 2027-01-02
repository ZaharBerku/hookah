import { isUnbranded } from "@/utils/catalog/unbranded";
import type {
  Article,
  ArticleBrand,
  ArticleCategory,
  ArticleLocale
} from "@/utils/types/query/article";

const LINKED_CATEGORIES = ["hookah", "coal", "accessory"] as const;

const GUIDE_ACCESSORY = new Map([
  ["personalnyi-mundshtuk", "personalni-mundshtuki"],
  ["shcho-take-kalaud", "kalaudi"],
  ["yak-vybraty-kolbu", "kolbi"],
  ["yaku-chashu-vybraty", "chasha"],
  ["zapravka-dlia-kalianu", "chasha"],
  ["yak-pochystyty-kalian", "shchitky-ta-ochyshchuvachi"],
  ["yak-chystyty-bonh", "shchitky-ta-ochyshchuvachi"],
  ["shcho-take-dyfuzor", "inshi-aksesuary-dlia-kalianu"]
]);

type BrandPath = { category: ArticleCategory; type?: string };

const featuredBrands = ({ slug, products }: Article) => {
  const featured = new Map<string, BrandPath>();
  const type = GUIDE_ACCESSORY.get(slug);
  if (!type) return featured;

  for (const { attributes } of products.data) {
    const brand = attributes.brand?.data?.attributes.slug;
    const category = attributes.category?.data?.attributes.name;
    if (!brand || !attributes.compositeId) continue;
    if (
      category === "accessory" &&
      attributes.type?.data?.attributes.slugType === type
    ) {
      featured.set(brand, { category, type });
    } else if (
      slug === "shcho-take-dyfuzor" &&
      category === "hookah" &&
      !featured.has(brand)
    ) {
      // Some diffusers are supplied only as part of the featured hookah.
      featured.set(brand, { category });
    }
  }
  return featured;
};

const brandPaths = (brand: ArticleBrand): BrandPath[] => {
  const brandCategories = new Set(
    brand.categories.data.map(({ attributes }) => attributes.name)
  );
  return LINKED_CATEGORIES.filter((category) =>
    brandCategories.has(category)
  ).flatMap((category): BrandPath[] => {
    if (category === "hookah") return [{ category }];
    return brand.types.data.flatMap(
      ({ attributes: { slugType, categories } }) =>
        slugType &&
        categories.data.some(({ attributes }) => attributes.name === category)
          ? [{ category, type: slugType }]
          : []
    );
  });
};

export const articleBrandLinks = (locale: ArticleLocale, article: Article) => {
  const featured = featuredBrands(article);
  return article.brands.data.flatMap(({ attributes: brand }) => {
    if (!brand.slug || isUnbranded(brand.slug)) return [];
    const paths = brandPaths(brand);
    const fallback =
      paths.find((path) => path.category === article.category) ?? paths[0];
    if (!fallback) return [];
    const topic = featured.get(brand.slug);
    const match =
      (topic &&
        paths.find(
          ({ category, type }) =>
            category === topic.category && type === topic.type
        )) ??
      fallback;
    const path = [match.category, match.type, brand.slug]
      .filter(Boolean)
      .join("/");
    return [
      {
        name: brand.name,
        href: `/${locale}/${path}`,
        retargeted: match !== fallback
      }
    ];
  });
};
