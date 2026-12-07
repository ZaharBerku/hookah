import { faqPlainText } from "@/utils/faqText";

export const faqPageJsonLd = (faq: unknown): Record<string, unknown> | null =>
  Array.isArray(faq) && faq.length
    ? {
        "@context": "https://schema.org",
        "@type": "FAQPage",
        mainEntity: faq.map(
          ({ title, subtitle }: { title: string; subtitle: string }) => ({
            "@type": "Question",
            name: title,
            acceptedAnswer: {
              "@type": "Answer",
              text: faqPlainText(subtitle)
            }
          })
        )
      }
    : null;
