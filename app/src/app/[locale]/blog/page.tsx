import { BlogPage, getBlogPageMetadata } from "@/componets/pages/BlogPage";
import { unstable_setRequestLocale } from "next-intl/server";

import { requireLocale } from "@/utils/helpers/requireLocale";

export const dynamic = "force-static";
export const revalidate = false;
export const maxDuration = 45;
export const generateStaticParams = () => [];

type PageProps = { params: Promise<{ locale: string }> };

export default async function Blog(props: PageProps) {
  const params = await props.params;
  const locale = requireLocale(params.locale);
  unstable_setRequestLocale(locale);

  return <BlogPage locale={locale} />;
}

export async function generateMetadata(props: PageProps) {
  const params = await props.params;
  return getBlogPageMetadata(requireLocale(params.locale));
}
