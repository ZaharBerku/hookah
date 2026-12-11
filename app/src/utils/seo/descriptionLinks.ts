import { isRemovedCatalogPath } from "@/lib/removedCatalog";
import { isSubtypeOf } from "@/utils/catalog/subtypes";

import { encodePathSegments, getProductPath } from "./productPath";

type Locale = "uk" | "ru";
type Terms = Record<Locale, string[]>;

export interface DescriptionLinkTarget {
  href: string;
  pattern: string;
}

interface ProductLinkAttributes {
  category?: { data?: { attributes?: { name?: string } } | null };
  type?: { data?: { attributes?: { slugType?: string } } | null };
  brand?: { data?: { attributes?: { slug?: string; name?: string } } | null };
  subtype?: { data?: { attributes?: { slug?: string } } | null } | null;
  compositeId?: string;
}

const MAX_LINKS = 4;

const noun = (stem: string, endings: string[]) =>
  `${stem}(?:${endings.join("|")})`;

const UK_MASC = ["", "а", "у", "ом", "ем", "і", "и", "ів", "ам", "ами", "ах"];
const UK_FEM = ["а", "и", "і", "у", "ою", "ею", "", "ам", "ами", "ах"];
const UK_NEUT = ["о", "а", "у", "ом", "і", "", "ам", "ами", "ах"];
const RU_MASC = [
  "",
  "а",
  "у",
  "ом",
  "ем",
  "е",
  "ы",
  "и",
  "ов",
  "ей",
  "ам",
  "ами",
  "ах"
];
const RU_SOFT = ["ь", "я", "ю", "ем", "е", "и", "ей", "ям", "ями", "ях"];
const RU_FEM = [
  "а",
  "ы",
  "и",
  "е",
  "у",
  "ой",
  "ей",
  "ою",
  "",
  "ам",
  "ами",
  "ах"
];
const RU_NEUT = ["о", "а", "у", "ом", "е", "", "ам", "ами", "ах"];

const ukFemK = (stem: string) => [
  noun(`${stem}к`, UK_FEM),
  `${stem}ці`,
  `${stem}ок`
];
const ruFemK = (stem: string) => [noun(`${stem}к`, RU_FEM), `${stem}ок`];

const coalPhrase = (uk: string, ru: string): Terms => ({
  uk: [`${uk}(?:е|ого|ому|им)\\s+вугілл(?:я|ю|ям|і)`],
  ru: [`${ru}(?:ый|ого|ому|ым|ом)\\s+(?:уголь|угл(?:я|ю|ем|е))`]
});

const mouthpiece: Terms = {
  uk: [noun("мундштук", UK_MASC)],
  ru: [noun("мундштук", RU_MASC)]
};

export const DESCRIPTION_LINK_TYPES: Record<
  "coal" | "accessory" | "bong" | "pod",
  Record<string, Terms>
