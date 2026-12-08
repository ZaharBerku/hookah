"use client";

import clsx from "clsx";
import { type FC, type ImgHTMLAttributes, useEffect, useRef } from "react";

import { type CmsImage, cmsImageSources } from "@/utils/helpers/cmsImage";

interface IImageProps {
  image: CmsImage;
  alt: string;
  sizes?: string;
  className?: string;
  setIsLoaded?: (value: boolean) => void;
  isLoaded?: boolean;
  loading?: ImgHTMLAttributes<HTMLImageElement>["loading"];
  fetchPriority?: ImgHTMLAttributes<HTMLImageElement>["fetchPriority"];
}

export const Image: FC<IImageProps> = ({
  image,
  alt = "image",
  sizes = "(max-width: 768px) 180px, 250px",
  className,
  setIsLoaded,
  isLoaded,
  loading = "lazy",
  fetchPriority
}) => {
  const resolved = cmsImageSources(image);

  const imgRef = useRef<HTMLImageElement>(null);

  const handleLoad = () => {
    setIsLoaded?.(true);
  };

  useEffect(() => {
    if (imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
      setIsLoaded?.(true);
    }
  }, [setIsLoaded]);

  const imgProps: ImgHTMLAttributes<HTMLImageElement> = {
    src: resolved?.src ?? image.url ?? undefined,
    srcSet: resolved?.srcSet,
    sizes,
    alt,
    onLoad: handleLoad,
    loading,
    fetchPriority,
    className: clsx(
      "object-cover w-full h-full transition-opacity duration-500",
      isLoaded ? "opacity-100" : "opacity-0"
    )
  };

  if (!resolved?.sources.length && !resolved?.srcSet) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img ref={imgRef} {...imgProps} alt={imgProps.alt} />;
  }

  return (
    <picture className={clsx("block w-full h-full", className)}>
      {resolved.sources.map(({ type, srcSet }) => (
        <source key={type} srcSet={srcSet} sizes={sizes} type={type} />
      ))}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img ref={imgRef} {...imgProps} alt={imgProps.alt} />
    </picture>
  );
};
