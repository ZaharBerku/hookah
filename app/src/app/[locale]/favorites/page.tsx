import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { FavoritesPage } from "@/componets/pages/FavoritesPage";
import { getTranslations } from "next-intl/server";

import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";

export const dynamic = "force-dynamic";

export const metadata = { robots: { index: false, follow: false } };

export default async function Favorites({
  params
}: {
  params: { locale: "uk" | "ru" };
}) {
  const t = await getTranslations({
    locale: params.locale,
    namespace: "FavoritesPage"
  });
  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(params.locale, [{ slug: "favorites" }])}
      />
      <FavoritesPage
        title={t("title")}
        emptyMessage={t("empty")}
        errorMessage={t("unavailable")}
        catalogLabel={t("toHome")}
      />
    </>
  );
}