> = {
  coal: {
    gorihove: coalPhrase("горіхов", "орехов"),
    kokosove: coalPhrase("кокосов", "кокосов")
  },
  accessory: {
    kalaudi: { uk: [noun("калауд", UK_MASC)], ru: [noun("калауд", RU_MASC)] },
    kolbi: { uk: [noun("колб", UK_FEM)], ru: [noun("колб", RU_FEM)] },
    mundshtuki: mouthpiece,
    "personalni-mundshtuki": mouthpiece,
    chasha: { uk: [noun("чаш", UK_FEM)], ru: [noun("чаш", RU_FEM)] },
    shlangi: { uk: [noun("шланг", UK_MASC)], ru: [noun("шланг", RU_MASC)] },
    shhipczi: {
      uk: [noun("щипц", ["і", "ів", "ям", "ями", "ях"])],
      ru: [noun("щипц", ["ы", "ов", "ам", "ами", "ах"])]
    },
    ushhilnyuvachi: {
      uk: [noun("ущільнювач", UK_MASC)],
      ru: [noun("уплотнител", RU_SOFT)]
    },
    tarilki: { uk: ukFemK("таріл"), ru: ruFemK("тарел") },
    "koshyky-dlia-vuhillia": {
      uk: [`(?<!(?:в|у|до)\\s)${noun("кошик", UK_MASC)}`],
      ru: [`(?<!(?:в|из)\\s)${noun("корзин", RU_FEM)}`]
    },
    "rozpaliuvachi-dlia-vuhillia": {
      uk: [noun("розпалювач", UK_MASC)],
      ru: [noun("разжигател", RU_SOFT)]
    },
    "shchitky-ta-ochyshchuvachi": {
      uk: [...ukFemK("щіт"), noun("очищувач", UK_MASC)],
      ru: [...ruFemK("щ[её]т"), noun("очистител", RU_SOFT)]
    },
    "sumky-dlia-kalianu": { uk: ukFemK("сум"), ru: ruFemK("сум") },
    "pidsvitky-dlia-kalianu": { uk: ukFemK("підсвіт"), ru: ruFemK("подсвет") },
    "vydelky-dlia-tiutiunu": { uk: ukFemK("видел"), ru: ruFemK("вил") },
    "kovpaky-dlia-kalianu": {
      uk: [noun("ковпак", UK_MASC)],
      ru: [noun("колпак", RU_MASC)]
    },
    "shyla-dlia-kalianu": {
      uk: [noun("шил", UK_NEUT)],
      ru: [noun("шил", RU_NEUT)]
    },
    "inshi-aksesuary-dlia-kalianu": { uk: [], ru: [] }
  },
  bong: {
    bonhy: { uk: [noun("бонг", UK_MASC)], ru: [noun("бонг", RU_MASC)] },
    hryndery: {
      uk: [noun("гриндер", UK_MASC)],
      ru: [noun("гриндер", RU_MASC)]
    },
    vaporaizery: {
      uk: [noun("вапорайзер", UK_MASC)],
      ru: [noun("вапорайзер", RU_MASC)]
    }
  },
  pod: {
    "pod-systemy": {
      uk: [noun("под-систем", UK_FEM)],
      ru: [noun("под-систем", RU_FEM)]
    },
    kartrydzhi: {
      uk: [noun("картридж", UK_MASC)],
      ru: [noun("картридж", RU_MASC)]
    }
  }
};

const CATEGORY_TERMS: Record<string, Terms> = {
  hookah: { uk: [noun("кальян", UK_MASC)], ru: [noun("кальян", RU_MASC)] },
  tobacco: {
    uk: [noun("суміш", ["", "і", "ей", "шю", "ам", "ами", "ах"])],
    ru: [noun("смес", ["ь", "и", "ей", "ью", "ям", "ями", "ях"])]
  },
  coal: {
    uk: [noun("вугілл", ["я", "ю", "ям", "і"])],
    ru: [
      "уголь",
      noun("угл", ["я", "ю", "ем", "е", "и", "ей", "ям", "ями", "ях"])
    ]
  },
  accessory: {
    uk: [noun("аксесуар", UK_MASC)],
    ru: [noun("аксессуар", RU_MASC)]
  },
  bong: { uk: [], ru: [] },
  pod: { uk: [], ru: [] }
};

export const escapeHtml = (text: string) =>
  text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

const escapeRegExp = (text: string) =>
  text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const target = (
  segments: string[],
  locale: Locale,
  patterns: string[]
): DescriptionLinkTarget[] => {
  const href = `/${locale}/${encodePathSegments(segments)}`;
  if (!patterns.length || isRemovedCatalogPath(href)) return [];
  return [{ href, pattern: patterns.join("|") }];
};

function ownLinkTargets(
  locale: Locale,
  product?: ProductLinkAttributes | null
): DescriptionLinkTarget[] {
  const path = getProductPath(product);
  if (!path) return [];
  const [category] = path;
  const brandName = product?.brand?.data?.attributes?.name?.trim();
  const shortBrandName = brandName?.replace(/\s+hookah$/i, "") ?? "";
  const brand = brandName
    ? Array.from(
        new Set(
          [
            brandName,
            ...(shortBrandName.length >= 3 ? [shortBrandName] : [])
          ].map((name) =>
            escapeRegExp(escapeHtml(name)).replace(/\s+/g, "\\s+")
          )
        )
      )
    : [];
  const categoryLink = target(
    [category],
    locale,
    CATEGORY_TERMS[category][locale]
  );

  if (category === "hookah" || category === "tobacco") {
    return [...target([category, path[1]], locale, brand), ...categoryLink];
  }

  const [, type, brandSlug] = path;
  const typeTerms = Object.prototype.hasOwnProperty.call(
    DESCRIPTION_LINK_TYPES[category],
    type
  )
    ? DESCRIPTION_LINK_TYPES[category][type]
    : undefined;
  if (!typeTerms) return categoryLink;
  const subtype = product?.subtype?.data?.attributes?.slug;
  const brandPath =
    category === "accessory" && subtype && isSubtypeOf(type, subtype)
      ? [category, type, subtype, brandSlug]
      : [category, type, brandSlug];
  return [
    ...target(brandPath, locale, brand),
    ...target([category, type], locale, typeTerms[locale]),
    ...categoryLink
  ];
}

