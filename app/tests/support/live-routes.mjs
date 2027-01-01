import { resolve } from "node:path";

import { createLoader, src } from "./load-tsx.mjs";

const load = createLoader({
  "@/utils/seo/sitemapLastmod": {
    listingEntry: (_index, _locale, path) => path
  }
});
const { isRemovedCatalogPath } = load(resolve(src, "lib/removedCatalog.ts"));
const { isSubtypeOf } = load(resolve(src, "utils/catalog/subtypes.ts"));
const {
  CATALOG_LANDINGS,
  catalogLandingOf,
  getCatalogLandingMessages,
  landingPath
} = load(resolve(src, "utils/catalog/catalogLandings.ts"));
const sitemapBrands = new Set(
  load(resolve(src, "app/sitemapBrands.ts")).default(new Map())
);

const BLOG_SLUGS = new Set([
  "budova-kalianu",
  "elf-bar-elfx-kartrydzhi",
  "perkolyator-u-bonhu",
  "personalnyi-mundshtuk",
  "rozmir-shlifa-bonha",
  "shcho-take-kalaud",
  "shcho-take-vodnyk",
  "vaporesso-eco-nano-2-chy-pro",
  "yak-chystyty-bonh",
  "yak-pochystyty-kalian",
  "yak-rozpalyty-vuhillia",
  "yak-vybraty-bonh",
  "yak-vybraty-hrynder",
  "yak-vybraty-kalian",
  "yak-vybraty-kolbu",
  "yak-vybraty-trubku",
  "yak-zibraty-kalian",
  "yake-vuhillia-vybraty",
  "yaku-chashu-vybraty",
  "yaku-pod-systemu-kupyty",
  "zapravka-dlia-kalianu",
  "kalian-bez-nikotynu",
  "yak-kuryty-kalian",
  "chomu-kalian-ne-tiahne",
  "yak-zapravyty-podik",
  "elektronnyi-kalian",
  "yak-zrobyty-kalian",
  "shcho-take-dyfuzor",
  "shcho-take-podik",
  "skilky-koshtuie-podik",
  "hrynder-svoimy-rukamy",
  "skilky-vody-nalyvaty-v-kalian",
  "produvka-kalianu",
  "chomu-hirchyt-kalian",
  "vydy-bonhiv"
]);
const STATIC_PAGES = new Set([
  "",
  "about",
  "blog",
  "contacts",
  "delivery-payment",
  "returns",
  "hookah",
  "tobacco",
  "coal",
  "accessory",
  "bong"
]);

// Product pages the bong texts link to, each checked to answer 200 and be indexable when added.
const LINKED_BONG_PRODUCTS = new Set([
  "bong/bonhy/boost/2041-bong-sklyanij-boost-pro-straight-black-55-sm-50-mm-shlif-29-2-mm",
  "bong/bonhy/boost/2048-bong-sklyanij-boost-beaker-44-sm-50-mm-shlif-18-8-mm",
  "bong/bonhy/leaf/2055-bong-sklyanij-leaf-beaker-35-sm-40-mm-shlif-14-5-mm",
  "bong/bonhy/grace-glass/2043-bong-sklyanij-grace-glass-saxo-green-bubbler-18-sm",
  "bong/bonhy/amsterdam/2029-bong-sklyanij-amsterdam-limited-edition-mixed-bubbler-16-sm-50-mm-shlif-14-5-mm",
  "bong/bonhy/boost/2033-bong-sklyanij-boost-cane-ice-49-sm-50-mm-shlif-18-8-mm",
  "bong/bonhy/amsterdam/2032-bong-sklyanij-amsterdam-green-ice-29-sm-40-mm-shlif-18-8-mm",
  "bong/shlify/boost/1911-prekuler-dlya-bonga-boost-10-sm-shlif-18-8-mm",
  "bong/shlify/amsterdam/1919-prekuler-dlya-bonga-amsterdam-20-sm-50-mm-shlif-18-8-mm",
  "bong/bonhy/mistiq/2022-bong-sklyanij-mistiq-35-sm-100-mm-shlif-18-8-mm",
  "bong/shlify/amsterdam/1956-chasha-dlya-bonga-amsterdam-oval-bowls-mixed-shlif-18-8-mm"
]);

