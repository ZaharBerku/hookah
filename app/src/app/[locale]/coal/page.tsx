import { Head } from "@/componets/molecules/Head";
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
import { faqPlainText } from "@/utils/faqText";
import { getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";

export default async function Coal({
  params,
  searchParams
}: {
  params: { locale: "uk" | "ru" };
  searchParams: ListSearchParams;
}) {
  const locale = getLocale(params);
  const t = await getTranslations({
    locale,
    namespace: "Coal"
  });
  const tFAQ = await getTranslations({ locale, namespace: "Coal.Main" });
  const tBreadcrumb = await getTranslations({
    locale,
    namespace: "Breadcrumb"
  });

  const [{ data, loading }, initialList] = await Promise.all([
    getCachedQuery({
      params,
      query: GET_TYPES_BY_CATEGORY_QUERY,
      variables: {
        locale,
        category: Category.COAL
      }
    }),
    getInitialProductList({
      locale: params.locale,
      searchParams,
      category: Category.COAL
    })
  ]);

  const mainEntity = tFAQ
    .raw("faq")
    .map(({ title, subtitle }: { title: string; subtitle: string }) => ({
      "@type": "Question",
      name: title,
      acceptedAnswer: {
        "@type": "Answer",
        text: faqPlainText(subtitle)
      }
    }));
  const faqSchema = {
    "@context": "https://schema.org",
    "@type": "FAQPage",
    mainEntity
  };

  const breadcrumbsJsonLd = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: "Головна",
        item: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}`
      },
      {
        "@type": "ListItem",
        position: 2,
        name: tBreadcrumb("coal"),
        item: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/coal`
      }
    ]
  };

  return (
    <>
      <Head structuredData={faqSchema} breadcrumbsJsonLd={breadcrumbsJsonLd} />
      <ProductsPage
        initialList={initialList}
        loading={loading}
        label={t("title")}
        list={data.types.data}
        category={Category.COAL}
      />
      <SectionArticles locale={locale} category={Category.COAL} />
      <SectionFAQ nameTranslations={"Coal.Main"} params={params} />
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
  const locale = getLocale(params);
  const t = await getTranslations({ locale, namespace: "Coal.Metadata" });
  const { title, description } = await listPageText(
    locale,
    searchParams,
    await categoryMetadataText(Category.COAL, t)
  );
  return {
    title,
    description,
    alternates: buildAlternates(
      locale,
      `coal`,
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
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/coal`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
