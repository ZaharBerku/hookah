import { faqPlainText } from "@/utils/faqText";

type FaqEntry = { title: string; subtitle: string };

const isFaqEntry = (entry: unknown): entry is FaqEntry => {
  const { title, subtitle } = (entry ?? {}) as Partial<FaqEntry>;
  return typeof title === "string" && typeof subtitle === "string";
};

export const faqPageJsonLd = (faq: unknown): Record<string, unknown> | null => {
  const entries = Array.isArray(faq) ? faq.filter(isFaqEntry) : [];
  return entries.length
    ? {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: entries.map(({ title, subtitle }) => ({
          "@type": "Question",
          name: title,
          acceptedAnswer: { "@type": "Answer", text: faqPlainText(subtitle) }
        }))
      }
    : null;
};
