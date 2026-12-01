import { Head } from "@/componets/molecules/Head";
import { SectionFAQ } from "@/componets/organisms/SectionFAQ";
import { HomePage } from "@/componets/pages/HomePage";
import { GET_ALL_PRODUCTS_QUERY } from "@/query/schema";
import { getTranslations, unstable_setRequestLocale } from "next-intl/server";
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
  const t = await getTranslations({ locale, namespace: "Metadata" });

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

  const structuredData = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: t("title"),
    description: t("description"),
    url: "https://hookahstore.com.ua/uk",
    logo: "https://strapi-hookah-images.s3.us-east-1.amazonaws.com/logo_b8a1bc1da6.png",
    sameAs: [
      "https://www.instagram.com/hookahstore.ua/?igsh=MW5yNTFjM29hang4dw%3D%3D"
    ],
    contactPoint: {
      "@type": "ContactPoint",
      telephone: "+38 (063) 616-5809",
      contactType: "customer service",
      areaServed: "UA"
    }
  };

  return (
    <>
      <Head structuredData={structuredData} />
      <HomePage loading={loading} data={data} />
      <SectionFAQ nameTranslations={"Home.Main"} params={params} />
    </>
  );
}
