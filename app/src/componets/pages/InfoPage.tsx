import { PageBreadcrumbs } from "@/componets/molecules/PageBreadcrumbs";
import { getTranslations } from "next-intl/server";
import { ReactNode } from "react";

import { type Locale, requireLocale } from "@/utils/helpers/requireLocale";
import { buildAlternates } from "@/utils/seo/alternates";
import { INFO_PAGES, InfoPagePath } from "@/utils/seo/infoPages";
import { SITE_OPEN_GRAPH_IMAGES } from "@/utils/seo/openGraph";

export const requireInfoLocale = requireLocale;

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

  return (
    <>
      <PageBreadcrumbs
        label={a11y("breadcrumb")}
        items={[
          { name: breadcrumb("home"), path: `/${locale}` },
          { name: title, path: `/${locale}/${path}` }
        ]}
      />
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
