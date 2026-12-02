import { calculeteAmountWithDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";
import { isInStock } from "@/utils/helpers/stock";
import { buildAlternates } from "@/utils/seo/alternates";
import { parseOdId } from "@/utils/seo/productRoute";

interface ProductJsonLdInput {
  product: {
    compositeId: string;
    price: number | string;
    discount?: number | string | null;
    numberOf?: number | string | null;
    details?: { key: string; value: unknown }[] | null;
  };
  locale: "uk" | "ru";
  name: string;
  description: string;
  image?: string;
  brandName?: string;
  url: string;
  weight?: number;
}

export function buildProductJsonLd({
  product,
  locale,
  name,
  description,
  image,
  brandName,
  url,
  weight
}: ProductJsonLdInput) {
  const odId = parseOdId(product.compositeId);

  return {
    "@context": "https://schema.org",
    "@type": "Product",
    name,
    description,
    image,
    sku: odId === undefined ? undefined : String(odId),
    brand: {
      "@type": "Brand",
      name: brandName
    },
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
        Number(product.discount) || 0
      ),
      availability: isInStock(product.numberOf)
        ? "https://schema.org/InStock"
        : "https://schema.org/OutOfStock",
      url,
      hasMerchantReturnPolicy: {
        "@type": "MerchantReturnPolicy",
        returnPolicyCategory: "https://schema.org/MerchantReturnNotPermitted",
        applicableCountry: "UA",
        merchantReturnLink: buildAlternates(locale, "returns").canonical
      }
    },
    additionalProperty: product.details?.map(({ key, value }) => ({
      "@type": "PropertyValue",
      name: key,
      value
    }))
  };
}
