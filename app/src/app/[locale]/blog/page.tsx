import { BlogPage, getBlogPageMetadata } from "@/componets/pages/BlogPage";
import { unstable_setRequestLocale } from "next-intl/server";

import { requireLocale } from "@/utils/helpers/requireLocale";

export const dynamic = "force-static";
export const revalidate = false;
export const maxDuration = 45;
export const generateStaticParams = () => [];

type PageProps = { params: { locale: string } };

export default function Blog({ params }: PageProps) {
  const locale = requireLocale(params.locale);
  unstable_setRequestLocale(locale);

  return <BlogPage locale={locale} />;
}

export async function generateMetadata({ params }: PageProps) {
  return getBlogPageMetadata(requireLocale(params.locale));
}
