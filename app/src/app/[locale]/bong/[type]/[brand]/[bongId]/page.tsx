import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { CompanionProducts } from "@/componets/organisms/CompanionProducts";
import { CompatibleParts } from "@/componets/organisms/CompatibleParts";
import { JointFit, JointFitNote } from "@/componets/organisms/JointFit";
import { AccessoryProductPage } from "@/componets/pages/AccessoryProductPage";
import { GET_ACCESSORY_PRODUCT_BY_COMPOSITE_ID_QUERY } from "@/query/accessory";
import { unstable_setRequestLocale } from "next-intl/server";

import { catalogNotFound, confirmCatalogRender } from "@/lib/catalogRead";
import { loadCompatibleParts } from "@/lib/compatibleParts";
import { loadJointSource } from "@/lib/jointFit";
import { getProductMetaText } from "@/lib/productMeta";
import { loadProductReviews, reviewsEnabled, withReviews } from "@/lib/reviews";
import { getCachedQuery, productReadSettings } from "@/lib/server";
import { checkImageFormat, getLocale } from "@/utils/helpers";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { withDescriptionHtml } from "@/utils/markdown";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { SITE_NAME } from "@/utils/seo/openGraph";
import { productOwnDescription } from "@/utils/seo/productDescription";
import { buildProductJsonLd } from "@/utils/seo/productJsonLd";
import { getProductPath } from "@/utils/seo/productPath";

type ProductParams = { locale: "uk" | "ru"; bongId: string };

async function getBongProduct(params: ProductParams) {
  unstable_setRequestLocale(getLocale(params));
  const { loading, data } = await getCachedQuery({
    params,
    query: GET_ACCESSORY_PRODUCT_BY_COMPOSITE_ID_QUERY,
    variables: {
      compositeId: params.bongId
    },
    ...productReadSettings(getLocale(params), params.bongId)
  });

  const entry = data?.products?.data?.at(0);
  const path = getProductPath(entry?.attributes);
  if (path?.[0] !== "bong") {
    return catalogNotFound(`${getLocale(params)}:${params.bongId}`);
  }

  return { entry, loading, path };
}

export const dynamic = "force-static";
export const revalidate = false;
export const maxDuration = 45;
export const generateStaticParams = () => [];

export default async function BongProduct(props: {
  params: Promise<ProductParams>;
}) {
  const params = await props.params;
  const { entry, loading, path } = await getBongProduct(params);
  const locale = getLocale(params);
  const [, type, brand, id] = path;
  const product = entry.attributes;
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

  const compatibleIds = loadCompatibleParts(product.compositeId, locale, {
    onPage: true
  }).then((parts) => parts.map((part) => part.compositeId));
  const jointSource = loadJointSource(product.compositeId, locale);
  await confirmCatalogRender();
  return (
    <>
      <Head structuredData={jsonLd} productOffer={jsonLd.offers} />
      <Breadcrumb
        {...await getBreadcrumbProps(locale, [
          { slug: "bong" },
          { slug: type },
          { slug: brand, name: brandName },
          { slug: id, name: product.name }
        ])}
      />
      <AccessoryProductPage
        overviewNote={<JointFitNote locale={locale} source={jointSource} />}
        compatibleParts={
          <>
            <JointFit
              compositeId={product.compositeId}
              locale={locale}
              source={jointSource}
            />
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
        category="bong"
      />
    </>
  );
}

export async function generateMetadata(props: {
  params: Promise<ProductParams>;
}) {
  const params = await props.params;
  const locale = getLocale(params);
  const { entry, path } = await getBongProduct(params);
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
