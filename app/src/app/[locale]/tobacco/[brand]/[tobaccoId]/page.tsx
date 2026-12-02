import { Head } from "@/componets/molecules/Head";
import { TobaccoProductPage } from "@/componets/pages/TobaccoProductPage";
import {
  GET_TOBACCO_PRODUCT_BY_COMPOSITE_ID_QUERY,
  GET_TOBACCO_WEIGHT_VARIANTS_QUERY
} from "@/query/tobacco";
import { getTranslations, unstable_setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";

import { getCachedQuery } from "@/lib/server";
import { loadTobaccoWeights } from "@/utils/catalog/tobaccoWeight";
import { getLocale, isInStock } from "@/utils/helpers";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { withDescriptionHtml } from "@/utils/markdown";
import { buildAlternates } from "@/utils/seo/alternates";
import { productMetaDescription } from "@/utils/seo/productDescription";
import { getProductPath } from "@/utils/seo/productPath";

export const dynamic = "force-static";
export const revalidate = false;
export const generateStaticParams = () => [];

export default async function TobaccoProduct({
  params
}: {
  params: { locale: "uk" | "ru"; tobaccoId: string };
}) {
  const locale = getLocale(params);
  unstable_setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: "Breadcrumb" });
  const tMetadata = await getTranslations({
    locale,
    namespace: "Tobacco.Product.Metadata"
  });

  const { loading, data } = await getCachedQuery({
    params,
    query: GET_TOBACCO_PRODUCT_BY_COMPOSITE_ID_QUERY,
    variables: {
      compositeId: params.tobaccoId
    }
  });

  const product = data?.products?.data?.[0]?.attributes;
  const path = getProductPath(product);
  if (path?.[0] !== "tobacco") notFound();
  const imageUrl = replaceS3WithCDN(
    product.previewImage?.data?.attributes?.url
  );
  const brandName = product.brand?.data?.attributes?.name;
  const [, slugBrand] = path;
  const productUrl = `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/${path.join("/")}`;
  const { weight, options: weightOptions } = await loadTobaccoWeights({
    productOdId: product.productOdId,
    compositeId: product.compositeId,
    fetchVariants: async (productOdId) =>
      (
        await getCachedQuery({
          params,
          query: GET_TOBACCO_WEIGHT_VARIANTS_QUERY,
          variables: { productOdId }
        })
      ).data
  });
  const additionalInfo = product?.details?.map(({ key, value }: any) => ({
    "@type": "PropertyValue",
    name: key,
    value: value
  }));
  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Product",
    name: tMetadata("title", { name: product.name }),
    description: productMetaDescription(
      product,
      tMetadata("description", { name: product.name })
    ),
    image: imageUrl,
    sku: params.tobaccoId,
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
      url: productUrl,
      hasMerchantReturnPolicy: {
        "@type": "MerchantReturnPolicy",
        returnPolicyCategory: "https://schema.org/Refund"
      },
      shippingDetails: {
        "@type": "OfferShippingDetails",
        shippingRate: {
          "@type": "MonetaryAmount",
          value: product.price || "0.00",
          currency: "UAH"
        },
        shippingDestination: {
          "@type": "DefinedRegion",
          addressCountry: "UA"
        }
      },
      eligibleQuantity: {
        "@type": "QuantitativeValue",
        value: isInStock(product.numberOf) ? product.numberOf : 1
      },
      deliveryTime: {
        "@type": "ShippingDeliveryTime",
        handlingTime: {
          "@type": "QuantitativeValue",
          value: 1,
          unitCode: "Day"
        },
        transitTime: {
          "@type": "QuantitativeValue",
          value: 1,
          unitCode: "Day"
        }
      }
    },
    additionalProperty: additionalInfo
  };

  const breadcrumbsJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: "Головна",
        item: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}`
      },
      {
        "@type": "ListItem",
        position: 2,
        name: t("tobacco"),
        item: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/tobacco`
      },
      {
        "@type": "ListItem",
        position: 3,
        name: brandName,
        item: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/tobacco/${slugBrand}`
      },
      {
        "@type": "ListItem",
        position: 4,
        name: product.name,
        item: productUrl
      }
    ]
  };

  return (
    <>
      <Head structuredData={jsonLd} breadcrumbsJsonLd={breadcrumbsJsonLd} />
      <TobaccoProductPage
        loading={loading}
        data={withDescriptionHtml(data.products.data?.at(0))}
        weightOptions={weightOptions}
      />
    </>
  );
}

export async function generateMetadata({
  params
}: {
  params: { locale: "uk" | "ru"; tobaccoId: string };
}) {
  const locale = getLocale(params);
  const { data } = await getCachedQuery({
    params,
    query: GET_TOBACCO_PRODUCT_BY_COMPOSITE_ID_QUERY,
    variables: {
      compositeId: params.tobaccoId
    }
  });
  const product = data?.products?.data?.[0]?.attributes;
  const path = getProductPath(product);
  if (path?.[0] !== "tobacco") notFound();
  const image = replaceS3WithCDN(product.previewImage?.data?.attributes?.url);
  const t = await getTranslations({
    locale,
    namespace: "Tobacco.Product.Metadata"
  });

  return {
    title: t("title", { name: product.name }),
    description: productMetaDescription(
      product,
      t("description", { name: product.name })
    ),
    alternates: buildAlternates(locale, path.join("/")),
    openGraph: {
      title: t("title", { name: product.name }),
      description: productMetaDescription(
        product,
        t("description", { name: product.name })
      ),
      siteName: t("title", { name: product.name }),
      images: image
        ? [
            {
              url: image,
              type: "image/png",
              width: 200,
              height: 200,
              secureUrl: image
            }
          ]
        : [],
      type: "website",
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/${path.join("/")}`,
      locale: locale === "uk" ? "uk_UA" : "ru_RU"
    }
  };
}
