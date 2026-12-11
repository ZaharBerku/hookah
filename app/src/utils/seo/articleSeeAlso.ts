import type { ArticleCategory } from "@/utils/types/query/article";

export const SEE_ALSO_LINKS = [
  "hookah",
  "coal",
  "tobacco",
  "accessory",
  "bowls",
  "flasks",
  "hoses",
  "kalouds",
  "personalMouthpieces",
  "lighters",
  "brushes",
  "bong",
  "bongs",
  "bongJoints",
  "grinders"
] as const;

export type SeeAlsoLink = (typeof SEE_ALSO_LINKS)[number];

const BY_SLUG: Record<string, SeeAlsoLink[]> = {
  "budova-kalianu": ["hookah", "bowls", "flasks"],
  "yak-pochystyty-kalian": ["hookah", "brushes"],
  "yaku-chashu-vybraty": ["hookah", "bowls"],
  "yak-vybraty-kalian": ["hookah", "bowls", "hoses"],
  "yak-zibraty-kalian": ["hookah", "flasks", "hoses"],
  "zapravka-dlia-kalianu": ["hookah", "tobacco", "coal", "bowls"],
  "personalnyi-mundshtuk": ["hookah", "personalMouthpieces"],
  "shcho-take-kalaud": ["hookah", "kalouds"],
  "yake-vuhillia-vybraty": ["hookah", "coal"],
  "yak-rozpalyty-vuhillia": ["hookah", "coal", "lighters"],
  "yak-vybraty-kolbu": ["hookah", "flasks"],
  "yak-vybraty-bonh": ["bongs", "bongJoints", "bong"],
  "rozmir-shlifa-bonha": ["bongJoints", "bongs", "bong"],
  "yak-vybraty-hrynder": ["grinders", "bong"]
};

export const SEE_ALSO_ARTICLES = Object.keys(BY_SLUG);

const BY_CATEGORY: Record<ArticleCategory, SeeAlsoLink[]> = {
  hookah: ["hookah", "bowls"],
  coal: ["hookah", "coal"],
  accessory: ["hookah", "accessory"],
  tobacco: ["hookah"],
  general: ["hookah"]
};

export const articleSeeAlso = (
  slug: string,
  category: ArticleCategory
): SeeAlsoLink[] =>
  (Object.hasOwn(BY_SLUG, slug) ? BY_SLUG[slug] : BY_CATEGORY[category]) ?? [
    "hookah"
  ];
