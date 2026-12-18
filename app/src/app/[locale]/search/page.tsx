import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { SearchPage } from "@/componets/pages/SearchPage";
import { getTranslations } from "next-intl/server";

import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";

export const dynamic = "force-dynamic";

export const metadata = { robots: { index: false, follow: true } };

export default async function Search(props: {
  searchParams: Promise<{ search?: string; seach?: string }>;
  params: Promise<{ locale: "uk" | "ru" }>;
}) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const t = await getTranslations({
    locale: params.locale,
    namespace: "SearchPage"
  });
  // Support both 'search' (new) and 'seach' (legacy) parameters
  const query = searchParams.search || searchParams.seach || "";
  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(params.locale, [{ slug: "search" }])}
      />
      <SearchPage
        key={query}
        value={query}
        label={`${t("title")} - ${query}`}
        emptyMessage={t("empty")}
        errorMessage={t("unavailable")}
      />
    </>
  );
}