const relatedTypeTargets = (
  locale: Locale,
  own: DescriptionLinkTarget[],
  categories: readonly ("accessory" | "coal" | "pod")[] = ["accessory", "coal"]
): DescriptionLinkTarget[] => {
  const taken = new Set(own.map(({ pattern }) => pattern));
  const ownHrefs = new Set(own.map(({ href }) => href));
  return categories.flatMap((category) =>
    Object.entries(DESCRIPTION_LINK_TYPES[category]).flatMap(([type, terms]) =>
      target([category, type], locale, terms[locale]).filter(
        ({ href, pattern }) => !ownHrefs.has(href) && !taken.has(pattern)
      )
    )
  );
};

const uniquePatterns = (targets: DescriptionLinkTarget[]) => {
  const seen = new Set<string>();
  return targets.filter(({ pattern }) => {
    if (seen.has(pattern)) return false;
    seen.add(pattern);
    return true;
  });
};

export function getDescriptionLinkTargets(
  locale: Locale,
  product?: ProductLinkAttributes | null
): DescriptionLinkTarget[] {
  const own = ownLinkTargets(locale, product);
  const category = getProductPath(product)?.[0];
  if (!own.length || category === "bong") return own;
  if (category === "pod") {
    return [
      ...own,
      ...uniquePatterns(relatedTypeTargets(locale, own, ["pod"]))
    ];
  }
  return [...own, ...uniquePatterns(relatedTypeTargets(locale, own))];
}

const SKIP_TAGS = new Set([
  "a",
  "code",
  "pre",
  "strong",
  "b",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6"
]);
const TAG = /^<(\/?)([a-z][a-z0-9]*)\b[^>]*?(\/?)>$/i;

const linkFirst = (html: string, { href, pattern }: DescriptionLinkTarget) => {
  const matcher = new RegExp(
    `(?<![\\p{L}\\p{N}\\p{M}'’ʼ&#\\-‑])(?:${pattern})(?![\\p{L}\\p{N}\\p{M}'’ʼ;\\-‑])`,
    "iu"
  );
  const parts = html.split(/(<[^>]*>)/);
  let skipped = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    const tag = part.match(TAG);
    if (tag) {
      const [, closing, name, selfClosing] = tag;
      if (SKIP_TAGS.has(name.toLowerCase()) && !selfClosing) {
        skipped = Math.max(0, skipped + (closing ? -1 : 1));
      }
      continue;
    }
    if (skipped || !part) continue;
    const match = matcher.exec(part);
    if (!match) continue;
    const end = match.index + match[0].length;
    parts[i] =
      `${part.slice(0, match.index)}<a href="${escapeHtml(href)}">${match[0]}</a>${part.slice(end)}`;
    return { html: parts.join(""), linked: true };
  }
  return { html, linked: false };
};

const normalizeHref = (href: string, locale: string) => {
  const path = href
    .replace(/&amp;/g, "&")
    .replace(/^https?:\/\/[^/]+/i, "")
    .replace(/[?#].*$/, "")
    .replace(/\/+$/, "");
  return /^\/(uk|ru)(\/|$)/.test(path) ? path : `/${locale}${path}`;
};

const linkedHrefs = (html: string, locale: string) =>
  new Set(
    Array.from(html.matchAll(/<a\b[^>]*\bhref="([^"]*)"/gi), ([, href]) =>
      normalizeHref(href, locale)
    )
  );

export function linkDescriptionHtml(
  html: string,
  targets: DescriptionLinkTarget[]
) {
  let result = html;
  let links = 0;
  for (const linkTarget of targets) {
    if (links >= MAX_LINKS) break;
    const locale = linkTarget.href.split("/")[1];
    if (linkedHrefs(result, locale).has(normalizeHref(linkTarget.href, locale)))
      continue;
    const next = linkFirst(result, linkTarget);
    result = next.html;
    if (next.linked) links++;
  }
  return result;
}
