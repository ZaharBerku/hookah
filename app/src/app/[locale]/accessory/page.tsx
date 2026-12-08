import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { SectionArticles } from "@/componets/organisms/SectionArticles";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { getTranslations } from "next-intl/server";

import { categoryMetadataText } from "@/lib/categoryPrice";
import { getPopulatedCategoryTypes } from "@/lib/categoryTypes";
import { listPageText } from "@/lib/listPageText";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { getLocale } from "@/utils/helpers";
import { locales } from "@/utils/navigation";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { SITE_NAME } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

export default async function Accessory({
  params,
  searchParams
}: {
  params: { locale: "uk" | "ru" };
  searchParams: ListSearchParams;
}) {
  const t = await getTranslations({
    locale: getLocale(params),
    namespace: "Accessory"
  });

  const [{ data, loading }, initialList] = await Promise.all([
    getPopulatedCategoryTypes(getLocale(params), Category.ACCESSORY),
    getInitialProductList({
      locale: params.locale,
      searchParams,
      category: Category.ACCESSORY
    })
  ]);

  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(getLocale(params), [
          { slug: "accessory" }
        ])}
      />
      <ProductsPage
        initialList={initialList}
        loading={loading}
        label={t("title")}
        list={data.types.data}
        category={Category.ACCESSORY}
      />
      <SectionArticles
        locale={getLocale(params)}
        category={Category.ACCESSORY}
      />
      <SectionFAQ nameTranslations={"Accessory.Main"} params={params} />
    </>
  );
}

export async function generateMetadata({
  params,
  searchParams
}: {
  params: { locale: "uk" | "ru" };
  searchParams: ListSearchParams;
}) {
  const locale = locales.includes(params.locale) ? params.locale : "uk";
  const t = await getTranslations({ locale, namespace: "Accessory.Metadata" });
  const { title, description } = await listPageText(
    locale,
    searchParams,
    await categoryMetadataText(Category.ACCESSORY, t)
  );
  return {
    title,
    description,
    alternates: buildAlternates(
      locale,
      `accessory`,
      canonicalListPage(searchParams)
    ),
    openGraph: {
      title,
      description,
      siteName: SITE_NAME,
      images: [
        {
          url: "https://strapi-hookah-images.s3.us-east-1.amazonaws.com/logo_b8a1bc1da6.png",
          type: "image/png",
          width: 200,
          height: 200,
          media: "(max-width: 600px)",
          secureUrl:
            "https://strapi-hookah-images.s3.us-east-1.amazonaws.com/logo_b8a1bc1da6.png"
        },
        {
          url: "https://strapi-hookah-images.s3.us-east-1.amazonaws.com/logo_with_full_name_f0d133e35b.png",
          type: "image/png",
          width: 500,
          height: 300,
          media: "(min-width: 601px)",
          secureUrl:
            "https://strapi-hookah-images.s3.us-east-1.amazonaws.com/logo_with_full_name_f0d133e35b.png"
        }
      ],
      type: "website",
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/accessory`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
