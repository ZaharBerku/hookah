import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { HomePage } from "@/componets/pages/HomePage";
import { GET_ALL_PRODUCTS_QUERY } from "@/query/schema";
import { unstable_setRequestLocale } from "next-intl/server";
import { notFound } from "next/navigation";

import { getQuery } from "@/lib/server";
import { getLocale } from "@/utils/helpers";
import { buildAlternates } from "@/utils/seo/alternates";

export const dynamic = "force-static";
export const revalidate = 300;
export const dynamicParams = false;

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
  const locale = getLocale(params);
  unstable_setRequestLocale(locale);

  const { loading, error, data } = await getQuery({
    params,
    query: GET_ALL_PRODUCTS_QUERY,
    variables: {
      limit: 15,
      discountLimit: 1
    }
  });

  if (error) {
    notFound();
  }

  return (
    <>
      <HomePage loading={loading} data={data} />
      <SectionFAQ nameTranslations={"Home.Main"} params={params} />
    </>
  );
}
