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
