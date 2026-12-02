import { FC } from "react";

import { JsonLd } from "@/utils/seo/jsonLd";

interface HeadProps {
  structuredData?: object;
}

const HeadComponent: FC<HeadProps> = ({ structuredData }) => (
  <JsonLd data={structuredData} />
);

export { HeadComponent as Head };
