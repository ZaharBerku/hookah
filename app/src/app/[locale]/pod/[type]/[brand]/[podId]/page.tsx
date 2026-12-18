import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { CompatibleParts } from "@/componets/organisms/CompatibleParts";
import { AccessoryProductPage } from "@/componets/pages/AccessoryProductPage";
import { GET_POD_PRODUCT_BY_COMPOSITE_ID_QUERY } from "@/query/podProduct";
import { getTranslations, unstable_setRequestLocale } from "next-intl/server";

import { catalogNotFound, confirmCatalogRender } from "@/lib/catalogRead";
import { loadProductReviews, reviewsEnabled, withReviews } from "@/lib/reviews";
import { getCachedQuery, productReadSettings } from "@/lib/server";
import { podSpecRows, withSpecRows } from "@/utils/catalog/podSpecs";
import { checkImageFormat, getLocale } from "@/utils/helpers";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { withDescriptionHtml } from "@/utils/markdown";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { SITE_NAME } from "@/utils/seo/openGraph";
import {
  markdownSummary,
  plainTextSummary,
  productOwnDescription
} from "@/utils/seo/productDescription";
import { buildProductJsonLd } from "@/utils/seo/productJsonLd";
import { getProductPath } from "@/utils/seo/productPath";

type ProductParams = { locale: "uk" | "ru"; podId: string };

async function getPodProduct(params: ProductParams) {
  unstable_setRequestLocale(getLocale(params));
  const { loading, data } = await getCachedQuery({
    params,
    query: GET_POD_PRODUCT_BY_COMPOSITE_ID_QUERY,
    variables: {
      compositeId: params.podId
    },
    ...productReadSettings(getLocale(params), params.podId)
  });

  const entry = data?.products?.data?.at(0);
  const path = getProductPath(entry?.attributes);
  if (path?.[0] !== "pod") {
    return catalogNotFound(`${getLocale(params)}:${params.podId}`);
  }

  return { entry, loading, path };
}

export const dynamic = "force-static";
export const revalidate = false;
export const maxDuration = 45;
export const generateStaticParams = () => [];

export default async function PodProduct(props: {
  params: Promise<ProductParams>;
}) {
  const params = await props.params;
  const { entry, loading, path } = await getPodProduct(params);
  const locale = getLocale(params);
  const [, type, brand, id] = path;
  const tPod = await getTranslations({ locale, namespace: "Pod" });
  const tProduct = await getTranslations({ locale, namespace: "Product" });
  const product = withSpecRows(
    entry.attributes,
    podSpecRows(
      entry.attributes.currentProduct?.pod?.data?.attributes,
      { specs: tPod.raw("Specs"), units: tProduct.raw("Units") },
      locale
    )
  );
  const imageUrl = replaceS3WithCDN(
    product.previewImage?.data?.attributes?.url
  );
  const brandName = product.brand?.data?.attributes?.name;
  const productUrl = buildAlternates(locale, path).canonical;
  const reviews = reviewsEnabled(product.category?.data?.attributes?.name)
    ? await loadProductReviews(locale, product.compositeId, product.odId)
    : null;
  const jsonLd = buildProductJsonLd({
    product,
    locale,
    name: product.name,
    description: productOwnDescription(product),
    image: imageUrl,
    brandName,
    brandSlug: brand,
    url: productUrl,
    reviews
  });

  await confirmCatalogRender();
  return (
    <>
      <Head structuredData={jsonLd} productOffer={jsonLd.offers} />
      <Breadcrumb
        {...await getBreadcrumbProps(locale, [
          { slug: "pod" },
          { slug: type },
          { slug: brand, name: brandName },
          { slug: id, name: product.name }
        ])}
      />
      <AccessoryProductPage
        compatibleParts={
          <CompatibleParts compositeId={product.compositeId} locale={locale} />
        }
        loading={loading}
        data={withReviews(
          withDescriptionHtml({ ...entry, attributes: product }, locale),
          reviews
        )}
        category="pod"
      />
    </>
  );
}

export async function generateMetadata(props: {
  params: Promise<ProductParams>;
}) {
  const params = await props.params;
  const locale = getLocale(params);
  const { entry, path } = await getPodProduct(params);
  const product = entry.attributes;
  const image = replaceS3WithCDN(product.previewImage?.data?.attributes?.url);
  const alternates = buildAlternates(locale, path);
  const t = await getTranslations({
    locale,
    namespace: "Pod.Product.Metadata"
  });
  const title = t("title", { name: product.name });
  const description =
    markdownSummary(product.descriptionMarkdown) ||
    plainTextSummary(product.descriptions) ||
    t("description", { name: product.name });
  await confirmCatalogRender();
  return {
    title,
    description,
    alternates,
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      images: image
        ? [
            {
              url: image,
              type: checkImageFormat(image),
              width: 200,
              height: 200,
              secureUrl: image
            }
          ]
        : [],
      url: alternates.canonical,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
