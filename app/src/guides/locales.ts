import type { ArticleLocale } from "@/utils/types/query/article";

import { type GuideId, isGuideId } from "./ids";

export const GUIDE_LOCALES: Record<GuideId, readonly ArticleLocale[]> = {
  water: ["uk"],
  purge: ["uk"],
  heat: ["uk"],
  assembly: ["uk"],
  draw: ["uk"],
  bong: ["uk"]
};

export const hasGuideContent = (
  guide: string | null | undefined,
  locale: ArticleLocale
): guide is GuideId =>
  isGuideId(guide) && GUIDE_LOCALES[guide].includes(locale);
