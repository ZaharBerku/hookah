import { articleFaqPlainText } from "@/utils/articleFaqText";
import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import type {
  Article,
  ArticleFaq,
  ArticleLocale
} from "@/utils/types/query/article";

import { articleAlternates } from "./articleAlternates";
import { SITE_URL, STORE_ID, STORE_NAME } from "./jsonLd";
import { SITE_OPEN_GRAPH_IMAGE_URL } from "./openGraph";

const STORE = {
  "@type": "OnlineStore",
  "@id": STORE_ID,
  name: STORE_NAME,
  url: `${SITE_URL}/uk`
};

export const articleModifiedAt = ({
  publishedOn,
  updatedAt
}: Pick<Article, "publishedOn" | "updatedAt">) =>
  updatedAt.slice(0, 10) < publishedOn.slice(0, 10) ? publishedOn : updatedAt;

export const articleJsonLd = (locale: ArticleLocale, article: Article) => {
  const { canonical } = articleAlternates(
    locale,
    article.slug,
    article.localizations
  );
  const cover = article.cover?.data?.attributes.url;

  return {
    "@context": "https://schema.org",
    "@type": "BlogPosting",
    headline: article.title,
    description: article.metaDescription,
    image: cover ? replaceS3WithCDN(cover) : SITE_OPEN_GRAPH_IMAGE_URL,
    datePublished: article.publishedOn,
    dateModified: articleModifiedAt(article),
    inLanguage: locale,
    mainEntityOfPage: canonical,
    author: STORE,
    publisher: STORE
  };
};

export const articleFaqJsonLd = (faq: ArticleFaq[], locale: ArticleLocale) =>
  faq.length
    ? {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: faq.map(({ question, answer }) => ({
          "@type": "Question",
          name: question,
          acceptedAnswer: {
            "@type": "Answer",
            text: articleFaqPlainText(answer, locale)
          }
        }))
      }
    : null;
