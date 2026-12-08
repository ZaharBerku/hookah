import { FC } from "react";

import { JsonLd } from "@/utils/seo/jsonLd";

interface HeadProps {
  structuredData?: object;
  productOffer?: { price: number; priceCurrency: string };
}

// Next.js metadata rejects og:type "product"; React hoists these tags into <head>.
const ProductOpenGraph = ({
  offer
}: {
  offer: NonNullable<HeadProps["productOffer"]>;
}) => (
  <>
    <meta property="og:type" content="product" />
    <meta property="product:price:amount" content={String(offer.price)} />
    <meta property="product:price:currency" content={offer.priceCurrency} />
  </>
);

const HeadComponent: FC<HeadProps> = ({ structuredData, productOffer }) => (
  <>
    <JsonLd data={structuredData} />
    {productOffer && <ProductOpenGraph offer={productOffer} />}
  </>
);

export { HeadComponent as Head };
