import { appendFileSync } from "node:fs";

export function advise(rule, where, detail) {
  const file = process.env.SEO_ADVISORIES_FILE;
  if (!file) return;
  try {
    appendFileSync(file, `${JSON.stringify({ rule, where, detail })}\n`);
  } catch {
    // Advisories are best-effort and must never fail a test run.
  }
}

export function adviseUnless(condition, rule, where, detail) {
  if (!condition) advise(rule, where, detail);
}

export function adviseDetails(rule, where, ...details) {
  const detail = details.filter(Boolean).join("; ");
  if (detail) advise(rule, where, detail);
}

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
