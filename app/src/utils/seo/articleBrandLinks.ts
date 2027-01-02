import { isUnbranded } from "@/utils/catalog/unbranded";
import { parseProductUrl } from "@/utils/seo/productRoute";
import type {
  Article,
  ArticleBrand,
  ArticleCategory,
  ArticleLocale
} from "@/utils/types/query/article";

const LINKED_CATEGORIES = ["hookah", "coal", "accessory"] as const;

type GuideAccessory = {
  type: string;
  includeHookahs?: boolean;
  requireExclusiveType?: boolean;
};

const GUIDE_ACCESSORY = new Map<string, GuideAccessory>([
  ["personalnyi-mundshtuk", { type: "personalni-mundshtuki" }],
  ["shcho-take-kalaud", { type: "kalaudi" }],
  ["yak-vybraty-kolbu", { type: "kolbi" }],
  ["yaku-chashu-vybraty", { type: "chasha" }],
  ["zapravka-dlia-kalianu", { type: "chasha" }],
  ["yak-pochystyty-kalian", { type: "shchitky-ta-ochyshchuvachi" }],
  ["yak-chystyty-bonh", { type: "shchitky-ta-ochyshchuvachi" }],
  [
    "shcho-take-dyfuzor",
    { type: "inshi-aksesuary-dlia-kalianu", includeHookahs: true }
  ],
  ["yak-zrobyty-kalian", { type: "kolbi", requireExclusiveType: true }]
]);

type BrandPath = { category: ArticleCategory; type?: string };

const featuredBrands = ({ slug, products }: Article) => {
  const featured = new Map<string, BrandPath>();
  const guide = GUIDE_ACCESSORY.get(slug);
  if (!guide) return featured;
  const { type } = guide;
  const brandsWithOtherProducts = new Set<string>();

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
      guide.includeHookahs &&
      category === "hookah" &&
      !featured.has(brand)
    ) {
      // Some diffusers are supplied only as part of the featured hookah.
      featured.set(brand, { category });
    } else if (guide.requireExclusiveType) {
      brandsWithOtherProducts.add(brand);
    }
  }
  brandsWithOtherProducts.forEach((brand) => featured.delete(brand));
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

export const articleBrandLinks = (
  locale: ArticleLocale,
  article: Article,
  bodyLinks: ReadonlySet<string>
) => {
  const featured = featuredBrands(article);
  const lightingGuide = article.slug === "yak-rozpalyty-vuhillia";
  if (lightingGuide) {
    bodyLinks.forEach((href) => {
      if (!href.startsWith(`/${locale}/`)) return;
      const [category, type, brand] = parseProductUrl(href)?.path ?? [];
      if (category === "accessory" && type === "rozpaliuvachi-dlia-vuhillia")
        featured.set(brand, { category, type });
    });
  }
  return article.brands.data.flatMap(({ attributes: brand }) => {
    if (!brand.slug || isUnbranded(brand.slug)) return [];
    const paths = brandPaths(brand);
    const fallback =
      paths.find((path) => path.category === article.category) ?? paths[0];
    if (!fallback) return [];
    if (
      article.slug === "yak-vybraty-kalian" &&
      fallback.category !== "hookah" &&
      bodyLinks.has(`/${locale}/hookah/${brand.slug}`)
    )
      return [];
    const topic =
      lightingGuide && fallback.category === "coal"
        ? undefined
        : featured.get(brand.slug);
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
