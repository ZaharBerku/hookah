import { InfoPage, getInfoPageMetadata } from "@/componets/pages/InfoPage";
import { unstable_setRequestLocale } from "next-intl/server";

import { getLocale } from "@/utils/helpers";

export const dynamic = "force-static";
export const revalidate = false;
export const generateStaticParams = () => [];

type PageProps = { params: { locale: "uk" | "ru" } };

export default function DeliveryPayment({ params }: PageProps) {
  const locale = getLocale(params);
  unstable_setRequestLocale(locale);

  return <InfoPage locale={locale} path="delivery-payment" />;
}

export async function generateMetadata({ params }: PageProps) {
  return getInfoPageMetadata({
    locale: getLocale(params),
    path: "delivery-payment"
  });
}
