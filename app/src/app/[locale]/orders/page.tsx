import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { OrdersPage } from "@/componets/pages/OrdersPage";
import { NextIntlClientProvider } from "next-intl";
import {
  getMessages,
  getTranslations,
  unstable_setRequestLocale
} from "next-intl/server";
import { notFound } from "next/navigation";

import { ORDER_MESSAGE_PATHS, pickClientMessages } from "@/lib/clientMessages";
import { accountEnabled, orderPortalEnabled } from "@/lib/strapi";
import type { Locale } from "@/utils/helpers/requireLocale";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";

export const dynamic = "force-dynamic";
type Props = { params: Promise<{ locale: Locale }> };

export async function generateMetadata({ params }: Props) {
  const { locale } = await params;
  const t = await getTranslations({ locale, namespace: "Breadcrumb" });
  return { title: t("orders"), robots: { index: false, follow: true } };
}

export default async function Orders({ params }: Props) {
  if (!orderPortalEnabled()) notFound();
  const { locale } = await params;
  unstable_setRequestLocale(locale);
  const messages = pickClientMessages(
    await getMessages({ locale }),
    ORDER_MESSAGE_PATHS
  );
  return (
    <>
      <Breadcrumb {...await getBreadcrumbProps(locale, [{ slug: "orders" }])} />
      <NextIntlClientProvider messages={messages}>
        <OrdersPage accountEnabled={accountEnabled()} />
      </NextIntlClientProvider>
    </>
  );
}
