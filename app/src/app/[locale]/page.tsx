import { CityLinksBlock } from "@/componets/molecules/CityLinksBlock";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { HomePage } from "@/componets/pages/HomePage";
import { GET_ALL_PRODUCTS_QUERY } from "@/query/schema";
import { getTranslations, unstable_setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";

import { LISTS_PAGE_TAG, confirmCatalogRender } from "@/lib/catalogRead";
import { landingCityBlock } from "@/lib/landingCityLinks";
import { getCachedQuery } from "@/lib/server";
import { getLocale } from "@/utils/helpers";
import { locales } from "@/utils/navigation";
import { buildAlternates } from "@/utils/seo/alternates";

export const dynamic = "force-static";
export const revalidate = false;

export async function generateStaticParams() {
  return [{ locale: "uk" }, { locale: "ru" }];
}

export async function generateMetadata({
  params
}: {
  params: { locale: "uk" | "ru" };
}) {
  return { alternates: buildAlternates(getLocale(params), "") };
}

export default async function HomePageSSG({
  params
}: {
  params: { locale: "uk" | "ru" };
}) {
  const { locale } = params;
  if (!locales.includes(locale)) notFound();
  unstable_setRequestLocale(locale);
  const t = await getTranslations({ locale, namespace: "Home" });

  const { loading, data } = await getCachedQuery({
    params,
    query: GET_ALL_PRODUCTS_QUERY,
    variables: {
      limit: 15,
      discountLimit: 1
    },
    pageTags: [LISTS_PAGE_TAG]
  });
  await confirmCatalogRender();
  const cityBlock = await landingCityBlock(locale, "hookah");

  return (
    <>
      <h1 className="sr-only">{t("heading")}</h1>
      <HomePage loading={loading} data={data} />
      <CityLinksBlock block={cityBlock} />
      <SectionFAQ nameTranslations={"Home.Main"} params={params} />
    </>
  );
}
