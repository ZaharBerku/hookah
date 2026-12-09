import { replaceS3WithCDN } from "@/utils/helpers/replaceS3WithCDN";

type Variant = {
  url?: string;
  width?: number | null;
  size?: number | null;
  mime?: string | null;
};
type Candidate = Variant & { url: string };

export interface CmsImage {
  url?: string | null;
  width?: number | null;
  height?: number | null;
  size?: number | null;
  mime?: string | null;
  formats?: object | null;
}

export interface CmsImageSources {
  src: string;
  srcSet?: string;
  sources: { type: string; srcSet: string }[];
  largest: string;
}

const AVIF = "image/avif";
const NESTED_TYPES = ["origin", "webp", "avif"] as const;
// Older uploads also list a nested `large` that was never stored.
const LEGACY_KEYS = new Set(["thumbnail", "small", "medium"]);

const isObject = (value: unknown): value is Record<string, any> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const isAvif = (variant: Variant) => variant.mime === AVIF;

type Files = { flat: Variant[]; webp: Variant[]; avif: Variant[] };

// Strapi 5 stores one flat file per key; older uploads nest files by type under each size.
const filesOf = (image: CmsImage): Files => {
  const files: Files = { flat: [], webp: [], avif: [] };
  const add = (variant: Variant) =>
    (isAvif(variant) ? files.avif : files.flat).push(variant);
  for (const [key, entry] of Object.entries(image.formats ?? {})) {
    if (!isObject(entry)) continue;
    if (typeof entry.url === "string") {
      add(entry);
    } else if (LEGACY_KEYS.has(key)) {
      if (entry.origin?.url) add(entry.origin);
      if (entry.webp?.url) files.webp.push(entry.webp);
      if (entry.avif?.url) files.avif.push(entry.avif);
    }
  }
  if (image.url && image.width) {
    add({
      url: image.url,
      width: image.width,
      size: image.size,
      mime: image.mime
    });
  }
  return files;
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

// Later groups win a shared width, so a width without a lighter file keeps the one before it.
const candidatesOf = (...groups: Variant[][]) => {
  const byWidth = new Map<number, Candidate>();
  for (const variant of groups.flat()) {
    if (variant.url && variant.width) {
      byWidth.set(variant.width, { ...variant, url: variant.url });
    }
  }
  return lighterThanWider(
    Array.from(byWidth.values()).sort((a, b) => (a.width ?? 0) - (b.width ?? 0))
  );
};

const srcSetOf = (candidates: Candidate[]) =>
  candidates
    .map(({ url, width }) => `${replaceS3WithCDN(url)} ${width}w`)
    .join(", ");

/** The files Strapi stored for an image, served from the CDN; no image optimizer is involved. */
export const cmsImageSources = (image: CmsImage): CmsImageSources | null => {
  if (!image.url) return null;
  const { flat, webp, avif } = filesOf(image);
  const fallback = candidatesOf(flat);
  const sources: CmsImageSources["sources"] = [];
  const avifFiles = candidatesOf(avif);
  // An AVIF original alone would be every AVIF browser's only choice, at any slot width.
  if (avifFiles.some(({ url }) => url !== image.url)) {
    sources.push({ type: AVIF, srcSet: srcSetOf(avifFiles) });
  }
  if (webp.length) {
    sources.push({
      type: "image/webp",
      srcSet: srcSetOf(candidatesOf(flat, webp))
    });
  }
  const largest = replaceS3WithCDN(
    fallback[fallback.length - 1]?.url ?? image.url
  );
  return {
    src: largest,
    srcSet: fallback.length ? srcSetOf(fallback) : undefined,
    sources,
    largest
  };
};

/** The lightest stored file at least `minWidth` wide that every browser decodes, for one fixed size. */
export const cmsImageUrl = (
  image: CmsImage | null | undefined,
  minWidth: number
): string | undefined => {
  if (!image?.url) return undefined;
  const candidates = candidatesOf(filesOf(image).flat);
  const chosen =
    candidates.find(({ width }) => (width ?? 0) >= minWidth) ??
    candidates[candidates.length - 1];
  return replaceS3WithCDN(chosen?.url ?? image.url);
};

const fileFields = (variant: Record<string, unknown>) => {
  const file: Variant = {};
  if (typeof variant.url === "string") file.url = variant.url;
  if (typeof variant.width === "number") file.width = variant.width;
  if (typeof variant.size === "number") file.size = variant.size;
  if (typeof variant.mime === "string") file.mime = variant.mime;
  return file;
};

const compactFormats = (formats: unknown) => {
  if (!isObject(formats)) return formats;
  const compact: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(formats)) {
    if (!isObject(entry)) continue;
    if (typeof entry.url === "string") {
      compact[key] = fileFields(entry);
    } else if (LEGACY_KEYS.has(key)) {
      const nested: Record<string, Variant> = {};
      for (const type of NESTED_TYPES) {
        if (isObject(entry[type]) && typeof entry[type].url === "string") {
          nested[type] = fileFields(entry[type]);
        }
      }
      if (Object.keys(nested).length) compact[key] = nested;
    }
  }
  return compact;
};

/** Strapi data with each stored file cut to the fields the image helpers read. */
export const compactImages = <T>(value: T): T => {
  if (Array.isArray(value)) return value.map(compactImages) as T;
  if (!isObject(value)) return value;
  const uploadFile = typeof value.url === "string";
  const result: Record<string, unknown> = {};
  for (const [key, field] of Object.entries(value)) {
    result[key] =
      uploadFile && key === "formats"
        ? compactFormats(field)
        : compactImages(field);
  }
  return result as T;
};
