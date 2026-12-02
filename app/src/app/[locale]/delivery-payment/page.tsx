import {
  InfoPage,
  getInfoPageMetadata,
  requireInfoLocale
} from "@/componets/pages/InfoPage";
import { unstable_setRequestLocale } from "next-intl/server";

export const dynamic = "force-static";
export const revalidate = false;
export const generateStaticParams = () => [];

type PageProps = { params: { locale: string } };

export default function DeliveryPayment({ params }: PageProps) {
  const locale = requireInfoLocale(params.locale);
  unstable_setRequestLocale(locale);

  return <InfoPage locale={locale} path="delivery-payment" />;
}

export async function generateMetadata({ params }: PageProps) {
  return getInfoPageMetadata({
    locale: requireInfoLocale(params.locale),
    path: "delivery-payment"
  });
}