// Live brand pages whose listing has no FAQ texts of its own.
const TEXTLESS_TYPE_BRANDS = new Set([
  "accessory/kolbi/2x2-hookah",
  "accessory/chasha/hlyniani/2x2-hookah"
]);
export const COAL_BRAND_TYPES = {
  avalon: "kokosove",
  coaleco: "kokosove",
  cocobration: "kokosove",
  cocotime: "kokosove",
  escobar: "kokosove",
  garden: "kokosove",
  gorilla: "kokosove",
  gresco: "gorihove",
  ignis: "kokosove",
  mind: "gorihove",
  panda: "kokosove",
  phoenix: "kokosove",
  "tom-coco-gold": "kokosove",
  unity: "kokosove",
  yahya: "kokosove"
};

// Brands with stock in each pod type at launch.
export const POD_BRANDS = {
  "pod-systemy": ["elf-bar", "lost-vape", "vaporesso"],
  kartrydzhi: ["elf-bar"]
};

export const hasFaq = (node) => Array.isArray(node?.faq) && node.faq.length > 0;

const isLiveSubtypeListing = (m, [, type, subtype, brand, ...rest]) => {
  if (rest.length) return false;
  const entry = m.Accessory.Types?.[type]?.Subtypes?.[subtype];
  if (typeof entry?.title !== "string") return false;
  return (
    brand === undefined ||
    hasFaq(entry.Brands?.[brand]) ||
    TEXTLESS_TYPE_BRANDS.has(["accessory", type, subtype, brand].join("/"))
  );
};

const isLiveCatalogLanding = (m, segments) =>
  CATALOG_LANDINGS.some(
    (landing) =>
      landing.section !== "hookah" &&
      landingPath(landing) === segments.join("/") &&
      getCatalogLandingMessages(m, landing.section, landing.slug) !== undefined
  );

const isLiveListing = (m, segments) => {
  if (isLiveCatalogLanding(m, segments)) return true;
  const [category, type, brand, ...rest] = segments;
  if (category === "bong" && rest.length === 1)
    return LINKED_BONG_PRODUCTS.has(segments.join("/"));
  if (category === "accessory" && brand && isSubtypeOf(type, brand))
    return isLiveSubtypeListing(m, segments);
  if (rest.length) return false;
  if (
    segments.length === 2 &&
    category === "hookah" &&
    catalogLandingOf("hookah", type)
  )
    return getCatalogLandingMessages(m, "hookah", type) !== undefined;
  if (
    segments.length === 2 &&
    (category === "hookah" || category === "tobacco")
  )
    return (
      sitemapBrands.has(`${category}/${type}`) &&
      hasFaq(m[category === "hookah" ? "Hookah" : "Tobacco"].Brands?.[type])
    );
  if (category === "coal") {
    const typeEntry = m.Coal.Types?.[type];
    if (typeof typeEntry?.title !== "string") return false;
    return (
      brand === undefined ||
      (hasFaq(m.Coal.Brands?.[brand]) && COAL_BRAND_TYPES[brand] === type)
    );
  }
  if (category === "bong") {
    const typeEntry = Object.hasOwn(m.Bong.Types, type)
      ? m.Bong.Types[type]
      : undefined;
    if (typeof typeEntry?.title !== "string") return false;
    return (
      brand === undefined ||
      (Object.hasOwn(typeEntry.Landings ?? {}, brand) &&
        typeof typeEntry.Landings[brand]?.title === "string")
    );
  }
  if (category === "pod") {
    if (!Object.hasOwn(POD_BRANDS, type)) return false;
    const typeEntry = m.Pod?.Types?.[type];
    if (typeof typeEntry?.title !== "string") return false;
    return (
      brand === undefined ||
      (POD_BRANDS[type].includes(brand) &&
        typeof typeEntry.Brands?.title === "string")
    );
  }
  if (category === "accessory") {
    const typeEntry = m.Accessory.Types?.[type];
    if (typeof typeEntry?.title !== "string") return false;
    return (
      brand === undefined ||
      hasFaq(typeEntry.Brands?.[brand]) ||
      TEXTLESS_TYPE_BRANDS.has(segments.join("/"))
    );
  }
  return false;
};

export const isLiveRoute = (m, path) => {
  if (isRemovedCatalogPath(path)) return false;
  const [, , ...segments] = path.split("/");
  if (segments.length === 1 && segments[0] === "pod")
    return typeof m.Pod?.Main?.title === "string";
  if (segments.length <= 1) return STATIC_PAGES.has(segments[0] ?? "");
  if (segments[0] === "blog")
    return segments.length === 2 && BLOG_SLUGS.has(segments[1]);
  return isLiveListing(m, segments);
};
