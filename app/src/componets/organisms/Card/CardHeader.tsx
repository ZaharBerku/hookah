import { Icon } from "@/componets/atoms/Icon";
import { Image } from "@/componets/atoms/Image";
import { type FC, useState } from "react";

import { useListView } from "@/hooks/useListView";
import { MOBILE_SIZES_MEDIA } from "@/utils/breakpoints";
import type { TFormatsObject } from "@/utils/types";

import type { CardProps, CardType } from "./index";

const CARD_IMAGE_SIZES = {
  grid: `${MOBILE_SIZES_MEDIA} 12.375rem, 18.4375rem`,
  large: `${MOBILE_SIZES_MEDIA} 100vw, 18.4375rem`,
  list: `${MOBILE_SIZES_MEDIA} 6rem, 18.4375rem`
};

interface CardHeaderProps
  extends Pick<CardType, "image">,
    Pick<CardProps, "imageLoading" | "initiallyLoaded"> {
  formats: TFormatsObject;
  showImage: boolean;
  fetchPriority?: CardProps["imageFetchPriority"];
  followListView?: boolean;
}

const CardHeader: FC<CardHeaderProps> = ({
  image,
  formats,
  showImage,
  imageLoading,
  initiallyLoaded = false,
  fetchPriority,
  followListView = false
}) => {
  const [isLoaded, setIsLoaded] = useState(initiallyLoaded);
  const view = useListView();
  const sizes = CARD_IMAGE_SIZES[followListView ? view : "grid"];

  return (
    <div className="overflow-hidden bg-white relative h-auto aspect-square w-full shadow-4xl rounded-2xl shadow-card-shadow-color view-list:row-span-2 view-list:rounded-xl">
      {(!showImage || !isLoaded) && (
        <div className="absolute translate-x-1/2 -translate-y-1/2 right-1/2 top-1/2">
          <Icon
            type="SpinnerIcon"
            className="w-24 animate-spin h-24 view-list:w-10 view-list:h-10"
          />
        </div>
      )}
      {showImage ? (
        <Image
          formats={formats}
          fallbackSrc={image.src}
          alt={image.alt}
          sizes={sizes}
          loading={imageLoading}
          fetchPriority={fetchPriority}
          setIsLoaded={setIsLoaded}
          isLoaded={isLoaded}
        />
      ) : (
        <>
          <span className="sr-only" role="img" aria-label={image.alt} />
          <noscript aria-hidden="true">
            <Image
              formats={formats}
              fallbackSrc={image.src}
              alt={image.alt}
              sizes={sizes}
              isLoaded
            />
          </noscript>
        </>
      )}
    </div>
  );
};

export { CardHeader };
