type SearchParams = Record<string, string | string[] | undefined>;

const encodeSegment = (segment: string) => {
  try {
    return encodeURIComponent(decodeURIComponent(segment));
  } catch {
    return encodeURIComponent(segment);
  }
};

/** The listing URL with its page number set to the last page, or dropped when there is at most one. */
export const lastPageHref = (
  locale: string,
  path: string,
  searchParams: SearchParams = {},
  pageCount: number
) => {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(searchParams)) {
    if (key === "page") {
      if (pageCount > 1) query.append(key, String(pageCount));
      continue;
    }
    for (const item of [value].flat()) {
      if (typeof item === "string") query.append(key, item);
    }
  }
  const segments = path.split("/").filter(Boolean).map(encodeSegment);
  const search = query.toString();
  return `/${[locale, ...segments].join("/")}${search ? `?${search}` : ""}`;
};
