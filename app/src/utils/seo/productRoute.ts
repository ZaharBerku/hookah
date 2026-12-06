import { encodePathSegments, getProductPath } from "@/utils/seo/productPath";

const MAX_OD_ID = 2 ** 31 - 1;
const MAX_SEGMENT_LENGTH = 200;
const LOCALES = ["uk", "ru"];
const DEPTH: Record<string, number> = {
  tobacco: 3,
  hookah: 3,
  coal: 4,
  accessory: 4
};

export const PRODUCT_PATH_API = "/api/product-path";

export type ProductIndex = {
  byCompositeId: Map<string, string[]>;
  byOdId: Map<number, string[]>;
};

const decodeSegment = (segment: string) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

export const parseOdId = (segment: string) => {
  if (segment.length > MAX_SEGMENT_LENGTH) return;
  const digits = /^(\d{1,10})(?:-|$)/.exec(segment)?.[1];
  const odId = Number(digits);
  return digits && odId > 0 && odId <= MAX_OD_ID ? odId : undefined;
};

export const isSupportedLocale = (locale: string) => LOCALES.includes(locale);

export const parseProductUrl = (pathname: string) => {
  const [locale, ...path] = pathname.split("/").slice(1).map(decodeSegment);
  if (!isSupportedLocale(locale) || DEPTH[path[0]] !== path.length) return;
  if (path.some((segment) => !segment)) return;
  if (parseOdId(path[path.length - 1]) === undefined) return;
  return { locale, path };
};

const isSafeSegment = (segment: unknown) =>
  typeof segment === "string" &&
  segment.length > 0 &&
  segment.length <= MAX_SEGMENT_LENGTH &&
  segment !== "." &&
  segment !== ".." &&
  !/[/\\]/.test(segment) &&
  !Array.from(segment).some((char) => char < " " || char === "\u007f");

export const isProductPath = (path: unknown): path is string[] =>
  Array.isArray(path) &&
  DEPTH[path[0]] === path.length &&
  path.every(isSafeSegment);

export const productUrl = (locale: string, path: string[]) =>
  `/${encodePathSegments([locale, ...path])}`;

export const productPathApiUrl = (locale: string, compositeId: string) =>
  `${PRODUCT_PATH_API}/${locale}/${encodeURIComponent(compositeId)}`;

export const buildProductIndex = (
  products: { attributes: any }[],
  published: { attributes: { compositeId?: string } }[]
): ProductIndex => {
  const known = new Map(
    products.flatMap(({ attributes }) => {
      const path = getProductPath(attributes);
      return path
        ? [[attributes.compositeId, { path, odId: attributes.odId }]]
        : [];
    })
  );
  const index: ProductIndex = { byCompositeId: new Map(), byOdId: new Map() };
  for (const { attributes } of published) {
    const product = known.get(attributes.compositeId);
    if (!product) continue;
    index.byCompositeId.set(attributes.compositeId!, product.path);
    if (Number.isInteger(product.odId)) {
      index.byOdId.set(product.odId, product.path);
    }
  }
  return index;
};

export const lookupProductPath = (index: ProductIndex, compositeId: string) => {
  const exact = index.byCompositeId.get(compositeId);
  if (exact) return exact;
  const odId = parseOdId(compositeId);
  return odId === undefined ? undefined : index.byOdId.get(odId);
};

const isSafeTarget = (target: string, locale: string) =>
  isSupportedLocale(locale) &&
  target.startsWith(`/${locale}/`) &&
  !/\/\/|\\|:/.test(target);

export const productRedirectPath = (
  requested: { locale: string; path: string[] },
  canonical: unknown,
  search = ""
) => {
  if (!isProductPath(canonical)) return;
  if (canonical.join("/") === requested.path.join("/")) return;
  const target = productUrl(requested.locale, canonical);
  return isSafeTarget(target, requested.locale) ? target + search : undefined;
};
