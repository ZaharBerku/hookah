import { FC } from "react";

import { JsonLd } from "@/utils/seo/jsonLd";

interface HeadProps {
  structuredData?: object;
  breadcrumbsJsonLd?: object;
}

const HeadComponent: FC<HeadProps> = ({
  structuredData,
  breadcrumbsJsonLd
}) => (
  <>
    <JsonLd data={structuredData} />
    <JsonLd data={breadcrumbsJsonLd} />
  </>
);

export { HeadComponent as Head };
