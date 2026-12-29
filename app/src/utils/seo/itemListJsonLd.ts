import { NO_PROMO_CATEGORIES } from "@/utils/catalog/categories";
import type { InitialProductList } from "@/utils/catalog/filters";
import {
  calculeteAmountWithDiscount,
  effectiveDiscount
} from "@/utils/helpers/calculeteAmountWithDiscount";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { isInStock } from "@/utils/helpers/stock";
import { buildAlternates } from "@/utils/seo/alternates";
import { getProductPath } from "@/utils/seo/productPath";

interface ListedProduct {
  name?: string;
  price?: number | string | null;
  discount?: number | string | null;
  numberOf?: number | string | null;
  category?: { data?: { attributes?: { name?: string } } | null } | null;
  previewImage?: { data?: { attributes?: { url?: string } } | null };
}

const listedProduct = (locale: string, product: unknown) => {
  const attributes = (product as { attributes?: ListedProduct } | null)
    ?.attributes;
  const category = attributes?.category?.data?.attributes?.name;
  if ((NO_PROMO_CATEGORIES as readonly string[]).includes(category as string))
    return null;
  const path = getProductPath(
    attributes as Parameters<typeof getProductPath>[0]
  );
  const image = attributes?.previewImage?.data?.attributes?.url;
  const price = calculeteAmountWithDiscount(
    Number(attributes?.price ?? NaN),
    effectiveDiscount(attributes)
  );
  if (!path || !attributes?.name || !image || !(price > 0)) return null;
  const url = buildAlternates(locale, path).canonical;
  return {
    "@type": "Product",
    name: attributes.name,
    url,
    image: replaceS3WithCDN(image),
    offers: {
      "@type": "Offer",
      priceCurrency: "UAH",
      price,
      availability: isInStock(attributes.numberOf)
        ? "https://schema.org/InStock"
        : "https://schema.org/OutOfStock",
      itemCondition: "https://schema.org/NewCondition",
      url
    }
  };
};

export const productItemListJsonLd = (
  locale: string,
  list: InitialProductList | null | undefined
) => {
  const items = (list?.products ?? [])
    .map((product) => listedProduct(locale, product))
    .filter((item) => item !== null);
  if (!list || !items.length) return undefined;
  const { page, pageSize } = list.pagination;
  const offset = Math.max(0, (page - 1) * pageSize);
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    numberOfItems: items.length,
    itemListElement: items.map((item, index) => ({
      "@type": "ListItem",
      position: offset + index + 1,
      item
    }))
  };
};

type CityCard = { attributes?: Parameters<typeof getProductPath>[0] };

export const cityItemListJsonLd = (
  locale: string,
  products: readonly unknown[]
) => {
  const urls: string[] = [];
  for (const product of products) {
    const path = getProductPath((product as CityCard | null)?.attributes);
    if (path) urls.push(buildAlternates(locale, path).canonical);
  }
  if (!urls.length) return undefined;
  return {
    "@context": "https://schema.org",
    "@type": "ItemList",
    numberOfItems: urls.length,
    itemListElement: urls.map((url, index) => ({
      "@type": "ListItem",
      position: index + 1,
      url
    }))
  };
};
