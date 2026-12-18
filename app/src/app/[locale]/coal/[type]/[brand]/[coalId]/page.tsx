import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { CompanionProducts } from "@/componets/organisms/CompanionProducts";
import { CompatibleParts } from "@/componets/organisms/CompatibleParts";
import { TobaccoProductPage } from "@/componets/pages/TobaccoProductPage";
import { GET_TOBACCO_PRODUCT_BY_COMPOSITE_ID_QUERY } from "@/query/tobacco";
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

type ProductParams = { locale: "uk" | "ru"; coalId: string };

async function getCoalProduct(params: ProductParams) {
  unstable_setRequestLocale(getLocale(params));
  const { loading, data } = await getCachedQuery({
    params,
    query: GET_TOBACCO_PRODUCT_BY_COMPOSITE_ID_QUERY,
    variables: {
      compositeId: params.coalId
    },
    ...productReadSettings(getLocale(params), params.coalId)
  });

  const entry = data?.products?.data?.at(0);
  const path = getProductPath(entry?.attributes);
  if (path?.[0] !== "coal") {
    return catalogNotFound(`${getLocale(params)}:${params.coalId}`);
  }

  return { entry, loading, path };
}

export const dynamic = "force-static";
export const revalidate = false;
export const maxDuration = 45;
export const generateStaticParams = () => [];

export default async function CoalProduct(props: {
  params: Promise<ProductParams>;
}) {
  const params = await props.params;
  const { entry, loading, path } = await getCoalProduct(params);
  const locale = getLocale(params);
  const product = entry.attributes;
  const imageUrl = replaceS3WithCDN(
    product.previewImage?.data?.attributes?.url
  );
  const brandName = product.brand?.data?.attributes?.name;
  const [, type, brand, id] = path;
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

  const compatibleIds = loadCompatibleParts(product.compositeId, locale, {
    onPage: true
  }).then((parts) => parts.map((part) => part.compositeId));
  await confirmCatalogRender();
  return (
    <>
      <Head structuredData={jsonLd} productOffer={jsonLd.offers} />
      <Breadcrumb
        {...await getBreadcrumbProps(getLocale(params), [
          { slug: "coal" },
          { slug: type },
          { slug: brand, name: brandName },
          { slug: id, name: product.name }
        ])}
      />
      <TobaccoProductPage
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
        loading={loading}
        data={withReviews(withDescriptionHtml(entry, locale), reviews)}
      />
    </>
  );
}

export async function generateMetadata(props: {
  params: Promise<ProductParams>;
}) {
  const params = await props.params;
  const locale = getLocale(params);
  const { entry, path } = await getCoalProduct(params);
  const product = entry.attributes;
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
