import { SITE_NAME, STORE_EMAIL } from "./openGraph";
import {
  merchantReturnPolicyJsonLd,
  shippingServiceJsonLd
} from "./storePolicies";

export const SITE_URL = "https://hookahstore.com.ua";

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

export const STORE_ID = `${SITE_URL}/#store`;
export const STORE_NAME = SITE_NAME;

const organizationJsonLd = (description: string, locale: string) => ({
  "@type": "OnlineStore",
  "@id": STORE_ID,
  name: STORE_NAME,
  description,
  url: `${SITE_URL}/uk`,
  logo: "https://strapi-hookah-images.s3.us-east-1.amazonaws.com/logo_b8a1bc1da6.png",
  telephone: PHONE,
  email: STORE_EMAIL,
  areaServed: "UA",
  sameAs: ["https://www.instagram.com/hookahstore.ua/"],
  contactPoint: {
    "@type": "ContactPoint",
    telephone: PHONE,
    email: STORE_EMAIL,
    contactType: "customer service",
    areaServed: "UA"
  },
  hasMerchantReturnPolicy: merchantReturnPolicyJsonLd(locale),
  hasShippingService: shippingServiceJsonLd()
});

export const homeJsonLd = ({
  locale,
  description
}: {
  locale: "uk" | "ru";
  description: string;
}) => [
  {
    "@context": "https://schema.org",
    ...organizationJsonLd(description, locale)
  },
  {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: STORE_NAME,
    url: `${SITE_URL}/${locale}`,
    inLanguage: locale
  }
];
