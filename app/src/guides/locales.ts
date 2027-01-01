import type { ArticleLocale } from "@/utils/types/query/article";

import { type GuideId, isGuideId } from "./ids";

export const GUIDE_LOCALES: Record<GuideId, readonly ArticleLocale[]> = {
  water: ["uk", "ru"],
  purge: ["uk", "ru"],
  heat: ["uk", "ru"],
  assembly: ["uk", "ru"],
  draw: ["uk", "ru"],
  bong: ["uk", "ru"]
};

export const hasGuideContent = (
  guide: string | null | undefined,
  locale: ArticleLocale
): boolean => isGuideId(guide) && GUIDE_LOCALES[guide].includes(locale);
