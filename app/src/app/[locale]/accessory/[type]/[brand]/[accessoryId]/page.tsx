import { Head } from "@/componets/molecules/Head";
import { AccessoryProductPage } from "@/componets/pages/AccessoryProductPage";
import { GET_ACCESSORY_PRODUCT_BY_COMPOSITE_ID_QUERY } from "@/query/accessory";
import { getTranslations, unstable_setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";

import { getCachedQuery } from "@/lib/server";
import { getLocale } from "@/utils/helpers";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { withDescriptionHtml } from "@/utils/markdown";
import { buildAlternates } from "@/utils/seo/alternates";
import { productMetaDescription } from "@/utils/seo/productDescription";
import { buildProductJsonLd } from "@/utils/seo/productJsonLd";
import { getProductPath } from "@/utils/seo/productPath";

type ProductParams = { locale: "uk" | "ru"; accessoryId: string };

async function getAccessoryProduct(params: ProductParams) {
  unstable_setRequestLocale(getLocale(params));
  const { loading, data } = await getCachedQuery({
    params,
    query: GET_ACCESSORY_PRODUCT_BY_COMPOSITE_ID_QUERY,
    variables: {
      compositeId: params.accessoryId
    }
  });

  const entry = data?.products?.data?.at(0);
  const path = getProductPath(entry?.attributes);
  if (path?.[0] !== "accessory") notFound();

  return { entry, loading, path };
}

export const dynamic = "force-static";
export const revalidate = false;
export const generateStaticParams = () => [];

export default async function AccessoryProduct({
  params
}: {
  params: ProductParams;
}) {
  const { entry, loading, path } = await getAccessoryProduct(params);
  const locale = getLocale(params);
  const t = await getTranslations({ locale, namespace: "Breadcrumb" });
  const tMetadata = await getTranslations({
    locale,
    namespace: "Accessory.Product.Metadata"
  });
  const product = entry.attributes;
  const imageUrl = replaceS3WithCDN(
    product.previewImage?.data?.attributes?.url
  );
  const brandName = product.brand?.data?.attributes?.name;
  const [category, type, brand, id] = path;
  const homeUrl = buildAlternates(locale, "").canonical;
  const categoryUrl = `${homeUrl}/${category}`;
  const typeUrl = `${categoryUrl}/${type}`;
  const brandUrl = `${typeUrl}/${brand}`;
  const productUrl = `${brandUrl}/${id}`;
  const jsonLd = buildProductJsonLd({
    product,
    locale,
    name: tMetadata("title", { name: product.name }),
    description: productMetaDescription(
      product,
      tMetadata("description", { name: product.name })
    ),
    image: imageUrl,
    brandName,
    url: productUrl
  });

  const breadcrumbsJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: t("home"),
        item: homeUrl
      },
      {
        "@type": "ListItem",
        position: 2,
        name: t("accessory"),
        item: categoryUrl
      },
      {
        "@type": "ListItem",
        position: 3,
        name: t(type),
        item: typeUrl
      },
      {
        "@type": "ListItem",
        position: 4,
        name: brandName,
        item: brandUrl
      },
      {
        "@type": "ListItem",
        position: 5,
        name: product.name,
        item: productUrl
      }
    ]
  };

  return (
    <>
      <Head structuredData={jsonLd} breadcrumbsJsonLd={breadcrumbsJsonLd} />
      <AccessoryProductPage
        loading={loading}
        data={withDescriptionHtml(entry)}
      />
    </>
  );
}

export async function generateMetadata({ params }: { params: ProductParams }) {
  const locale = getLocale(params);
  const { entry, path } = await getAccessoryProduct(params);
  const product = entry.attributes;
  const image = replaceS3WithCDN(product.previewImage?.data?.attributes?.url);
  const alternates = buildAlternates(locale, path.join("/"));
  const t = await getTranslations({
    locale,
    namespace: "Accessory.Product.Metadata"
  });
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
      url: alternates.canonical,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
