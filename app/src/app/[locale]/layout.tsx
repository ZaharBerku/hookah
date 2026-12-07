import { BottomNav } from "@/componets/molecules/BottomNav";
import { Modals } from "@/componets/molecules/Modals";
import { SearchSheet } from "@/componets/molecules/SearchSheet";
import { AgeGate } from "@/componets/organisms/AgeGate";
import { AnalyticSetup } from "@/componets/organisms/AnalyticSetup";
import { RootFooter } from "@/componets/templates/RootFooter";
import { RootHeader } from "@/componets/templates/RootHeader";
import { RootMain } from "@/componets/templates/RootMain";
import { NextUIProvider } from "@nextui-org/system";
import { SpeedInsights } from "@vercel/speed-insights/next";
import { NextIntlClientProvider } from "next-intl";
import { getMessages } from "next-intl/server";
import { getTranslations, unstable_setRequestLocale } from "next-intl/server";
import NextTopLoader from "nextjs-toploader";
import { ReactNode } from "react";
import { Toaster } from "react-hot-toast";

import { ApolloWrapper } from "@/lib/client";
import { pickClientMessages } from "@/lib/clientMessages";
import { LIST_VIEW_SCRIPT } from "@/lib/listView";
import { getLocale } from "@/utils/helpers";
import { locales } from "@/utils/navigation";
import { JsonLd, siteJsonLd } from "@/utils/seo/jsonLd";
import { SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";

export default async function RootLayout({
  children,
  params
}: Readonly<{
  children: ReactNode;
  params: { locale: "uk" | "ru" };
}>) {
  const locale = getLocale(params);
  unstable_setRequestLocale(locale);
  const messages = await getMessages();
  const t = await getTranslations({ locale, namespace: "Metadata" });
  const isCloseBanner = true;

  return (
    <html lang={locale} suppressHydrationWarning>
      <AnalyticSetup locale={locale} />
      <body data-age-gate="">
        <AgeGate locale={locale} />
        <script dangerouslySetInnerHTML={{ __html: LIST_VIEW_SCRIPT }} />
        {siteJsonLd({
          locale,
          name: t("title"),
          description: t("description")
        }).map((data) => (
          <JsonLd key={data["@type"]} data={data} />
        ))}
        <NextTopLoader
          showSpinner={false}
          height={5}
          color={isCloseBanner ? "#F57906" : "#000"}
        />
        <NextIntlClientProvider messages={pickClientMessages(messages)}>
          <ApolloWrapper>
            <NextUIProvider className="w-full flex flex-col relative min-h-[100dvh]">
              <RootHeader isCloseBanner={isCloseBanner} />
              <RootMain>{children}</RootMain>
              <RootFooter params={params} />
              <BottomNav />
              <SearchSheet />
              <Modals />
              <Toaster />
            </NextUIProvider>
          </ApolloWrapper>
        </NextIntlClientProvider>
        <SpeedInsights />
      </body>
    </html>
  );
}

export async function generateMetadata({
  params
}: {
  params: { locale: "uk" | "ru" };
}) {
  const locale = locales.includes(params.locale) ? params.locale : "uk";
  const t = await getTranslations({ locale, namespace: "Metadata" });
  return {
    title: t("title"),
    description: t("description"),
    openGraph: {
      title: t("title"),
      description: t("description"),
      siteName: t("title"),
      images: SITE_OPEN_GRAPH_IMAGES,
      type: "website",
      url: `${process.env.NEXT_PUBLIC_BASE_URL}/${locale}`,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}

export const generateStaticParams = () => {
  return [{ locale: "uk" }, { locale: "ru" }];
};
