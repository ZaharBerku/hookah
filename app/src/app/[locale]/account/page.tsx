import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { AccountPage } from "@/componets/pages/AccountPage";
import { getTranslations, unstable_setRequestLocale } from "next-intl/server";

import { hasAccountSession } from "@/lib/accountPage";
import { localReturnPath } from "@/lib/accountReturn";
import { orderPortalEnabled } from "@/lib/strapi";
import type { Locale } from "@/utils/helpers/requireLocale";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";

export const dynamic = "force-dynamic";

type Params = Promise<{ locale: Locale }>;

export async function generateMetadata(props: { params: Params }) {
  const { locale } = await props.params;
  const t = await getTranslations({ locale, namespace: "Breadcrumb" });
  return { title: t("account"), robots: { index: false, follow: true } };
}

export default async function Account(props: {
  params: Params;
  searchParams: Promise<{ returnTo?: string | string[] }>;
}) {
  const { locale } = await props.params;
  unstable_setRequestLocale(locale);
  const { returnTo } = await props.searchParams;
  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(locale, [{ slug: "account" }])}
      />
      <AccountPage
        authenticated={await hasAccountSession(locale)}
        historyEnabled={orderPortalEnabled()}
        returnTo={localReturnPath(returnTo)}
      />
    </>
  );
}
