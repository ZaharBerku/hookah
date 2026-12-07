import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import type {
  Article,
  ArticleFaq,
  ArticleLocale
} from "@/utils/types/query/article";

import { articleAlternates } from "./articleAlternates";
import { organizationJsonLd } from "./jsonLd";
import { SITE_OPEN_GRAPH_IMAGES } from "./openGraph";

export const articleJsonLd = (locale: ArticleLocale, article: Article) => {
  const { canonical } = articleAlternates(
    locale,
    article.slug,
    article.localizations
  );
  const organization = organizationJsonLd(undefined, undefined, locale);
  const cover = article.cover?.data?.attributes.url;

  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: article.title,
    description: article.metaDescription,
    image: cover ? replaceS3WithCDN(cover) : SITE_OPEN_GRAPH_IMAGES[1].url,
    datePublished: article.publishedOn,
    dateModified: article.updatedAt,
    inLanguage: locale,
    mainEntityOfPage: canonical,
    author: organization,
    publisher: organization
  };
};

export const articleFaqJsonLd = (faq: ArticleFaq[]) =>
  faq.length
    ? {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: faq.map(({ question, answer }) => ({
          "@type": "Question",
          name: question,
          acceptedAnswer: { "@type": "Answer", text: answer }
        }))
      }
    : null;
