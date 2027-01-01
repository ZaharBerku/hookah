import type { SeeAlsoLink } from "@/utils/seo/articleSeeAlso";
import type { ArticleFaq, ArticleLocale } from "@/utils/types/query/article";

import assemblyRuHtml from "./assembly/ru.html";
import assemblyRuData from "./assembly/ru.json";
import assemblyCss from "./assembly/styles.inline-css";
import assemblyUkHtml from "./assembly/uk.html";
import assemblyUkData from "./assembly/uk.json";
import bongRuHtml from "./bong/ru.html";
import bongRuData from "./bong/ru.json";
import bongCss from "./bong/styles.inline-css";
import bongUkHtml from "./bong/uk.html";
import bongUkData from "./bong/uk.json";
import drawRuHtml from "./draw/ru.html";
import drawRuData from "./draw/ru.json";
import drawCss from "./draw/styles.inline-css";
import drawUkHtml from "./draw/uk.html";
import drawUkData from "./draw/uk.json";
import heatRuHtml from "./heat/ru.html";
import heatRuData from "./heat/ru.json";
import heatCss from "./heat/styles.inline-css";
import heatUkHtml from "./heat/uk.html";
import heatUkData from "./heat/uk.json";
import { type GuideId, isGuideId } from "./ids";
import { GUIDE_META } from "./meta";
import purgeRuHtml from "./purge/ru.html";
import purgeRuData from "./purge/ru.json";
import purgeCss from "./purge/styles.inline-css";
import purgeUkHtml from "./purge/uk.html";
import purgeUkData from "./purge/uk.json";
import waterRuHtml from "./water/ru.html";
import waterRuData from "./water/ru.json";
import waterCss from "./water/styles.inline-css";
import waterUkHtml from "./water/uk.html";
import waterUkData from "./water/uk.json";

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
  water: {
    css: waterCss,
    uk: text(waterUkHtml, waterUkData),
    ru: text(waterRuHtml, waterRuData)
  },
  purge: {
    css: purgeCss,
    uk: text(purgeUkHtml, purgeUkData),
    ru: text(purgeRuHtml, purgeRuData)
  },
  heat: {
    css: heatCss,
    uk: text(heatUkHtml, heatUkData),
    ru: text(heatRuHtml, heatRuData)
  },
  assembly: {
    css: assemblyCss,
    uk: text(assemblyUkHtml, assemblyUkData),
    ru: text(assemblyRuHtml, assemblyRuData)
  },
  draw: {
    css: drawCss,
    uk: text(drawUkHtml, drawUkData),
    ru: text(drawRuHtml, drawRuData)
  },
  bong: {
    css: bongCss,
    uk: text(bongUkHtml, bongUkData),
    ru: text(bongRuHtml, bongRuData)
  }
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
