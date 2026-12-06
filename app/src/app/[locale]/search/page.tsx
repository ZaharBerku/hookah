import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { SearchPage } from "@/componets/pages/SearchPage";
import { getTranslations } from "next-intl/server";

import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";

export const dynamic = "force-dynamic";

export const metadata = { robots: { index: false, follow: false } };

export default async function Search({
  searchParams,
  params
}: {
  searchParams: { seach: string };
  params: { locale: "uk" | "ru" };
}) {
  const t = await getTranslations({
    locale: params.locale,
    namespace: "SearchPage"
  });
  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(params.locale, [{ slug: "search" }])}
      />
      <SearchPage
        key={searchParams.seach}
        value={searchParams.seach}
        label={`${t("title")} - ${searchParams.seach}`}
        emptyMessage={t("empty")}
        errorMessage={t("unavailable")}
      />
    </>
  );
}
