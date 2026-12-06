import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { HookahProductPage } from "@/componets/pages/HookahProductPage";
import { GET_HOOKAH_PRODUCT_BY_COMPOSITE_ID_QUERY } from "@/query/hookah";
import { getTranslations, unstable_setRequestLocale } from "next-intl/server";

import { catalogNotFound, confirmCatalogRender } from "@/lib/catalogRead";
import { getCachedQuery, productReadSettings } from "@/lib/server";
import { getLocale } from "@/utils/helpers";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import { withDescriptionHtml } from "@/utils/markdown";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { productMetaDescription } from "@/utils/seo/productDescription";
import { buildProductJsonLd } from "@/utils/seo/productJsonLd";
import { getProductPath } from "@/utils/seo/productPath";

export const dynamic = "force-static";
export const revalidate = false;
export const maxDuration = 45;
export const generateStaticParams = () => [];

export default async function HookahProduct({
  params
}: {
  params: { locale: "uk" | "ru"; hookahId: string };
}) {
  const locale = getLocale(params);
  unstable_setRequestLocale(locale);
  const tMetadata = await getTranslations({
    locale,
    namespace: "Hookah.Product.Metadata"
  });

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
  const productUrl = `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/${path.join("/")}`;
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
    url: productUrl
  });

  await confirmCatalogRender();
  return (
    <>
      <Head structuredData={jsonLd} />
      <Breadcrumb
        {...await getBreadcrumbProps(getLocale(params), [
          { slug: "hookah" },
          { slug: slugBrand, name: brandName },
          { slug: id, name: product.name }
        ])}
      />
      <HookahProductPage
        data={withDescriptionHtml(data.products.data?.at(0))}
        loading={loading}
      />
    </>
  );
}

export async function generateMetadata({
  params
}: {
  params: { locale: "uk" | "ru"; hookahId: string };
}) {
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
  const t = await getTranslations({
    locale,
    namespace: "Hookah.Product.Metadata"
  });
  await confirmCatalogRender();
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
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
