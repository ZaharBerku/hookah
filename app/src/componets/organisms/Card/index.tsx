"use client";

import { memo } from "react";

import { isInStock, saveScrollTarget } from "@/utils/helpers";
import { Link } from "@/utils/navigation";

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
    const {
      name,
      price,
      discount,
      colors,
      category,
      previewImage,
      compositeId,
      numberOf,
      brand,
      type
    } = attributes;
    const {
      data: {
        attributes: { name: categoryName }
      }
    } = category;
    const {
      data: {
        attributes: { url, alternativeText, formats }
      }
    } = previewImage;
    const {
      data: {
        attributes: { slug }
      }
    } = brand;

    return (
      <article className="max-w-49 select-none flex-1 md:max-w-74 cursor-pointer flex flex-col justify-center items-center w-full h-full gap-2 md:gap-4 relative">
        <Link
          onClick={() => saveScrollTarget(compositeId)}
          className="max-w-49 flex-1 md:max-w-74 cursor-pointer flex flex-col justify-center items-center w-full h-full gap-2 md:gap-4 relative"
          href={
            type?.data?.attributes?.slugType
              ? `/${categoryName}/${type?.data?.attributes?.slugType}/${slug}/${compositeId}`
              : `/${categoryName}/${slug}/${compositeId}`
          }
        >
          {!isInStock(numberOf) && <DisabledCape />}
          <CardHeader
            image={{
              src: url,
              alt: alternativeText || "product"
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
            colors={colors}
          />
        </Link>

        <CardFooter card={attributes} id={id} odId={attributes.odId} />
      </article>
    );
  }
);

Card.displayName = "Card";

export default Card;
