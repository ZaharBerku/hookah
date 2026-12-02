import { getTranslations } from "next-intl/server";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ReactNode } from "react";

import { locales } from "@/utils/navigation";
import { buildAlternates } from "@/utils/seo/alternates";
import { INFO_PAGES, InfoPagePath } from "@/utils/seo/infoPages";
import { JsonLd } from "@/utils/seo/jsonLd";
import { SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";

type Locale = (typeof locales)[number];

export function requireInfoLocale(rawLocale: string): Locale {
  const locale = locales.find(
    (supportedLocale) => supportedLocale === rawLocale
  );
  if (!locale) notFound();
  return locale;
}

interface InfoPageProps {
  locale: Locale;
  path: InfoPagePath;
}

interface InfoSection {
  title: string;
  paragraphs?: string[];
  items?: string[];
}

export async function getInfoPageMetadata({ locale, path }: InfoPageProps) {
  const t = await getTranslations({
    locale,
    namespace: `Pages.${INFO_PAGES[path]}`
  });
  const title = t("metaTitle");
  const description = t("metaDescription");
  const alternates = buildAlternates(locale, path);

  return {
    title,
    description,
    alternates,
    openGraph: {
      title,
      description,
      siteName: "Hookah Store",
      images: SITE_OPEN_GRAPH_IMAGES,
      type: "website" as const,
      url: alternates.canonical,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}

const inlineLinks = {
  phone: (chunks: ReactNode) => (
    <a href="tel:+380636165809" className="text-primary-text underline">
      {chunks}
    </a>
  ),
  instagram: (chunks: ReactNode) => (
    <a
      href="https://www.instagram.com/hookahstore.ua/"
      className="text-primary-text underline"
    >
      {chunks}
    </a>
  )
};

export async function InfoPage({ locale, path }: InfoPageProps) {
  const [t, breadcrumb, a11y] = await Promise.all([
    getTranslations({ locale, namespace: `Pages.${INFO_PAGES[path]}` }),
    getTranslations({ locale, namespace: "Breadcrumb" }),
    getTranslations({ locale, namespace: "A11y" })
  ]);
  const title = t("title");
  const sections: InfoSection[] = t.raw("sections");
  const breadcrumbs = {
    "@context": "https://schema.org",
    "@type": "BreadcrumbList",
    itemListElement: [
      {
        "@type": "ListItem",
        position: 1,
        name: breadcrumb("home"),
        item: buildAlternates(locale, "").canonical
      },
      {
        "@type": "ListItem",
        position: 2,
        name: title,
        item: buildAlternates(locale, path).canonical
      }
    ]
  };

  return (
    <>
      <JsonLd data={breadcrumbs} />
      <nav aria-label={a11y("breadcrumb")} className="mb-6 md:mb-10">
        <ol className="flex flex-wrap items-center gap-2 text-sm text-muted">
          <li>
            <Link
              href={`/${locale}`}
              className="hover:text-primary-text underline"
            >
              {breadcrumb("home")}
            </Link>
          </li>
          <li aria-current="page" className="flex gap-2">
            <span aria-hidden="true">/</span>
            {title}
          </li>
        </ol>
      </nav>
      <article className="max-w-3xl space-y-8">
        <h1 className="text-3xl font-bold">{title}</h1>
        {sections.map((section, index) => (
          <section key={index} className="space-y-3">
            <h2 className="text-xl md:text-2xl font-bold">{section.title}</h2>
            {section.paragraphs?.map((_, paragraph) => (
              <p key={paragraph} className="leading-relaxed">
                {t.rich(
                  `sections.${index}.paragraphs.${paragraph}`,
                  inlineLinks
                )}
              </p>
            ))}
            {section.items?.length ? (
              <ul className="list-disc pl-6 space-y-2 leading-relaxed">
                {section.items.map((item) => (
                  <li key={item}>{item}</li>
                ))}
              </ul>
            ) : null}
          </section>
        ))}
      </article>
    </>
  );
}
