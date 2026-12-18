import type { ProductReview, ProductReviews } from "@/utils/catalog/reviews";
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
  reviews?: ProductReviews | null;
}

const RATING_SCALE = { bestRating: 5, worstRating: 1 };

const kyivDateFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Europe/Kyiv",
  year: "numeric",
  month: "2-digit",
  day: "2-digit"
});

const kyivDate = (iso: string) => {
  const time = new Date(iso);
  return Number.isNaN(time.getTime()) ? undefined : kyivDateFormat.format(time);
};

const reviewJsonLd = (review: ProductReview) => ({
  "@type": "Review",
  author: {
    "@type": "Person",
    name: `${review.firstName} ${review.lastName}`
  },
  datePublished: kyivDate(review.createdAt),
  reviewRating: {
    "@type": "Rating",
    ratingValue: review.rating,
    ...RATING_SCALE
  },
  ...(review.text?.trim() && { reviewBody: review.text })
});

const reviewsJsonLd = (reviews?: ProductReviews | null) =>
  reviews &&
  reviews.total > 0 &&
  typeof reviews.average === "number" &&
  reviews.reviews.length > 0
    ? {
        aggregateRating: {
          "@type": "AggregateRating",
          ratingValue: reviews.average,
          reviewCount: reviews.total,
          ...RATING_SCALE
        },
        review: reviews.reviews.map(reviewJsonLd)
      }
    : {};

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
  returnable = true,
  reviews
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
    })),
    ...reviewsJsonLd(reviews)
  };
}
