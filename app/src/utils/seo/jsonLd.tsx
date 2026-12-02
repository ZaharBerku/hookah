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

export const organizationJsonLd = (
  name = "Hookah Store",
  description?: string
) => ({
  "@type": "Organization",
  name,
  ...(description === undefined ? {} : { description }),
  url: `${SITE_URL}/uk`,
  logo: "https://strapi-hookah-images.s3.us-east-1.amazonaws.com/logo_b8a1bc1da6.png",
  sameAs: [
    "https://www.instagram.com/hookahstore.ua/?igsh=MW5yNTFjM29hang4dw%3D%3D"
  ],
  contactPoint: {
    "@type": "ContactPoint",
    telephone: "+38 (063) 616-5809",
    contactType: "customer service",
    areaServed: "UA"
  }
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
    ...organizationJsonLd(name, description)
  },
  {
    "@context": "https://schema.org",
    "@type": "WebSite",
    name: "Hookah Store",
    url: `${SITE_URL}/${locale}`,
    inLanguage: locale
  }
];
