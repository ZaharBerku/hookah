import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import type { TFormatType, TFormatsObject } from "@/utils/types";

const FORMAT_KEYS = ["thumbnail", "small", "medium", "large"] as const;

type Variant = { url?: string; width?: number | null; size?: number | null };
type Candidate = Variant & { url: string };

export interface CmsImage {
  url?: string | null;
  width?: number | null;
  height?: number | null;
  size?: number | null;
  formats?: TFormatsObject | null;
  updatedAt?: string | null;
}

export interface CmsImageSources {
  src: string;
  srcSet?: string;
  sources: { type: string; srcSet: string }[];
  largest: string;
}

/** Replace keeps a file's URL, so the URL carries the file's updatedAt to bypass cached copies. */
export const versionImageUrl = (url: string, updatedAt?: string | null) => {
  if (!url || !updatedAt) return url;
  const time = Date.parse(updatedAt);
  if (!Number.isFinite(time)) return url;
  return `${url}${url.includes("?") ? "&" : "?"}v=${time.toString(36)}`;
};

// Strapi 5 stores one variant per breakpoint; older uploads nest variants by file type.
const variantOf = (
  formats: TFormatsObject | null | undefined,
  key: (typeof FORMAT_KEYS)[number],
  type: TFormatType
): Variant | undefined => {
  const entry = (formats as Record<string, unknown> | null | undefined)?.[
    key
  ] as (Variant & Partial<Record<TFormatType, Variant>>) | undefined;
  if (!entry) return undefined;
  if (entry[type]?.url) return entry[type];
  return type === "origin" && typeof entry.url === "string" ? entry : undefined;
};

const known = (size?: number | null): size is number =>
  typeof size === "number" && Number.isFinite(size) && size > 0;

// A resized PNG can outweigh a wider file; a candidate stays only when it is lighter than every wider one.
const lighterThanWider = (candidates: Candidate[]) =>
  candidates.filter((candidate, index) =>
    candidates
      .slice(index + 1)
      .every(
        (wider) =>
          !known(candidate.size) ||
          !known(wider.size) ||
          candidate.size < wider.size
      )
  );

const candidatesOf = (image: CmsImage, type: TFormatType) => {
  const byWidth = new Map<number, Candidate>();
  for (const key of FORMAT_KEYS) {
    const variant = variantOf(image.formats, key, type);
    if (variant?.url && variant.width) {
      byWidth.set(variant.width, { ...variant, url: variant.url });
    }
  }
  if (type === "origin" && image.url && image.width) {
    byWidth.set(image.width, {
      url: image.url,
      width: image.width,
      size: image.size
    });
  }
  const sorted = Array.from(byWidth.values()).sort(
    (a, b) => (a.width ?? 0) - (b.width ?? 0)
  );
  return lighterThanWider(sorted);
};

/** The files Strapi stored for an image, served from the CDN; no image optimizer is involved. */
export const cmsImageSources = (image: CmsImage): CmsImageSources | null => {
  if (!image.url) return null;
  const version = (url: string) =>
    versionImageUrl(replaceS3WithCDN(url), image.updatedAt);
  const srcSetOf = (type: TFormatType) => {
    const candidates = candidatesOf(image, type);
    if (!candidates.length) return undefined;
    return {
      srcSet: candidates
        .map(({ url, width }) => `${version(url)} ${width}w`)
        .join(", "),
      largest: version(candidates[candidates.length - 1].url)
    };
  };

  const sources: CmsImageSources["sources"] = [];
  for (const [type, mime] of [
    ["avif", "image/avif"],
    ["webp", "image/webp"]
  ] as const) {
    const set = srcSetOf(type);
    if (set) sources.push({ type: mime, srcSet: set.srcSet });
  }
  const origin = srcSetOf("origin");
  const largest = origin?.largest ?? version(image.url);
  return { src: largest, srcSet: origin?.srcSet, sources, largest };
};

/** The lightest stored file at least `minWidth` wide, for images shown at one fixed size. */
export const cmsImageUrl = (
  image: CmsImage | null | undefined,
  minWidth: number
): string | undefined => {
  if (!image?.url) return undefined;
  const candidates = candidatesOf(image, "origin");
  const chosen =
    candidates.find(({ width }) => (width ?? 0) >= minWidth) ??
    candidates[candidates.length - 1];
  return versionImageUrl(
    replaceS3WithCDN(chosen?.url ?? image.url),
    image.updatedAt
  );
};
