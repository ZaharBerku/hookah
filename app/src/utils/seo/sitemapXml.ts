import type { MetadataRoute } from "next";

type Languages = Partial<Record<string, string>>;
type Entry = MetadataRoute.Sitemap[number] & {
  alternates?: { languages?: Languages };
};

const LOCALES = ["uk", "ru"] as const;
const LOCALE_URL = /^(https?:\/\/[^/]+)\/(uk|ru)(\/.*)?$/;

const escapeXml = (value: string) =>
  value.replace(
    /[&<>"']/g,
    (char) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&apos;"
      })[char] as string
  );

const siblingLanguages = (url: string, listed: Set<string>) => {
  const match = LOCALE_URL.exec(url);
  if (!match) return;
  const [, origin, , rest = ""] = match;
  const languages: Languages = {};
  for (const locale of LOCALES) {
    const sibling = `${origin}/${locale}${rest}`;
    if (listed.has(sibling)) languages[locale] = sibling;
  }
  return { ...languages, "x-default": languages.uk ?? url };
};

const tag = (name: string, value?: string | number) =>
  value === undefined ? "" : `<${name}>${escapeXml(String(value))}</${name}>\n`;

const lastmodOf = (value: Entry["lastModified"], now: Date) => {
  if (!value) return undefined;
  const date = new Date(value);
  const time = date.getTime();
  return Number.isNaN(time) || time > now.getTime()
    ? undefined
    : date.toISOString();
};

export const renderSitemapXml = (entries: Entry[], now = new Date()) => {
  const listed = new Set(entries.map(({ url }) => url));
  const urls = entries.map((entry) => {
    const languages =
      entry.alternates?.languages ?? siblingLanguages(entry.url, listed) ?? {};
    const links = Object.entries(languages)
      .filter(
        ([hreflang, href]) =>
          href && (hreflang === "x-default" || listed.has(href))
      )
      .map(
        ([hreflang, href]) =>
          `<xhtml:link rel="alternate" hreflang="${escapeXml(
            hreflang
          )}" href="${escapeXml(href as string)}"/>\n`
      );
    const lastModified = lastmodOf(entry.lastModified, now);
    return `<url>\n${tag("loc", entry.url)}${
      links.length > 2 ? links.join("") : ""
    }${tag("lastmod", lastModified)}${tag(
      "changefreq",
      entry.changeFrequency
    )}${tag("priority", entry.priority)}</url>\n`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml">\n${urls.join(
    ""
  )}</urlset>\n`;
};
