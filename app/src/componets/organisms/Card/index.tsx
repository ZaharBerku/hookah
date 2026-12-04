"use client";

import { memo } from "react";

import { resolveTobaccoWeight } from "@/utils/catalog/tobaccoWeight";
import { isInStock, saveScrollTarget } from "@/utils/helpers";
import { PRODUCT_IMAGE_PLACEHOLDER } from "@/utils/helpers/productImage";
import { Link } from "@/utils/navigation";
import { getProductHref } from "@/utils/seo/productPath";

import { CardBody } from "./CardBody";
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
}

const Card = memo<CardProps>(
  ({
    card,
    showImage = true,
    imageLoading,
    initiallyLoaded,
    imageFetchPriority
  }) => {
    const { id, attributes } = card;
    const { name, price, discount, previewImage, compositeId, numberOf } =
      attributes;
    const { url, alternativeText, formats } =
      previewImage?.data?.attributes ?? {};
    const href = getProductHref(attributes);
    const bodyClassName =
      "max-w-49 flex-1 md:max-w-74 cursor-pointer flex flex-col justify-center items-center w-full h-full gap-2 md:gap-4 relative";

    const body = (
      <>
        {!isInStock(numberOf) && <DisabledCape />}
        <CardHeader
          image={{
            src: url || PRODUCT_IMAGE_PLACEHOLDER,
            alt: alternativeText || name
          }}
          formats={formats}
          showImage={showImage}
          imageLoading={imageLoading}
          initiallyLoaded={initiallyLoaded}
          fetchPriority={imageFetchPriority}
        />
        <CardBody
          price={price}
          name={name}
          discount={discount}
          weight={
            attributes.category?.data?.attributes?.name === "tobacco"
              ? resolveTobaccoWeight(attributes.product)
              : undefined
          }
        />
      </>
    );

    return (
      <article className="max-w-49 select-none flex-1 md:max-w-74 cursor-pointer flex flex-col justify-center items-center w-full h-full gap-2 md:gap-4 relative">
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
