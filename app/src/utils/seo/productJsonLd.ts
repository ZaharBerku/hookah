import { isUnbranded } from "@/utils/catalog/unbranded";
import {
  calculeteAmountWithDiscount,
  effectiveDiscount
} from "@/utils/helpers/calculeteAmountWithDiscount";
import { isInStock } from "@/utils/helpers/stock";
import { parseOdId } from "@/utils/seo/productRoute";
import {
  nonReturnablePolicyJsonLd,
  offerReturnPolicyJsonLd,
  offerShippingDetailsJsonLd
} from "@/utils/seo/storePolicies";

interface ProductJsonLdInput {
  product: {
    compositeId: string;
    price: number | string;
    discount?: number | string | null;
    category?: { data?: { attributes?: { name?: string } } | null } | null;
    numberOf?: number | string | null;
    details?: { key: string; value: unknown }[] | null;
  };
  locale: "uk" | "ru";
  name: string;
  description: string;
  image?: string;
  brandName?: string;
  brandSlug?: string;
  url: string;
  weight?: number;
  returnable?: boolean;
}

export function buildProductJsonLd({
  product,
  locale,
  name,
  description,
  image,
  brandName,
  brandSlug,
  url,
  weight,
  returnable = true
}: ProductJsonLdInput) {
  const odId = parseOdId(product.compositeId);

  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name,
    description,
    image,
    sku: odId === undefined ? undefined : String(odId),
    ...(!isUnbranded(brandSlug) && {
      brand: {
        "@type": "Brand",
        name: brandName
      }
    }),
    ...(weight && {
      weight: {
        "@type": "QuantitativeValue",
        value: weight,
        unitCode: "GRM"
      }
    }),
    offers: {
      "@type": "Offer",
      priceCurrency: "UAH",
      price: calculeteAmountWithDiscount(
        Number(product.price),
        effectiveDiscount(product)
      ),
      availability: isInStock(product.numberOf)
        ? "https://schema.org/InStock"
        : "https://schema.org/OutOfStock",
      itemCondition: "https://schema.org/NewCondition",
      url,
      hasMerchantReturnPolicy: returnable
        ? offerReturnPolicyJsonLd(locale)
        : nonReturnablePolicyJsonLd(),
      shippingDetails: offerShippingDetailsJsonLd()
    },
    additionalProperty: product.details?.map(({ key, value }) => ({
      "@type": "PropertyValue",
      name: key,
      value
    }))
  };
}
