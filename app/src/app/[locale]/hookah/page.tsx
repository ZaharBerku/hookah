import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { Head } from "@/componets/molecules/Head";
import { LandingChips } from "@/componets/molecules/LandingChips";
import { SectionArticles } from "@/componets/organisms/SectionArticles";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import {
  SectionText,
  type TextSection
} from "@/componets/organisms/SectionText";
import { ProductsPage } from "@/componets/pages/ProductsPage";
import { GET_ALL_BRANDS_QUERY } from "@/query/brand";
import { getTranslations } from "next-intl/server";

import type { ChipGroup } from "@/lib/bongNav";
import { categoryMetadataText } from "@/lib/categoryPrice";
import { listPageText } from "@/lib/listPageText";
import {
  type ListSearchParams,
  canonicalListPage,
  getInitialProductList
} from "@/lib/productList";
import { getCachedQuery } from "@/lib/server";
import {
  HOOKAH_LANDINGS,
  HOOKAH_LANDING_GROUPS
} from "@/utils/catalog/hookahLandings";
import { faqPlainText } from "@/utils/faqText";
import { getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { Category } from "@/utils/types";

export const dynamic = "force-dynamic";
export const maxDuration = 45;

type HookahTranslator = Awaited<ReturnType<typeof getTranslations<"Hookah">>>;

const landingChipGroups = (
  locale: "uk" | "ru",
  t: HookahTranslator
): ChipGroup[] => {
  const names = t.raw("Landings") as Record<string, { name?: string }>;
  return HOOKAH_LANDING_GROUPS.flatMap((group) => {
    const items = HOOKAH_LANDINGS.flatMap(({ slug, group: own }) => {
      const name = names?.[slug]?.name;
      return own === group && name
        ? [{ slug, name, href: `/${locale}/hookah/${slug}` }]
        : [];
    });
    return items.length
      ? [{ group, label: t(`LandingGroups.${group}`), items }]
      : [];
  });
};

export default async function Hookah({
  params,
  searchParams
}: {
  params: { locale: "uk" | "ru" };
  searchParams: ListSearchParams;
}) {
  const t = await getTranslations({
    locale: getLocale(params),
    namespace: "Hookah"
  });
  const locale = getLocale(params);
  const tFAQ = await getTranslations({ locale, namespace: "Hookah.Main" });

  const [{ data, loading }, initialList] = await Promise.all([
    getCachedQuery({
      params,
      query: GET_ALL_BRANDS_QUERY,
      variables: {
        category: Category.HOOKAH
      }
    }),
    getInitialProductList({
      locale: params.locale,
      searchParams,
      category: Category.HOOKAH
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

  return (
    <>
      <Head structuredData={faqSchema} />
      <Breadcrumb
        {...await getBreadcrumbProps(getLocale(params), [{ slug: "hookah" }])}
      />
      <ProductsPage
        initialList={initialList}
        loading={loading}
        label={t("title")}
        list={data.brands.data}
        category={Category.HOOKAH}
        beforeList={
          <LandingChips
            label={t("landingsLabel")}
            groups={landingChipGroups(locale, t)}
          />
        }
      />
      <SectionArticles locale={locale} category={Category.HOOKAH} />
      <SectionText
        sections={tFAQ.raw("sections") as TextSection[]}
        locale={locale}
      />
      <SectionFAQ nameTranslations={"Hookah.Main"} params={params} />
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
  const t = await getTranslations({ locale, namespace: "Hookah.Metadata" });
  const { title, description } = await listPageText(
    locale,
    searchParams,
    await categoryMetadataText(Category.HOOKAH, t)
  );
  return {
    title,
    description,
    alternates: buildAlternates(
      locale,
      `hookah`,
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
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}/hookah`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
