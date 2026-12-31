import { BottomNav } from "@/componets/molecules/BottomNav";
import { CatalogPanel } from "@/componets/molecules/Catalog";
import { Modals } from "@/componets/molecules/Modals";
import { SearchSheet } from "@/componets/molecules/SearchSheet";
import { SidebarPanel } from "@/componets/molecules/Sidebar";
import { AgeGate } from "@/componets/organisms/AgeGate";
import { AnalyticSetup } from "@/componets/organisms/AnalyticSetup";
import { RootFooter } from "@/componets/templates/RootFooter";
import { RootHeader } from "@/componets/templates/RootHeader";
import { RootMain } from "@/componets/templates/RootMain";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";
import { getTranslations, unstable_setRequestLocale } from "next-intl/server";
import NextTopLoader from "nextjs-toploader";
import { ReactNode } from "react";
import { Toaster } from "react-hot-toast";

import { MenuOpenProvider } from "@/hooks/useMenuOpen";
import { INTERACTION_SCRIPT } from "@/lib/analyticsStartup";
import { categoryLogos } from "@/lib/categoryLogos";
import { CategoryLogosProvider } from "@/lib/categoryLogosContext";
import { ApolloWrapper } from "@/lib/client";
import { pickClientMessages } from "@/lib/clientMessages";
import { LIST_VIEW_SCRIPT } from "@/lib/listView";
import { accountEnabled, orderPortalEnabled } from "@/lib/strapi";
import { getLocale } from "@/utils/helpers";
import { locales } from "@/utils/navigation";
import { SITE_NAME, SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";

export default async function RootLayout(
  props: Readonly<{
    children: ReactNode;
    params: Promise<{ locale: string }>;
  }>
) {
  const params = (await props.params) as { locale: "uk" | "ru" };
  const { children } = props;
  const locale = getLocale(params);
  unstable_setRequestLocale(locale);
  const [messages, logos] = await Promise.all([getMessages(), categoryLogos()]);
  const isCloseBanner = true;

  return (
    <html lang={locale} suppressHydrationWarning>
      <AnalyticSetup locale={locale} />
      <body data-age-gate="">
        <AgeGate locale={locale} />
        <script dangerouslySetInnerHTML={{ __html: INTERACTION_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: LIST_VIEW_SCRIPT }} />
        <NextTopLoader
          showSpinner={false}
          height={5}
          color={isCloseBanner ? "#F57906" : "#000"}
        />
        <NextIntlClientProvider messages={pickClientMessages(messages)}>
          <ApolloWrapper>
            <div className="w-full flex flex-col relative min-h-[100dvh]">
              <CategoryLogosProvider logos={logos}>
                <MenuOpenProvider>
                  <RootHeader isCloseBanner={isCloseBanner} />
                  <RootMain>{children}</RootMain>
                  <CatalogPanel />
                  <SidebarPanel
                    isCloseBanner={isCloseBanner}
                    account={accountEnabled()}
                    orders={orderPortalEnabled()}
                  />
                </MenuOpenProvider>
              </CategoryLogosProvider>
              <RootFooter params={params} />
              <BottomNav />
              <SearchSheet />
              <Modals account={accountEnabled() && orderPortalEnabled()} />
              <Toaster />
            </div>
          </ApolloWrapper>
        </NextIntlClientProvider>
        <SpeedInsights />
      </body>
    </html>
  );
}

export async function generateMetadata(props: {
  params: Promise<{ locale: "uk" | "ru" }>;
}) {
  const params = await props.params;
  const locale = locales.includes(params.locale) ? params.locale : "uk";
  const t = await getTranslations({ locale, namespace: "Metadata" });
  return {
    title: t("title"),
    description: t("description"),
    openGraph: {
      title: t("title"),
      description: t("description"),
      siteName: SITE_NAME,
      images: SITE_OPEN_GRAPH_IMAGES,
      type: "website",
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}
