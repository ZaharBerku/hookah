import { appendFileSync } from "node:fs";

export function advise(rule, where, detail) {
  const file = process.env.SEO_ADVISORIES_FILE;
  if (!file) return;
  try {
    appendFileSync(file, `${JSON.stringify({ rule, where, detail })}\n`);
  } catch (error) {
    console.error("Cannot write SEO advisories:", error.message);
  }
}

export function adviseUnless(condition, rule, where, detail) {
  if (!condition) advise(rule, where, detail);
}

export function adviseDetails(rule, where, ...details) {
  const detail = details.filter(Boolean).join("; ");
  if (detail) advise(rule, where, detail);
}

export const DELIVERY_FACT_PATTERNS = {
  uk: [
    /самовивіз/gi,
    /(?<!\p{L})[ув]\s+день\s+замовлення/giu,
    /безкоштовн\p{L}*\s+доставк/giu
  ],
  ru: [
    /самовывоз/gi,
    /(?<!\p{L})[ув]\s+день\s+заказа/giu,
    /бесплатн\p{L}*\s+доставк/giu
  ]
};

export function adviseFacts(where, text, patterns) {
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const start = match.index;
      const end = start + match[0].length;
      const before = text.slice(Math.max(0, start - 80), start);
      const after = text.slice(end, end + 80);
      advise("fact-check", where, `${before}**${match[0]}**${after}`.trim());
    }
  }
}
