import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";
import type { TFormatType, TFormatsObject } from "@/utils/types";

type Variant = {
  url?: string;
  width?: number | null;
  size?: number | null;
  mime?: string;
};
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

const isAvif = (variant: Variant) =>
  variant.mime === "image/avif" || /\.avif(\?|$)/i.test(variant.url ?? "");

// Strapi 5 stores one flat variant per key (AVIF twins under their own keys); older uploads nest
// variants by file type under each breakpoint.
const variantsOf = (
  formats: TFormatsObject | null | undefined,
  type: "avif" | "webp" | "flat"
): Variant[] =>
  Object.values((formats ?? {}) as Record<string, unknown>).flatMap((value) => {
    const entry = value as
      | (Variant & Partial<Record<TFormatType, Variant>>)
      | null;
    if (!entry || typeof entry !== "object") return [];
    if (typeof entry.url === "string") {
      if (type === "webp") return [];
      return isAvif(entry) === (type === "avif") ? [entry] : [];
    }
    const nested = entry[type === "flat" ? "origin" : type];
    return nested?.url ? [nested] : [];
  });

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

const sortedByWidth = (variants: Variant[]) => {
  const byWidth = new Map<number, Candidate>();
  for (const variant of variants) {
    if (variant.url && variant.width) {
      byWidth.set(variant.width, { ...variant, url: variant.url });
    }
  }
  return Array.from(byWidth.values()).sort(
    (a, b) => (a.width ?? 0) - (b.width ?? 0)
  );
};

const candidatesOf = (image: CmsImage, type: "avif" | "webp" | "flat") => {
  const original =
    image.url && image.width
      ? [{ url: image.url, width: image.width, size: image.size }]
      : [];
  if (type === "webp")
    return lighterThanWider(sortedByWidth(variantsOf(image.formats, "webp")));
  const flat = [...variantsOf(image.formats, "flat"), ...original];
  if (type === "flat") return lighterThanWider(sortedByWidth(flat));
  const avif = variantsOf(image.formats, "avif");
  if (!avif.length) return [];
  // A width without an AVIF keeps its other file, so a small slot never takes a wider AVIF instead.
  return lighterThanWider(sortedByWidth([...flat, ...avif]));
};

/** The files Strapi stored for an image, served from the CDN; no image optimizer is involved. */
export const cmsImageSources = (image: CmsImage): CmsImageSources | null => {
  if (!image.url) return null;
  const version = (url: string) =>
    versionImageUrl(replaceS3WithCDN(url), image.updatedAt);
  const srcSetOf = (type: "avif" | "webp" | "flat") => {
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
  const origin = srcSetOf("flat");
  const largest = origin?.largest ?? version(image.url);
  return { src: largest, srcSet: origin?.srcSet, sources, largest };
};

/** The lightest stored file at least `minWidth` wide, for images shown at one fixed size. */
export const cmsImageUrl = (
  image: CmsImage | null | undefined,
  minWidth: number
): string | undefined => {
  if (!image?.url) return undefined;
  const candidates = candidatesOf(image, "flat");
  const chosen =
    candidates.find(({ width }) => (width ?? 0) >= minWidth) ??
    candidates[candidates.length - 1];
  return versionImageUrl(
    replaceS3WithCDN(chosen?.url ?? image.url),
    image.updatedAt
  );
};
