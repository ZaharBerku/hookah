import { isInStock } from "@/utils/helpers/stock";
import { parseOdId } from "@/utils/seo/productRoute";

interface ProductJsonLdInput {
  product: {
    compositeId: string;
    price: number | string;
    numberOf?: number | string | null;
    details?: { key: string; value: unknown }[] | null;
  };
  name: string;
  description: string;
  image?: string;
  brandName?: string;
  url: string;
  weight?: number;
}

export function buildProductJsonLd({
  product,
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
      price: product.price,
      availability: isInStock(product.numberOf)
        ? "https://schema.org/InStock"
        : "https://schema.org/OutOfStock",
      url,
      hasMerchantReturnPolicy: {
        "@type": "MerchantReturnPolicy",
        returnPolicyCategory: "https://schema.org/MerchantReturnNotPermitted",
        applicableCountry: "UA"
      },
      shippingDetails: {
        "@type": "OfferShippingDetails",
        shippingDestination: {
          "@type": "DefinedRegion",
          addressCountry: "UA"
        },
        deliveryTime: {
          "@type": "ShippingDeliveryTime",
          handlingTime: {
            "@type": "QuantitativeValue",
            minValue: 1,
            maxValue: 2,
            unitCode: "DAY"
          }
        }
      }
    },
    additionalProperty: product.details?.map(({ key, value }) => ({
      "@type": "PropertyValue",
      name: key,
      value
    }))
  };
}
