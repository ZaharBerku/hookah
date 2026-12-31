import type { TFormatsObject } from "../shared.types";

export type ArticleLocale = "uk" | "ru";
export type ArticleCategory =
  | "hookah"
  | "tobacco"
  | "coal"
  | "accessory"
  | "general";

type Row<T> = { attributes: T };
type Relation<T> = { data: Row<T> | null } | null;
type Collection<T> = { data: Row<T>[] };

export type ArticleSibling = { locale: ArticleLocale; slug: string };
export type ArticleFaq = { question: string; answer: string };

type ArticleImage = {
  url: string;
  alternativeText: string | null;
  width?: number | null;
  height?: number | null;
  size?: number | null;
  mime?: string | null;
  formats?: TFormatsObject | null;
};

type Category = { name: string };
type Brand = { name: string; slug: string };

export type ArticleBrand = Brand & {
  categories: Collection<Category>;
  types: Collection<{
    slugType: string | null;
    categories: Collection<Category>;
  }>;
};

export type ArticleProduct = {
  id: string;
  attributes: {
    likes: number;
    name: string;
    numberOf: number;
    price: number;
    odId: number | null;
    slug: string;
    compositeId: string | null;
    discount: number | string | null;
    descriptionMarkdown: string | null;
    createdAt: string;
    brand: Relation<Brand>;
    previewImage: Relation<ArticleImage & { formats: unknown }>;
    category: { data: (Row<Category> & { id: string }) | null } | null;
    type: Relation<{ slugType: string | null }>;
  };
};

export type ArticleCard = {
  slug: string;
  title: string;
  excerpt: string | null;
  cover: Relation<ArticleImage>;
  category: ArticleCategory;
  publishedOn: string;
  updatedAt: string;
  guide: string | null;
};

export type Article = ArticleCard & {
  metaTitle: string | null;
  metaDescription: string;
  body: string | null;
  brands: Collection<ArticleBrand>;
  products: { data: ArticleProduct[] };
  faq: ArticleFaq[];
  localizations: ArticleSibling[];
};

export type ArticleSitemapRow = {
  slug: string;
  publishedOn?: string | null;
  updatedAt: string;
  localizations: ArticleSibling[];
};
