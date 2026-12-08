"use client";

import { Icon } from "@/componets/atoms";
import { PaginationButton } from "@/componets/molecules";
import clsx from "clsx";
import useEmblaCarousel from "embla-carousel-react";
import { useTranslations } from "next-intl";
import {
  type CSSProperties,
  type FC,
  type MouseEventHandler,
  type MutableRefObject,
  forwardRef,
  useCallback,
  useEffect,
  useRef,
  useState
} from "react";
import ReactDOM from "react-dom";

import { useImageDimensions } from "@/hooks";
import type { LightboxItem } from "@/lib/lightbox";
import { type CmsImage, cmsImageSources } from "@/utils/helpers/cmsImage";

const MAIN_SIZES = "(max-width: 767px) 100vw, 28rem";
const THUMB_SIZES = "(max-width: 779px) 33vw, 11rem";

const FILL: CSSProperties = {
  position: "absolute",
  height: "100%",
  width: "100%",
  inset: 0,
  color: "transparent"
};

interface GalleryItemProps {
  image: CmsImage;
  alt: string;
  sizes: string;
  priority?: boolean;
  className?: string;
  classNameWrapper?: string;
  isMainItem?: boolean;
  label?: string;
  onClick?: MouseEventHandler<HTMLElement>;
}

interface GalleryProps {
  images: any;
  name?: string;
}

const GalleryItem = forwardRef<HTMLElement, GalleryItemProps>(
  (
    {
      image,
      alt,
      sizes,
      priority,
      className,
      classNameWrapper,
      isMainItem,
      label,
      onClick
    },
    ref
  ) => {
    const [isLoading, setIsLoading] = useState(!priority);
    const imgRef = useRef<HTMLImageElement>(null);
    const Wrapper = onClick ? "button" : "div";
    const sources = cmsImageSources(image);

    if (priority && sources) {
      const first = sources.sources[0];
      (ReactDOM as any).preload?.(sources.src, {
        as: "image",
        imageSrcSet: first?.srcSet ?? sources.srcSet,
        imageSizes: sizes,
        fetchPriority: "high",
        ...(first && { type: first.type })
      });
    }

    useEffect(() => {
      if (imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
        setIsLoading(false);
      }
    }, []);

    return (
      <Wrapper
        ref={ref as any}
        type={onClick ? "button" : undefined}
        aria-label={onClick ? label : undefined}
        onClick={onClick}
        className={clsx(
          "relative flex justify-center items-center border border-gray-300 rounded-3xl focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-primary-text",
          classNameWrapper,
          isMainItem ? "aspect-square" : "aspect-[1/1]"
        )}
      >
        {isLoading && (
          <div
            className={clsx(
              "absolute inset-0 flex justify-center items-center",
              isMainItem ? "py-24" : "py-6"
            )}
          >
            <Icon
              type="SpinnerIcon"
              className={clsx(
                "animate-spin",
                isMainItem ? "w-24 h-24" : "w-20 h-20"
              )}
            />
          </div>
        )}
        <picture className="contents">
          {sources?.sources.map(({ type, srcSet }) => (
            <source key={type} type={type} srcSet={srcSet} sizes={sizes} />
          ))}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={imgRef}
            alt={alt}
            src={sources?.src}
            srcSet={sources?.srcSet}
            sizes={sources?.srcSet ? sizes : undefined}
            loading={priority ? undefined : "lazy"}
            fetchPriority={priority ? "high" : undefined}
            decoding="async"
            style={FILL}
            className={clsx(className, "transition-all", {
              "opacity-0": isLoading,
              "opacity-100": !isLoading
            })}
            onLoad={() => setIsLoading(false)}
          />
        </picture>
      </Wrapper>
    );
  }
);

GalleryItem.displayName = "GalleryItem";

interface GalleryMainItemProps
  extends Omit<GalleryItemProps, "onClick" | "sizes"> {
  index: number;
  items: MutableRefObject<LightboxItem[]>;
  onOpen: (index: number) => void;
}

const GalleryMainItem: FC<GalleryMainItemProps> = ({
  index,
  items,
  onOpen,
  image,
  alt,
  ...props
}) => {
  const sources = cmsImageSources(image);
  const known = Boolean(image.width && image.height);
  const measured = useImageDimensions({
    url: known ? "" : sources?.largest ?? ""
  });
  const width = image.width || measured.width || 500;
  const height = image.height || measured.height || 500;
  const element = useRef<HTMLElement>(null);
  const t = useTranslations("A11y");
  const largest = sources?.largest ?? "";

  useEffect(() => {
    items.current[index] = {
      src: largest,
      alt,
      width,
      height,
      element: element.current
    };
  }, [items, index, largest, alt, width, height]);

  return (
    <GalleryItem
      {...props}
      image={image}
      sizes={MAIN_SIZES}
      onClick={() => onOpen(index)}
      label={t("openImage", { index: index + 1 })}
      ref={element}
      alt={alt}
    />
  );
};

