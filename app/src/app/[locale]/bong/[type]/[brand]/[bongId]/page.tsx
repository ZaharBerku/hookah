import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { CompanionProducts } from "@/componets/organisms/CompanionProducts";
import { CompatibleParts } from "@/componets/organisms/CompatibleParts";
import { AccessoryProductPage } from "@/componets/pages/AccessoryProductPage";
import { GET_ACCESSORY_PRODUCT_BY_COMPOSITE_ID_QUERY } from "@/query/accessory";
import { getTranslations, unstable_setRequestLocale } from "next-intl/server";

import { catalogNotFound, confirmCatalogRender } from "@/lib/catalogRead";
import { loadCompatibleParts } from "@/lib/compatibleParts";
import { getCachedQuery, productReadSettings } from "@/lib/server";
import { checkImageFormat, getLocale } from "@/utils/helpers";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { withDescriptionHtml } from "@/utils/markdown";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { SITE_NAME } from "@/utils/seo/openGraph";
import { productMetaDescription } from "@/utils/seo/productDescription";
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

export default async function BongProduct({
  params
}: {
  params: ProductParams;
}) {
  const { entry, loading, path } = await getBongProduct(params);
  const locale = getLocale(params);
  const tMetadata = await getTranslations({
    locale,
    namespace: "Bong.Product.Metadata"
  });
  const [, type, brand, id] = path;
  const product = entry.attributes;
  const imageUrl = replaceS3WithCDN(
    product.previewImage?.data?.attributes?.url
  );
  const brandName = product.brand?.data?.attributes?.name;
  const productUrl = buildAlternates(locale, path).canonical;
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
    brandSlug: brand,
    url: productUrl
  });

  const compatibleIds = loadCompatibleParts(product.compositeId, locale, {
    onPage: true
  }).then((parts) => parts.map((part) => part.compositeId));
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
        data={withDescriptionHtml(entry, locale)}
        category="bong"
      />
    </>
  );
}

export async function generateMetadata({ params }: { params: ProductParams }) {
  const locale = getLocale(params);
  const { entry, path } = await getBongProduct(params);
  const product = entry.attributes;
  const image = replaceS3WithCDN(product.previewImage?.data?.attributes?.url);
  const alternates = buildAlternates(locale, path);
  const t = await getTranslations({
    locale,
    namespace: "Bong.Product.Metadata"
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
