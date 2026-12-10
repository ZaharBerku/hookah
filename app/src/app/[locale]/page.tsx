import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { HomePage } from "@/componets/pages/HomePage";
import { GET_ALL_PRODUCTS_QUERY } from "@/query/schema";
import { getTranslations, unstable_setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";

import { LISTS_PAGE_TAG, confirmCatalogRender } from "@/lib/catalogRead";
import { withLandingCityFaq } from "@/lib/landingCityLinks";
import { getCachedQuery } from "@/lib/server";
import { getLocale } from "@/utils/helpers";
import { locales } from "@/utils/navigation";
import { buildAlternates } from "@/utils/seo/alternates";
import { JsonLd, homeJsonLd } from "@/utils/seo/jsonLd";

export const dynamic = "force-static";
export const revalidate = false;
export const maxDuration = 45;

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
  const tMain = await getTranslations({ locale, namespace: "Home.Main" });
  const faq = await withLandingCityFaq(locale, "hookah", tMain.raw("faq"));
  const tMeta = await getTranslations({ locale, namespace: "Metadata" });

  return (
    <>
      {homeJsonLd({ locale, description: tMeta("description") }).map((data) => (
        <JsonLd key={data["@type"]} data={data} />
      ))}
      <h1 className="sr-only">{t("heading")}</h1>
      <HomePage loading={loading} data={data} />
      <SectionFAQ nameTranslations={"Home.Main"} faq={faq} params={params} />
    </>
  );
}