const VIEWPORT = "relative z-[1] mx-auto w-full h-full overflow-hidden";
const SLIDE = "min-w-0 flex justify-center items-center bg-white";
const cmsImageOf = (image: any): CmsImage => image?.attributes ?? {};

const Gallery: FC<GalleryProps> = ({ images, name }) => {
  const t = useTranslations("A11y");
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [mainRef, main] = useEmblaCarousel();
  const [thumbsRef, thumbs] = useEmblaCarousel({
    containScroll: "keepSnaps",
    dragFree: true,
    breakpoints: { "(min-width: 780px)": { axis: "y" } }
  });
  const lightboxItems = useRef<LightboxItem[]>([]);
  const closeLightbox = useRef<(() => void) | null>(null);
  const isMounted = useRef(false);

  useEffect(() => {
    isMounted.current = true;
    return () => {
      isMounted.current = false;
      closeLightbox.current?.();
    };
  }, []);

  useEffect(() => {
    if (!main) return;
    const handleSelect = () => {
      const index = main.selectedScrollSnap();
      setSelectedIndex(index);
      thumbs?.scrollTo(index);
    };
    main.on("select", handleSelect);
    return () => {
      main.off("select", handleSelect);
    };
  }, [main, thumbs]);

  const handleOpen = useCallback(
    async (index: number) => {
      const lightbox = await import("@/lib/lightbox").catch(() => null);
      if (!lightbox || !isMounted.current) return;
      closeLightbox.current = lightbox.openLightbox(
        lightboxItems.current.slice(0, images.length),
        index
      );
    },
    [images.length]
  );

  return (
    <div className="max-w-xl w-full flex-[30%] md:flex-[40%] h-auto md:h-148 flex gap-5 justify-start items-start flex-col-reverse md:flex-row">
      {images.length > 1 ? (
        <>
          <div
            ref={thumbsRef}
            className={clsx(
              VIEWPORT,
              "flex-[30%] [touch-action:pan-y_pinch-zoom] min-[780px]:[touch-action:pan-x_pinch-zoom]"
            )}
          >
            <div className="flex h-full gap-2.5 min-[780px]:flex-col">
              {images.map((image: any, index: number) => (
                <div
                  key={index}
                  className={clsx(
                    SLIDE,
                    "min-h-0 flex-[0_0_calc((100%-20px)/3)]"
                  )}
                >
                  <GalleryItem
                    classNameWrapper={clsx("w-full h-full", {
                      "!border-primary": index === selectedIndex
                    })}
                    className="rounded-3xl object-cover !static"
                    onClick={() => main?.scrollTo(index)}
                    label={t("showImage", { index: index + 1 })}
                    image={cmsImageOf(image)}
                    sizes={THUMB_SIZES}
                    alt={image.attributes?.alternativeText || name || ""}
                  />
                </div>
              ))}
            </div>
          </div>
          <div
            ref={mainRef}
            className={clsx(
              VIEWPORT,
              "flex-[70%] [touch-action:pan-y_pinch-zoom]"
            )}
          >
            <div className="flex h-full gap-2.5">
              {images.map((image: any, index: number) => (
                <div
                  key={`image_${image.attributes.url}`}
                  className={clsx(SLIDE, "flex-[0_0_100%]")}
                >
                  <GalleryMainItem
                    index={index}
                    items={lightboxItems}
                    onOpen={handleOpen}
                    classNameWrapper="w-full h-full"
                    className="rounded-3xl !object-contain !static"
                    priority={index === 0}
                    image={cmsImageOf(image)}
                    alt={image.attributes?.alternativeText || name || "product"}
                  />
                </div>
              ))}
            </div>
            <PaginationButton
              className="absolute left-2 z-50 top-1/2 -translate-y-1/2"
              handleClick={() => main?.scrollPrev()}
              type="left"
              label={t("previousImage")}
            />
            <PaginationButton
              className="absolute right-2 z-50 top-1/2 -translate-y-1/2"
              handleClick={() => main?.scrollNext()}
              type="right"
              label={t("nextImage")}
            />
          </div>
        </>
      ) : (
        <GalleryMainItem
          index={0}
          items={lightboxItems}
          onOpen={handleOpen}
          classNameWrapper="w-full md:max-w-[450px] aspect-square flex-1 h-auto rounded-3xl"
          className="object-contain rounded-3xl"
          priority
          image={cmsImageOf(images[0])}
          alt={images[0]?.attributes?.alternativeText || name || "product"}
        />
      )}
    </div>
  );
};

export { Gallery };
