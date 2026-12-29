import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { HomePage } from "@/componets/pages/HomePage";
import { GET_ALL_PRODUCTS_QUERY } from "@/query/schema";
import { getTranslations, unstable_setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";

import { PROMO_LIST_PAGE_TAGS, confirmCatalogRender } from "@/lib/catalogRead";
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

export async function generateMetadata(props: {
  params: Promise<{ locale: "uk" | "ru" }>;
}) {
  const params = await props.params;
  return { alternates: buildAlternates(getLocale(params), "") };
}

export default async function HomePageSSG(props: {
  params: Promise<{ locale: "uk" | "ru" }>;
}) {
  const params = await props.params;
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
    pageTags: PROMO_LIST_PAGE_TAGS
  });
  await confirmCatalogRender();
  const tMeta = await getTranslations({ locale, namespace: "Metadata" });

  return (
    <>
      {homeJsonLd({ locale, description: tMeta("description") }).map((data) => (
        <JsonLd key={data["@type"]} data={data} />
      ))}
      <h1 className="sr-only">{t("heading")}</h1>
      <HomePage loading={loading} data={data} />
      <SectionFAQ nameTranslations={"Home.Main"} params={params} />
    </>
  );
}
