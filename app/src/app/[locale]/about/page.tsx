import {
  InfoPage,
  getInfoPageMetadata,
  requireInfoLocale
} from "@/componets/pages/InfoPage";
import { unstable_setRequestLocale } from "next-intl/server";

export const dynamic = "force-static";
export const revalidate = false;
export const generateStaticParams = () => [];

type PageProps = { params: Promise<{ locale: string }> };

export default async function About(props: PageProps) {
  const params = await props.params;
  const locale = requireInfoLocale(params.locale);
  unstable_setRequestLocale(locale);

  return <InfoPage locale={locale} path="about" />;
}

export async function generateMetadata(props: PageProps) {
  const params = await props.params;
  return getInfoPageMetadata({
    locale: requireInfoLocale(params.locale),
    path: "about"
  });
}
