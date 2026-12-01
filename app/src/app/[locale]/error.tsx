"use client";

import { ErrorPage } from "@/componets/pages/ErrorPage";
import { useLocale, useTranslations } from "next-intl";

export default function Error() {
  const locale = useLocale();
  const t = useTranslations("ErrorPage");
  return (
    <ErrorPage
      title={t("error")}
      homeLabel={t("home")}
      homeHref={`/${locale}`}
    />
  );
}
