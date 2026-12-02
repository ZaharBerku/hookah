import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { SectionArticles } from "@/componets/organisms/SectionArticles";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_TYPES_BY_CATEGORY_QUERY } from "@/query/type";
import { getTranslations } from "next-intl/server";

import { categoryMetadataText } from "@/lib/categoryPrice";
import { listPageText } from "@/lib/listPageText";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { getCachedQuery } from "@/lib/server";
import { getLocale } from "@/utils/helpers";
import { locales } from "@/utils/navigation";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";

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
    getCachedQuery({
      params,
      query: GET_TYPES_BY_CATEGORY_QUERY,
      variables: {
        locale: getLocale(params),
        category: Category.ACCESSORY
      }
    }),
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
      siteName: t("title"),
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
