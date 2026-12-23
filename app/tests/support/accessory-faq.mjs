import assert from "node:assert/strict";

import { adviseUnless } from "./advisories.mjs";

export function checkAccessoryFaq(faq, locale, type, brand) {
  const where = `${locale} Accessory.Types.${type}${brand ? `.Brands.${brand}` : ""}`;
  assert.ok(Array.isArray(faq) && faq.length > 0, `${where} FAQ`);
  adviseUnless(
    faq.length >= 3 && (!brand || faq.length <= 4),
    "faq-size",
    where,
    `${faq.length} questions (guide: ${brand ? "3–4" : "at least 3"})`
  );
}
