import { BongTypeTiles } from "@/componets/molecules/BongTypeTiles";
import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { getTranslations } from "next-intl/server";

import { bongTypeTiles } from "@/lib/bongNav";
import { bongTotalsOrEmpty } from "@/lib/bongTotals";
import { categoryMetadataText } from "@/lib/categoryPrice";
import { listPageHeading, listPageText } from "@/lib/listPageText";
import { listingFilterMissing } from "@/lib/listingFilter";
import { getListingRobots } from "@/lib/listingRobots";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { faqPageJsonLd } from "@/utils/seo/faqJsonLd";
import { SITE_NAME } from "@/utils/seo/openGraph";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

export default async function Bong({
  params,
  searchParams
}: {
  params: { locale: "uk" | "ru" };
  searchParams: ListSearchParams;
}) {
  const locale = getLocale(params);
  const t = await getTranslations({ locale, namespace: "Bong" });

  const [totals, initialList, filterMissing] = await Promise.all([
    bongTotalsOrEmpty(locale, searchParams),
    getInitialProductList({
      locale: params.locale,
      searchParams,
      category: Category.BONG
    }),
    listingFilterMissing({ locale, page: "/bong", searchParams })
  ]);

  return (
    <>
      <Head structuredData={faqPageJsonLd(t.raw("Main.faq")) ?? undefined} />
      <Breadcrumb {...await getBreadcrumbProps(locale, [{ slug: "bong" }])} />
      <ProductsPage
        initialList={initialList}
        label={await listPageHeading(locale, searchParams, t("title"))}
        list={null}
        category={Category.BONG}
        filterMissing={filterMissing}
        beforeList={
          <BongTypeTiles
            label={t("typesLabel")}
            tiles={await bongTypeTiles(locale, totals)}
          />
        }
      />
      <SectionFAQ nameTranslations={"Bong.Main"} params={params} />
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
  const t = await getTranslations({ locale, namespace: "Bong.Metadata" });
  const { title, description } = await listPageText(
    locale,
    searchParams,
    await categoryMetadataText(Category.BONG, t)
  );
  return {
    title,
    description,
    robots: await getListingRobots({
      locale,
      searchParams,
      category: Category.BONG
    }),
    alternates: buildAlternates(
      locale,
      `bong`,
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
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/bong`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
