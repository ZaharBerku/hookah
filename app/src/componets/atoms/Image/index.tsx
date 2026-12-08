"use client";

import clsx from "clsx";
import { getImageProps } from "next/image";
import { type FC, type ImgHTMLAttributes, useEffect, useRef } from "react";

import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import type { TFormatsObject, TFormatType } from "@/utils/types";

type Variant = { url?: string; width?: number | null; mime?: string };
type FormatKey = keyof TFormatsObject;

// Strapi 5 stores one variant per breakpoint; older uploads nest variants by file type.
const variantOf = (
  formats: TFormatsObject | null | undefined,
  key: FormatKey,
  type: TFormatType
): Variant | undefined => {
  const entry = formats?.[key] as unknown as
    | (Variant & Partial<Record<TFormatType, Variant>>)
    | undefined;
  if (!entry) return undefined;
  if (entry[type]?.url) return entry[type];
  return type === "origin" && typeof entry.url === "string" ? entry : undefined;
};

const buildSrcSet = (
  formats: TFormatsObject | null | undefined,
  keys: FormatKey[],
  type: TFormatType
) => {
  const variants = keys.map((key) => variantOf(formats, key, type));
  if (variants.some((variant) => !variant)) return undefined;
  return variants
    .map((variant) =>
      variant?.url && variant.width
        ? `${replaceS3WithCDN(variant.url)} ${variant.width}w`
        : null
    )
    .filter(Boolean)
    .join(", ");
};

// Resized PNG and GIF variants are often larger than the original, so these go through the image optimizer as WebP.
const OPTIMIZED_TYPES = /\.(png|gif)(\?|$)/i;

export const needsOptimizer = (src: string) => OPTIMIZED_TYPES.test(src);

interface IImageProps {
  formats: TFormatsObject;
  alt: string;
  sizes?: string;
  fallbackSrc: string;
  className?: string;
  setIsLoaded?: (value: boolean) => void;
  isLoaded?: boolean;
  isBig?: boolean;
  loading?: ImgHTMLAttributes<HTMLImageElement>["loading"];
  fetchPriority?: ImgHTMLAttributes<HTMLImageElement>["fetchPriority"];
}

export const Image: FC<IImageProps> = ({
  formats,
  alt = "image",
  sizes = "(max-width: 768px) 180px, 250px",
  fallbackSrc,
  className,
  setIsLoaded,
  isLoaded,
  isBig,
  loading = "lazy",
  fetchPriority
}) => {
  const keys: FormatKey[] = isBig ? ["medium"] : ["thumbnail", "small"];
  const src = replaceS3WithCDN(fallbackSrc);
  const optimize = needsOptimizer(src);
  const avifSrcSet = optimize ? undefined : buildSrcSet(formats, keys, "avif");
  const webpSrcSet = optimize ? undefined : buildSrcSet(formats, keys, "webp");
  const originSrcSet = optimize
    ? undefined
    : buildSrcSet(formats, keys, "origin");

  const hasSources = avifSrcSet || webpSrcSet || originSrcSet;

  const imgRef = useRef<HTMLImageElement>(null);

  const handleLoad = () => {
    setIsLoaded?.(true);
  };

  useEffect(() => {
    if (imgRef.current?.complete && imgRef.current.naturalWidth > 0) {
      setIsLoaded?.(true);
    }
  }, [setIsLoaded]);

  const optimized = optimize
    ? getImageProps({ src, alt, fill: true, sizes }).props
    : undefined;

  const imgProps: ImgHTMLAttributes<HTMLImageElement> = {
    src: optimized?.src ?? src,
    srcSet: optimized?.srcSet,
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

  if (!hasSources) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img ref={imgRef} {...imgProps} alt={imgProps.alt} />;
  }

  return (
    <picture className={clsx("block w-full h-full", className)}>
      {avifSrcSet && (
        <source srcSet={avifSrcSet} sizes={sizes} type="image/avif" />
      )}
      {webpSrcSet && (
        <source srcSet={webpSrcSet} sizes={sizes} type="image/webp" />
      )}
      {originSrcSet && <source srcSet={originSrcSet} sizes={sizes} />}
      <img ref={imgRef} {...imgProps} alt={imgProps.alt} />
    </picture>
  );
};
