import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { CompanionProducts } from "@/componets/organisms/CompanionProducts";
import { TobaccoProductPage } from "@/componets/pages/TobaccoProductPage";
import { GET_TOBACCO_PRODUCT_BY_COMPOSITE_ID_QUERY } from "@/query/tobacco";
import { getTranslations, unstable_setRequestLocale } from "next-intl/server";

import { loadTobaccoBrandProducts } from "@/lib/catalogProducts";
import {
  addPageTags,
  catalogNotFound,
  confirmCatalogRender,
  groupPageTag,
  markCatalogDegraded
} from "@/lib/catalogRead";
import { getCachedQuery, productReadSettings } from "@/lib/server";
import { withPackWeightVariant } from "@/utils/catalog/packWeightVariant";
import { loadTobaccoWeights } from "@/utils/catalog/tobaccoWeight";
import { getLocale } from "@/utils/helpers";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { withDescriptionHtml } from "@/utils/markdown";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { SITE_NAME } from "@/utils/seo/openGraph";
import { productMetaDescription } from "@/utils/seo/productDescription";
import { buildProductJsonLd } from "@/utils/seo/productJsonLd";
import { getProductPath } from "@/utils/seo/productPath";

export const dynamic = "force-static";
export const revalidate = false;
export const maxDuration = 45;
export const generateStaticParams = () => [];

export default async function TobaccoProduct({
  params
}: {
  params: { locale: "uk" | "ru"; tobaccoId: string };
}) {
  const locale = getLocale(params);
  unstable_setRequestLocale(locale);
  const tMetadata = await getTranslations({
    locale,
    namespace: "Tobacco.Product.Metadata"
  });

  const { loading, data } = await getCachedQuery({
    params,
    query: GET_TOBACCO_PRODUCT_BY_COMPOSITE_ID_QUERY,
    variables: {
      compositeId: params.tobaccoId
    },
    ...productReadSettings(getLocale(params), params.tobaccoId)
  });

  const product = data?.products?.data?.[0]?.attributes;
  const path = getProductPath(product);
  if (path?.[0] !== "tobacco") {
    return catalogNotFound(`${getLocale(params)}:${params.tobaccoId}`);
  }
  const imageUrl = replaceS3WithCDN(
    product.previewImage?.data?.attributes?.url
  );
  const brandName = product.brand?.data?.attributes?.name;
  const [, slugBrand, id] = path;
  const productUrl = buildAlternates(locale, path).canonical;
  const { weight, options: weightOptions } = await loadTobaccoWeights({
    brand: slugBrand,
    compositeId: product.compositeId,
    fetchVariants: (brand, signal) =>
      loadTobaccoBrandProducts(locale, brand, signal),
    onUnavailable: markCatalogDegraded
  });
  // The weight options come from the brand's tobacco products, so their publications replace this page.
  addPageTags([groupPageTag(`tobacco:${slugBrand}`)]);
  const jsonLd = buildProductJsonLd({
    product,
    locale,
    name: product.name,
    description: productMetaDescription(
      product,
      tMetadata("description", { name: product.name })
    ),
    image: imageUrl,
    brandName,
    brandSlug: slugBrand,
    url: productUrl,
    weight
  });

  await confirmCatalogRender();
  return (
    <>
      <Head structuredData={jsonLd} productOffer={jsonLd.offers} />
      <Breadcrumb
        {...await getBreadcrumbProps(getLocale(params), [
          { slug: "tobacco" },
          { slug: slugBrand, name: brandName },
          { slug: id, name: product.name }
        ])}
      />
      <TobaccoProductPage
        compatibleParts={
          <CompanionProducts
            compositeId={product.compositeId}
            locale={locale}
          />
        }
        loading={loading}
        data={withPackWeightVariant(
          withDescriptionHtml(data.products.data?.at(0), locale),
          weight
        )}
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
    },
    ...productReadSettings(getLocale(params), params.tobaccoId)
  });
  const product = data?.products?.data?.[0]?.attributes;
  const path = getProductPath(product);
  if (path?.[0] !== "tobacco") {
    return catalogNotFound(`${getLocale(params)}:${params.tobaccoId}`);
  }
  const image = replaceS3WithCDN(product.previewImage?.data?.attributes?.url);
  const alternates = buildAlternates(locale, path);
  const t = await getTranslations({
    locale,
    namespace: "Tobacco.Product.Metadata"
  });

  await confirmCatalogRender();
  return {
    title: t("title", { name: product.name }),
    description: productMetaDescription(
      product,
      t("description", { name: product.name })
    ),
    alternates,
    openGraph: {
      title: t("title", { name: product.name }),
      description: productMetaDescription(
        product,
        t("description", { name: product.name })
      ),
      siteName: SITE_NAME,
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
      url: alternates.canonical,
      locale: locale === "uk" ? "uk_UA" : "ru_RU"
    }
  };
}
