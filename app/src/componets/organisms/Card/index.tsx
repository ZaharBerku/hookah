"use client";

import { useTranslations } from "next-intl";
import { memo } from "react";

import { hasCardPodLine, podCardLine } from "@/utils/catalog/podSpecs";
import { cardRating } from "@/utils/catalog/reviews";
import { getCardPackWeight } from "@/utils/catalog/tobaccoWeight";
import { isInStock, saveScrollTarget } from "@/utils/helpers";
import { effectiveDiscount } from "@/utils/helpers/calculeteAmountWithDiscount";
import { imageAlt } from "@/utils/helpers/imageAlt";
import { PRODUCT_IMAGE_PLACEHOLDER } from "@/utils/helpers/productImage";
import { Link } from "@/utils/navigation";
import { getProductHref } from "@/utils/seo/productPath";

import { CardBody, type CardHeading } from "./CardBody";
import { CardFooter } from "./CardFooter";
import { CardHeader } from "./CardHeader";
import { DisabledCape } from "./DisabledCape";

export type CardType = {
  id: string;
  image: {
    src: string;
    alt: string;
  };
  name: string;
  likes: number;
  price: number;
  discount: number;
  colors: string[];
};

export interface CardProps {
  card: any;
  showImage?: boolean;
  imageLoading?: "eager" | "lazy";
  initiallyLoaded?: boolean;
  imageFetchPriority?: "high";
  inProductList?: boolean;
  imageSizes?: string;
  heading?: CardHeading;
}

const PodLine = ({ attributes }: { attributes: unknown }) => {
  const units = useTranslations("Product.Units");
  return podCardLine(attributes, {
    mah: units("mah"),
    w: units("w"),
    ml: units("ml"),
    ohm: units("ohm")
  });
};

const Card = memo<CardProps>(
  ({
    card,
    showImage = true,
    imageLoading,
    initiallyLoaded,
    imageFetchPriority,
    inProductList,
    imageSizes,
    heading
  }) => {
    const { id, attributes } = card;
    const { name, price, previewImage, compositeId, numberOf } = attributes;
    const discount = effectiveDiscount(attributes);
    const preview = previewImage?.data?.attributes;
    const src = preview?.url || PRODUCT_IMAGE_PLACEHOLDER;
    const href = getProductHref(attributes);
    const bodyClassName =
      "max-w-49 flex-1 md:max-w-74 cursor-pointer flex flex-col justify-center items-center w-full h-full gap-2 md:gap-4 relative view-large:max-w-none view-list:max-w-none view-list:col-start-1 view-list:row-start-1 view-list:col-span-2 view-list:row-span-2 view-list:grid view-list:grid-cols-subgrid view-list:grid-rows-subgrid view-list:gap-x-3 view-list:gap-y-2";

    const body = (
      <>
        {!isInStock(numberOf) && <DisabledCape />}
        <CardHeader
          image={{
            src,
            alt: imageAlt(preview?.alternativeText, name)
          }}
          cmsImage={preview?.url ? preview : { url: src }}
          showImage={showImage}
          imageLoading={imageLoading}
          initiallyLoaded={initiallyLoaded}
          fetchPriority={imageFetchPriority}
          followListView={inProductList}
          sizes={imageSizes}
        />
        <CardBody
          price={price}
          name={name}
          discount={discount}
          weight={getCardPackWeight(attributes)}
          rating={cardRating(attributes)}
          heading={heading}
          line={
            hasCardPodLine(attributes) ? (
              <PodLine attributes={attributes} />
            ) : undefined
          }
        />
      </>
    );

    return (
      <article className="max-w-49 select-none flex-1 md:max-w-74 cursor-pointer flex flex-col justify-center items-center w-full h-full gap-2 md:gap-4 relative view-large:max-w-none view-list:max-w-none view-list:grid view-list:grid-cols-[6rem_1fr] view-list:items-center view-list:gap-x-3 view-list:gap-y-2">
        {href ? (
          <Link
            prefetch={false}
            onClick={() => saveScrollTarget(compositeId)}
            className={bodyClassName}
            href={href}
          >
            {body}
          </Link>
        ) : (
          <div className={bodyClassName}>{body}</div>
        )}

        <CardFooter card={attributes} id={id} odId={attributes.odId} />
      </article>
    );
  }
);

Card.displayName = "Card";

export default Card;
