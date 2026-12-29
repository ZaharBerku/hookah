import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { AccountProfilePage } from "@/componets/pages/AccountProfilePage";
import { getTranslations, unstable_setRequestLocale } from "next-intl/server";

import { hasAccountSession } from "@/lib/accountPage";
import type { Locale } from "@/utils/helpers/requireLocale";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";

export const dynamic = "force-dynamic";

type Params = Promise<{ locale: Locale }>;

export async function generateMetadata(props: { params: Params }) {
  const { locale } = await props.params;
  const t = await getTranslations({ locale, namespace: "Breadcrumb" });
  return { title: t("profile"), robots: { index: false, follow: true } };
}

export default async function AccountProfile(props: { params: Params }) {
  const { locale } = await props.params;
  unstable_setRequestLocale(locale);
  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(locale, [
          { slug: "account" },
          { slug: "profile" }
        ])}
      />
      <AccountProfilePage authenticated={await hasAccountSession(locale)} />
    </>
  );
}
