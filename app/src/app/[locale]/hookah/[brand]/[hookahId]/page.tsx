import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { CompanionProducts } from "@/componets/organisms/CompanionProducts";
import { CompatibleParts } from "@/componets/organisms/CompatibleParts";
import { HookahProductPage } from "@/componets/pages/HookahProductPage";
import { GET_HOOKAH_PRODUCT_BY_COMPOSITE_ID_QUERY } from "@/query/hookah";
import { unstable_setRequestLocale } from "next-intl/server";

import { catalogNotFound, confirmCatalogRender } from "@/lib/catalogRead";
import { loadCompatibleParts } from "@/lib/compatibleParts";
import { getProductMetaText } from "@/lib/productMeta";
import { loadProductReviews, reviewsEnabled, withReviews } from "@/lib/reviews";
import { getCachedQuery, productReadSettings } from "@/lib/server";
import { getLocale } from "@/utils/helpers";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { withDescriptionHtml } from "@/utils/markdown";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { SITE_NAME } from "@/utils/seo/openGraph";
import { productOwnDescription } from "@/utils/seo/productDescription";
import { buildProductJsonLd } from "@/utils/seo/productJsonLd";
import { getProductPath } from "@/utils/seo/productPath";

export const dynamic = "force-static";
export const revalidate = false;
export const maxDuration = 45;
export const generateStaticParams = () => [];

export default async function HookahProduct(props: {
  params: Promise<{ locale: "uk" | "ru"; hookahId: string }>;
}) {
  const params = await props.params;
  const locale = getLocale(params);
  unstable_setRequestLocale(locale);

  const { loading, data } = await getCachedQuery({
    params,
    query: GET_HOOKAH_PRODUCT_BY_COMPOSITE_ID_QUERY,
    variables: {
      compositeId: params.hookahId
    },
    ...productReadSettings(getLocale(params), params.hookahId)
  });

  const product = data?.products?.data?.[0]?.attributes;
  const path = getProductPath(product);
  if (path?.[0] !== "hookah") {
    return catalogNotFound(`${getLocale(params)}:${params.hookahId}`);
  }
  const imageUrl = replaceS3WithCDN(
    product.previewImage?.data?.attributes?.url
  );
  const brandName = product.brand?.data?.attributes?.name;
  const [, slugBrand, id] = path;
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
    brandSlug: slugBrand,
    url: productUrl,
    reviews
  });

  const compatibleIds = loadCompatibleParts(product.compositeId, locale, {
    onPage: true
  }).then((parts) => parts.map((part) => part.compositeId));
  await confirmCatalogRender();
  return (
    <>
      <Head structuredData={jsonLd} productOffer={jsonLd.offers} />
      <Breadcrumb
        {...await getBreadcrumbProps(getLocale(params), [
          { slug: "hookah" },
          { slug: slugBrand, name: brandName },
          { slug: id, name: product.name }
        ])}
      />
      <HookahProductPage
        compatibleParts={
          <>
            <CompatibleParts
              compositeId={product.compositeId}
              locale={locale}
            />
            <CompanionProducts
              compositeId={product.compositeId}
              locale={locale}
              exclude={compatibleIds}
            />
          </>
        }
        data={withReviews(
          withDescriptionHtml(data.products.data?.at(0), locale),
          reviews
        )}
        loading={loading}
      />
    </>
  );
}

export async function generateMetadata(props: {
  params: Promise<{ locale: "uk" | "ru"; hookahId: string }>;
}) {
  const params = await props.params;
  const locale = getLocale(params);
  const { data } = await getCachedQuery({
    params,
    query: GET_HOOKAH_PRODUCT_BY_COMPOSITE_ID_QUERY,
    variables: {
      compositeId: params.hookahId
    },
    ...productReadSettings(getLocale(params), params.hookahId)
  });
  const product = data?.products?.data?.[0]?.attributes;
  const path = getProductPath(product);
  if (path?.[0] !== "hookah") {
    return catalogNotFound(`${getLocale(params)}:${params.hookahId}`);
  }
  const image = replaceS3WithCDN(product.previewImage?.data?.attributes?.url);
  const alternates = buildAlternates(locale, path);
  const { title, description } = await getProductMetaText(
    locale,
    product,
    path
  );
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
              type: "image/png",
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
