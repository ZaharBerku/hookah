import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { CompanionProducts } from "@/componets/organisms/CompanionProducts";
import { CompatibleParts } from "@/componets/organisms/CompatibleParts";
import { AccessoryProductPage } from "@/componets/pages/AccessoryProductPage";
import { GET_ACCESSORY_PRODUCT_BY_COMPOSITE_ID_QUERY } from "@/query/accessory";
import {
  getMessages,
  getTranslations,
  unstable_setRequestLocale
} from "next-intl/server";

import { catalogNotFound, confirmCatalogRender } from "@/lib/catalogRead";
import { loadCompatibleParts } from "@/lib/compatibleParts";
import { getCachedQuery, productReadSettings } from "@/lib/server";
import { getListingSubtypeMessages } from "@/utils/catalog/listingType";
import { checkImageFormat, getLocale } from "@/utils/helpers";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { withDescriptionHtml } from "@/utils/markdown";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { SITE_NAME } from "@/utils/seo/openGraph";
import { productMetaDescription } from "@/utils/seo/productDescription";
import { buildProductJsonLd } from "@/utils/seo/productJsonLd";
import { encodePathSegments, getProductPath } from "@/utils/seo/productPath";
import { NON_RETURNABLE_ACCESSORY_TYPES } from "@/utils/seo/storePolicies";

type ProductParams = { locale: "uk" | "ru"; accessoryId: string };

async function getAccessoryProduct(params: ProductParams) {
  unstable_setRequestLocale(getLocale(params));
  const { loading, data } = await getCachedQuery({
    params,
    query: GET_ACCESSORY_PRODUCT_BY_COMPOSITE_ID_QUERY,
    variables: {
      compositeId: params.accessoryId
    },
    ...productReadSettings(getLocale(params), params.accessoryId)
  });

  const entry = data?.products?.data?.at(0);
  const path = getProductPath(entry?.attributes);
  if (path?.[0] !== "accessory") {
    return catalogNotFound(`${getLocale(params)}:${params.accessoryId}`);
  }

  return { entry, loading, path };
}

async function productBreadcrumbs(
  locale: "uk" | "ru",
  path: string[],
  product: any
) {
  const [, type, brand, id] = path;
  const brandName = product.brand?.data?.attributes?.name;
  const subtype = product.subtype?.data?.attributes?.slug;
  const entry =
    typeof subtype === "string"
      ? getListingSubtypeMessages(
          await getMessages({ locale }),
          "Accessory",
          type,
          subtype
        )
      : undefined;
  const productCrumb = { slug: id, name: product.name };
  if (!entry || typeof entry.name !== "string") {
    return getBreadcrumbProps(locale, [
      { slug: "accessory" },
      { slug: type },
      { slug: brand, name: brandName },
      productCrumb
    ]);
  }
  return getBreadcrumbProps(locale, [
    { slug: "accessory" },
    { slug: type },
    { slug: subtype as string, name: entry.name },
    { slug: brand, name: brandName },
    {
      ...productCrumb,
      path: `/${encodePathSegments(path)}`
    }
  ]);
}

export const dynamic = "force-static";
export const revalidate = false;
export const maxDuration = 45;
export const generateStaticParams = () => [];

export default async function AccessoryProduct({
  params
}: {
  params: ProductParams;
}) {
  const { entry, loading, path } = await getAccessoryProduct(params);
  const locale = getLocale(params);
  const tMetadata = await getTranslations({
    locale,
    namespace: "Accessory.Product.Metadata"
  });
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
    brandSlug: path[2],
    url: productUrl,
    returnable: !NON_RETURNABLE_ACCESSORY_TYPES.has(path[1])
  });

  const compatibleIds = loadCompatibleParts(product.compositeId, locale, {
    onPage: true
  }).then((parts) => parts.map((part) => part.compositeId));
  await confirmCatalogRender();
  return (
    <>
      <Head structuredData={jsonLd} productOffer={jsonLd.offers} />
      <Breadcrumb {...await productBreadcrumbs(locale, path, product)} />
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
      />
    </>
  );
}

export async function generateMetadata({ params }: { params: ProductParams }) {
  const locale = getLocale(params);
  const { entry, path } = await getAccessoryProduct(params);
  const product = entry.attributes;
  const image = replaceS3WithCDN(product.previewImage?.data?.attributes?.url);
  const alternates = buildAlternates(locale, path);
  const t = await getTranslations({
    locale,
    namespace: "Accessory.Product.Metadata"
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
