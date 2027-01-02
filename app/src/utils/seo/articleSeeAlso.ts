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
  "grinders",
  "pipes",
  "pod",
  "podSystems",
  "cartridges",
  "stormBrushes",
  "yahyaBrushes",
  "yahyaMouthpieces",
  "hornetMouthpieces",
  "amsterdamBongs",
  "boostBongs",
  "graceGlassAdapters",
  "amsterdamStems",
  "champHighGrinders",
  "mistiqGrinders",
  "stormCleaners",
  "boostPrecooler",
  "graceGlassPercolators",
  "mistiqPercolators",
  "mistiqGravityBong",
  "amsterdamBowls",
  "amsterdamPipes",
  "mistiqPocketGrinders",
  "elfBarPods",
  "vaporessoPods"
] as const;

export type SeeAlsoLink = (typeof SEE_ALSO_LINKS)[number];

const BY_SLUG: Record<string, SeeAlsoLink[]> = {
  "budova-kalianu": ["hookah", "bowls", "flasks"],
  "yak-pochystyty-kalian": [
    "hookah",
    "brushes",
    "stormBrushes",
    "yahyaBrushes"
  ],
  "yaku-chashu-vybraty": ["hookah", "bowls"],
  "yak-vybraty-kalian": ["hookah", "bowls", "hoses"],
  "yak-zibraty-kalian": ["hookah", "flasks", "hoses"],
  "zapravka-dlia-kalianu": ["hookah", "tobacco", "coal", "bowls"],
  "yak-kuryty-kalian": ["hookah", "coal", "personalMouthpieces"],
  "chomu-kalian-ne-tiahne": ["hookah", "hoses", "brushes"],
  "kalian-bez-nikotynu": ["tobacco", "hookah", "coal"],
  "personalnyi-mundshtuk": [
    "hookah",
    "personalMouthpieces",
    "yahyaMouthpieces",
    "hornetMouthpieces"
  ],
  "shcho-take-kalaud": ["hookah", "kalouds"],
  "yake-vuhillia-vybraty": ["hookah", "coal"],
  "yak-rozpalyty-vuhillia": ["hookah", "coal", "lighters"],
  "yak-vybraty-kolbu": ["hookah", "flasks"],
  "yak-vybraty-bonh": [
    "bongs",
    "amsterdamBongs",
    "boostBongs",
    "bongJoints",
    "bong"
  ],
  "rozmir-shlifa-bonha": [
    "bongJoints",
    "graceGlassAdapters",
    "amsterdamStems",
    "bongs",
    "bong"
  ],
  "yak-vybraty-hrynder": [
    "grinders",
    "champHighGrinders",
    "mistiqGrinders",
    "bong"
  ],
  "yak-chystyty-bonh": [
    "bongs",
    "stormCleaners",
    "boostPrecooler",
    "bongJoints",
    "bong"
  ],
  "perkolyator-u-bonhu": [
    "bongs",
    "graceGlassPercolators",
    "mistiqPercolators",
    "bongJoints",
    "bong"
  ],
  "shcho-take-vodnyk": [
    "bongs",
    "mistiqGravityBong",
    "bongJoints",
    "amsterdamBowls",
    "bong"
  ],
  "yak-vybraty-trubku": [
    "pipes",
    "amsterdamPipes",
    "grinders",
    "mistiqPocketGrinders",
    "bong"
  ],
  "yaku-pod-systemu-kupyty": ["podSystems", "cartridges", "pod"],
  "vaporesso-eco-nano-2-chy-pro": ["podSystems", "pod"],
  "elf-bar-elfx-kartrydzhi": ["cartridges", "podSystems", "pod"],
  "yak-zapravyty-podik": [
    "cartridges",
    "podSystems",
    "elfBarPods",
    "vaporessoPods",
    "pod"
  ],
  "elektronnyi-kalian": ["hookah", "bowls", "podSystems"],
  "yak-zrobyty-kalian": ["hookah", "flasks", "hoses"],
  "shcho-take-dyfuzor": ["hookah", "accessory", "flasks"],
  "shcho-take-podik": ["podSystems", "cartridges", "pod"],
  "skilky-koshtuie-podik": ["podSystems", "cartridges", "pod"],
  "hrynder-svoimy-rukamy": ["grinders", "bong"]
};

export const SEE_ALSO_ARTICLES = Object.keys(BY_SLUG);

export type ArticleTopic =
  | "hookah"
  | "accessory"
  | "coal"
  | "tobacco"
  | "bong"
  | "pod";

export const ARTICLE_TOPICS: Record<string, ArticleTopic> = {
  "budova-kalianu": "hookah",
  "yak-zibraty-kalian": "hookah",
  "yak-pochystyty-kalian": "hookah",
  "yak-vybraty-kalian": "hookah",
  "yak-kuryty-kalian": "hookah",
  "chomu-kalian-ne-tiahne": "hookah",
  "shcho-take-kalaud": "accessory",
  "personalnyi-mundshtuk": "accessory",
  "yak-vybraty-kolbu": "accessory",
  "yaku-chashu-vybraty": "accessory",
  "yak-rozpalyty-vuhillia": "coal",
  "yake-vuhillia-vybraty": "coal",
  "zapravka-dlia-kalianu": "tobacco",
  "kalian-bez-nikotynu": "tobacco",
  "yak-vybraty-bonh": "bong",
  "rozmir-shlifa-bonha": "bong",
  "yak-vybraty-hrynder": "bong",
  "yak-chystyty-bonh": "bong",
  "perkolyator-u-bonhu": "bong",
  "shcho-take-vodnyk": "bong",
  "yak-vybraty-trubku": "bong",
  "yaku-pod-systemu-kupyty": "pod",
  "vaporesso-eco-nano-2-chy-pro": "pod",
  "elf-bar-elfx-kartrydzhi": "pod",
  "yak-zapravyty-podik": "pod",
  "elektronnyi-kalian": "hookah",
  "yak-zrobyty-kalian": "hookah",
  "shcho-take-dyfuzor": "accessory",
  "shcho-take-podik": "pod",
  "skilky-koshtuie-podik": "pod",
  "hrynder-svoimy-rukamy": "bong"
};

export const NEAREST_TOPICS: Record<ArticleTopic, ArticleTopic[]> = {
  hookah: ["accessory", "tobacco", "coal"],
  accessory: ["hookah", "coal", "tobacco"],
  coal: ["accessory", "hookah", "tobacco"],
  tobacco: ["hookah", "accessory", "coal"],
  bong: [],
  pod: []
};

// Borrowed from only when no other article shares the topic.
export const LAST_RESORT_TOPICS: Record<ArticleTopic, ArticleTopic[]> = {
  hookah: [],
  accessory: [],
  coal: [],
  tobacco: [],
  bong: ["accessory", "hookah", "coal", "tobacco", "pod"],
  pod: ["accessory", "hookah", "coal", "tobacco", "bong"]
};

export const articleTopic = (
  slug: string,
  category: ArticleCategory
): ArticleTopic | undefined =>
  Object.hasOwn(ARTICLE_TOPICS, slug)
    ? ARTICLE_TOPICS[slug]
    : category === "general"
      ? undefined
      : category;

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
