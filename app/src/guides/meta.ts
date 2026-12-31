import type { ArticleTopic, SeeAlsoLink } from "@/utils/seo/articleSeeAlso";

import { type GuideId, isGuideId } from "./ids";

type GuideMeta = { topic: ArticleTopic; seeAlso: readonly SeeAlsoLink[] };

export const GUIDE_META: Record<GuideId, GuideMeta> = {
  water: { topic: "hookah", seeAlso: ["hookah", "flasks"] },
  purge: { topic: "hookah", seeAlso: ["hookah", "brushes"] },
  heat: { topic: "coal", seeAlso: ["hookah", "kalouds", "coal"] },
  assembly: { topic: "hookah", seeAlso: ["hookah", "flasks", "hoses"] },
  draw: { topic: "hookah", seeAlso: ["hookah", "hoses", "brushes"] },
  bong: { topic: "bong", seeAlso: ["bongs", "bongJoints", "bong"] }
};

export const guideMeta = (guide: string | null | undefined) =>
  isGuideId(guide) ? GUIDE_META[guide] : undefined;
