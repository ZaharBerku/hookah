const MAX_OD_ID = 2 ** 31 - 1;
const LOCALES = ["uk", "ru"];
const DEPTH: Record<string, number> = {
  tobacco: 3,
  hookah: 3,
  coal: 4,
  accessory: 4
};

export const PRODUCT_PATH_API = "/api/product-path";

const decodeSegment = (segment: string) => {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
};

export const parseOdId = (segment: string) => {
  const digits = /^(\d+)(?:-|$)/.exec(segment)?.[1];
  const odId = Number(digits);
  return digits && odId > 0 && odId <= MAX_OD_ID ? odId : undefined;
};

export const parseProductUrl = (pathname: string) => {
  const [locale, ...path] = pathname.split("/").slice(1).map(decodeSegment);
  if (!LOCALES.includes(locale) || DEPTH[path[0]] !== path.length) return;
  if (path.some((segment) => !segment)) return;
  return { locale, path };
};

export const productUrl = (locale: string, path: string[]) =>
  `/${[locale, ...path].map(encodeURIComponent).join("/")}`;

export const productPathApiUrl = (locale: string, compositeId: string) =>
  `${PRODUCT_PATH_API}/${locale}/${encodeURIComponent(compositeId)}`;

// A number match that names the requested id itself would redirect to the same URL.
export const pickProductPath = ({
  compositeId,
  found,
  byOdId
}: {
  compositeId: string;
  found?: string[];
  byOdId?: string[];
}) => found ?? (byOdId?.at(-1) === compositeId ? undefined : byOdId);

export const productRedirectPath = (
  requested: { locale: string; path: string[] },
  canonical?: string[] | null
) => {
  if (!canonical?.length) return;
  if (canonical.join("/") === requested.path.join("/")) return;
  return productUrl(requested.locale, canonical);
};
