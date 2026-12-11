import type { InitialProductList } from "@/utils/catalog/filters";
import { calculeteAmountWithDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { isInStock } from "@/utils/helpers/stock";
import { buildAlternates } from "@/utils/seo/alternates";
import { getProductPath } from "@/utils/seo/productPath";

interface ListedProduct {
  name?: string;
  price?: number | string | null;
  discount?: number | string | null;
  numberOf?: number | string | null;
  previewImage?: { data?: { attributes?: { url?: string } } | null };
}

const listedProduct = (locale: string, product: unknown) => {
  const attributes = (product as { attributes?: ListedProduct } | null)
    ?.attributes;
  const path = getProductPath(
    attributes as Parameters<typeof getProductPath>[0]
  );
  const price = Number(attributes?.price ?? NaN);
  if (!path || !attributes?.name || !(price > 0)) return null;
  const url = buildAlternates(locale, path).canonical;
  const image = attributes.previewImage?.data?.attributes?.url;
  return {
    "@type": "Product",
    name: attributes.name,
    url,
    ...(image && { image: replaceS3WithCDN(image) }),
    offers: {
      "@type": "Offer",
      priceCurrency: "UAH",
      price: calculeteAmountWithDiscount(
        price,
        Number(attributes.discount) || 0
      ),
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
