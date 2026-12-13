import { Image } from "@/componets/atoms/Image";
import { type FC, useState } from "react";

import { useListView } from "@/hooks/useListView";
import type { CmsImage } from "@/utils/helpers/cmsImage";
import { IMAGE_SIZES } from "@/utils/imageSizes";

import type { CardProps, CardType } from "./index";

const CARD_IMAGE_SIZES = {
  grid: IMAGE_SIZES.catalogGrid,
  large: IMAGE_SIZES.catalogLarge,
  list: IMAGE_SIZES.catalogList
};

interface CardHeaderProps
  extends Pick<CardType, "image">,
    Pick<CardProps, "imageLoading" | "initiallyLoaded"> {
  cmsImage: CmsImage;
  showImage: boolean;
  fetchPriority?: CardProps["imageFetchPriority"];
  followListView?: boolean;
  sizes?: string;
}

const CardHeader: FC<CardHeaderProps> = ({
  image,
  cmsImage,
  showImage,
  imageLoading,
  initiallyLoaded = false,
  fetchPriority,
  followListView = false,
  sizes: fixedSizes
}) => {
  const [isLoaded, setIsLoaded] = useState(initiallyLoaded);
  const view = useListView();
  const sizes = fixedSizes ?? CARD_IMAGE_SIZES[followListView ? view : "grid"];

  return (
    <div className="overflow-hidden bg-white relative h-auto aspect-square w-full shadow-4xl rounded-2xl shadow-card-shadow-color view-list:row-span-2 view-list:rounded-xl">
      {(!showImage || !isLoaded) && (
        <div
          aria-hidden="true"
          className="absolute inset-0 animate-pulse bg-light"
        />
      )}
      {showImage ? (
        <Image
          image={cmsImage}
          alt={image.alt}
          sizes={sizes}
          loading={imageLoading}
          fetchPriority={fetchPriority}
          setIsLoaded={setIsLoaded}
          isLoaded={isLoaded}
          fit="contain"
        />
      ) : (
        <>
          <span className="sr-only" role="img" aria-label={image.alt} />
          <noscript aria-hidden="true">
            <Image
              image={cmsImage}
              alt={image.alt}
              sizes={sizes}
              isLoaded
              fit="contain"
            />
          </noscript>
        </>
      )}
    </div>
  );
};

export { CardHeader };
