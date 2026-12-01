import { ErrorPage } from "@/componets/pages/ErrorPage";
import { getLocale, getTranslations } from "next-intl/server";

export default async function NotFound() {
  const locale = await getLocale();
  const t = await getTranslations({ locale, namespace: "ErrorPage" });
  return (
    <ErrorPage
      title={t("notFound")}
      homeLabel={t("home")}
      homeHref={`/${locale}`}
    />
  );
}
