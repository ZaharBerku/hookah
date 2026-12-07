import { merchantReturnPolicyJsonLd } from "./storePolicies";

const SITE_URL = "https://hookahstore.com.ua";

export const serializeJsonLd = (data: unknown) =>
  JSON.stringify(data).replace(/</g, "\\u003c");

export const JsonLd = ({ data }: { data?: object | null }) =>
  data ? (
    <script
      type="application/ld+json"
      dangerouslySetInnerHTML={{ __html: serializeJsonLd(data) }}
    />
  ) : null;

const PHONE = "+380636165809";
const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"];

export const organizationJsonLd = (
  name = "Hookah Store",
  description?: string,
  locale = "uk"
) => ({
  "@type": "OnlineStore",
  name,
  ...(description === undefined ? {} : { description }),
  url: `${SITE_URL}/uk`,
  logo: "https://strapi-hookah-images.s3.us-east-1.amazonaws.com/logo_b8a1bc1da6.png",
  telephone: PHONE,
  areaServed: "UA",
  sameAs: ["https://www.instagram.com/hookahstore.ua/"],
  contactPoint: {
    "@type": "ContactPoint",
    telephone: PHONE,
    contactType: "customer service",
    areaServed: "UA",
    hoursAvailable: {
      "@type": "OpeningHoursSpecification",
      dayOfWeek: WEEKDAYS.map((day) => `https://schema.org/${day}`)
    }
  },
  hasMerchantReturnPolicy: merchantReturnPolicyJsonLd(locale)
});

export const siteJsonLd = ({
  locale,
  name,
  description
}: {
  locale: "uk" | "ru";
  name: string;
  description: string;
}) => [
  {
    "@context": "https://schema.org",
    ...organizationJsonLd(name, description, locale)
  },
  {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "Hookah Store",
    url: `${SITE_URL}/${locale}`,
    inLanguage: locale
  }
];
