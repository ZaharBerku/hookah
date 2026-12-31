import type { SeeAlsoLink } from "@/utils/seo/articleSeeAlso";
import type { ArticleFaq, ArticleLocale } from "@/utils/types/query/article";

import assemblyCss from "./assembly/styles.inline-css";
import assemblyHtml from "./assembly/uk.html";
import assemblyData from "./assembly/uk.json";
import bongCss from "./bong/styles.inline-css";
import bongHtml from "./bong/uk.html";
import bongData from "./bong/uk.json";
import drawCss from "./draw/styles.inline-css";
import drawHtml from "./draw/uk.html";
import drawData from "./draw/uk.json";
import heatCss from "./heat/styles.inline-css";
import heatHtml from "./heat/uk.html";
import heatData from "./heat/uk.json";
import { type GuideId, isGuideId } from "./ids";
import { GUIDE_META } from "./meta";
import purgeCss from "./purge/styles.inline-css";
import purgeHtml from "./purge/uk.html";
import purgeData from "./purge/uk.json";
import waterCss from "./water/styles.inline-css";
import waterHtml from "./water/uk.html";
import waterData from "./water/uk.json";

export type GuideContent = {
  id: GuideId;
  html: string;
  css: string;
  faq: ArticleFaq[];
  strings: unknown;
  seeAlso: readonly SeeAlsoLink[];
};

type GuideText = Pick<GuideContent, "html" | "faq" | "strings">;
type GuideSource = { css: string } & Partial<Record<ArticleLocale, GuideText>>;

const text = (
  html: string,
  { faq, strings }: Pick<GuideText, "faq" | "strings">
): GuideText => ({ html, faq, strings });

const SOURCES: Record<GuideId, GuideSource> = {
  water: { css: waterCss, uk: text(waterHtml, waterData) },
  purge: { css: purgeCss, uk: text(purgeHtml, purgeData) },
  heat: { css: heatCss, uk: text(heatHtml, heatData) },
  assembly: { css: assemblyCss, uk: text(assemblyHtml, assemblyData) },
  draw: { css: drawCss, uk: text(drawHtml, drawData) },
  bong: { css: bongCss, uk: text(bongHtml, bongData) }
};

export const guideContent = (
  guide: string | null | undefined,
  locale: ArticleLocale
): GuideContent | null => {
  if (!isGuideId(guide)) return null;
  const { css, [locale]: localized } = SOURCES[guide];
  if (!localized) return null;
  return { id: guide, css, ...localized, seeAlso: GUIDE_META[guide].seeAlso };
};
