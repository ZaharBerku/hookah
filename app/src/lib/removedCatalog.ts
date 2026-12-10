import { type NextRequest, NextResponse } from "next/server";

const REMOVED_BRANDS: Record<string, ReadonlySet<string>> = {
  tobacco: new Set([
    "420",
    "absolem",
    "flow",
    "indigo",
    "molfar",
    "unity",
    "white-smok",
    "yummy"
  ])
};

const TEXT = {
  uk: {
    title: "Товар більше не продається",
    body: "Цей розділ прибрано з каталогу.",
    link: "Перейти до сумішей для кальяну"
  },
  ru: {
    title: "Товар больше не продается",
    body: "Этот раздел убран из каталога.",
    link: "Перейти к смесям для кальяна"
  }
};

const decode = (segment: string) => {
  try {
    return decodeURIComponent(segment).toLowerCase();
  } catch {
    return segment.toLowerCase();
  }
};

export const isRemovedCatalogPath = (pathname: string) => {
  const [, locale, category, brand] = pathname.split("/");
  if (locale !== "uk" && locale !== "ru") return false;
  return Boolean(brand && REMOVED_BRANDS[category]?.has(decode(brand)));
};

export const removedCatalog = (request: NextRequest) => {
  const { pathname } = request.nextUrl;
  if (!isRemovedCatalogPath(pathname)) return;
  const [, locale, category, , ...rest] = pathname.split("/") as [
    string,
    keyof typeof TEXT,
    ...string[]
  ];
  if (!rest.some(Boolean)) {
    return NextResponse.redirect(
      new URL(`/${locale}/${category}`, request.url),
      301
    );
  }
  const text = TEXT[locale];
  const html = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${text.title} | Hookah Store</title></head><body><h1>${text.title}</h1><p>${text.body}</p><p><a href="/${locale}/tobacco">${text.link}</a></p></body></html>`;
  return new NextResponse(request.method === "HEAD" ? null : html, {
    status: 410,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
      "X-Robots-Tag": "noindex"
    }
  });
};
