import { TextLinks } from "@/componets/atoms/TextLinks";
import { Breadcrumb } from "@/componets/molecules/Breadcrumb";
import { getTranslations } from "next-intl/server";
import { Fragment, ReactNode } from "react";

import { type Locale, requireLocale } from "@/utils/helpers/requireLocale";
import { buildAlternates } from "@/utils/seo/alternates";
import { getBreadcrumbProps } from "@/utils/seo/breadcrumbs";
import { INFO_PAGES, InfoPagePath } from "@/utils/seo/infoPages";
import {
  SITE_NAME,
  SITE_OPEN_GRAPH_IMAGES,
  STORE_EMAIL
} from "@/utils/seo/openGraph";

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
      siteName: SITE_NAME,
      images: SITE_OPEN_GRAPH_IMAGES,
      type: "website" as const,
      url: alternates.canonical,
      locale: locale === "uk" ? "uk_UA" : "ru_UA"
    }
  };
}

const LINK_CLASS = "text-primary-text underline";

const inlineLinks = {
  phone: (chunks: ReactNode) => (
    <a href="tel:+380636165809" className={LINK_CLASS}>
      {chunks}
    </a>
  ),
  email: (chunks: ReactNode) => (
    <a href={`mailto:${STORE_EMAIL}`} className={LINK_CLASS}>
      {chunks}
    </a>
  ),
  instagram: (chunks: ReactNode) => (
    <a href="https://www.instagram.com/hookahstore.ua/" className={LINK_CLASS}>
      {chunks}
    </a>
  )
};

const linkText = (node: ReactNode, locale: Locale) =>
  (Array.isArray(node) ? node : [node]).map((part, index) =>
    typeof part === "string" ? (
      <TextLinks
        key={index}
        text={part}
        locale={locale}
        className={LINK_CLASS}
      />
    ) : (
      <Fragment key={index}>{part}</Fragment>
    )
  );

export async function InfoPage({ locale, path }: InfoPageProps) {
  const t = await getTranslations({
    locale,
    namespace: `Pages.${INFO_PAGES[path]}`
  });
  const title = t("title");
  const sections: InfoSection[] = t.raw("sections");

  return (
    <>
      <Breadcrumb
        {...await getBreadcrumbProps(locale, [{ slug: path, name: title }])}
      />
      <article className="max-w-3xl space-y-8">
        <h1 className="text-4xl font-bold">{title}</h1>
        {sections.map((section, index) => (
          <section key={index} className="space-y-3">
            <h2 className="text-xl md:text-2xl font-bold">{section.title}</h2>
            {section.paragraphs?.map((_, paragraph) => (
              <p key={paragraph} className="leading-relaxed">
                {linkText(
                  t.rich(
                    `sections.${index}.paragraphs.${paragraph}`,
                    inlineLinks
                  ),
                  locale
                )}
              </p>
            ))}
            {section.items?.length ? (
              <ul className="list-disc pl-6 space-y-2 leading-relaxed">
                {section.items.map((item) => (
                  <li key={item}>
                    <TextLinks
                      text={item}
                      locale={locale}
                      className={LINK_CLASS}
                    />
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        ))}
      </article>
    </>
  );
}
