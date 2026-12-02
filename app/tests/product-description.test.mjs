import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const { markdownSummary, productMetaDescription } = createLoader({})(
  resolve(src, "utils/seo/productDescription.ts")
);

const aroma = [
  "## Шахта кальяну Aroma Mike Журавлинний — висока шахта для м'якого охолодженого диму",
  "**Шахта кальяну Aroma Mike Журавлинний** — висока шахта для кальяну від українського бренду Aroma. Висота шахти 57 см, матеріал — нержавіюча сталь, діаметр внутрішньої трубки 14 мм.",
  "### Основні характеристики шахти Aroma Mike:",
  "- **Матеріал:** нержавіюча сталь."
].join("\n\n");

test("the summary is the first prose paragraph without markup", () => {
  const summary = markdownSummary(aroma);
  assert.ok(
    summary.startsWith(
      "Шахта кальяну Aroma Mike Журавлинний — висока шахта для кальяну"
    )
  );
  assert.ok(!summary.includes("**"));
  assert.ok(summary.length <= 160);
  assert.ok(summary.endsWith("…"));
  assert.ok(!/\s…$/.test(summary));
});

test("short paragraphs stay whole and links keep their text", () => {
  assert.equal(
    markdownSummary("Buy [Gramm](https://example.com) _now_.\nSecond line."),
    "Buy Gramm now. Second line."
  );
});

test("a short first paragraph is joined with the next one", () => {
  assert.equal(
    markdownSummary(
      "Flow Orange (100 g).\n\n- list\n\nMade of Virginia leaves."
    ),
    "Flow Orange (100 g). Made of Virginia leaves."
  );
});

test("headings and lists alone give no summary", () => {
  assert.equal(markdownSummary("## Title\n\n- item\n- item"), "");
  assert.equal(markdownSummary(""), "");
  assert.equal(markdownSummary(null), "");
});

test("the plain description is used when there is no markdown", () => {
  assert.equal(
    productMetaDescription(
      { descriptionMarkdown: "", descriptions: "Flow Pineapple.\n\nMore." },
      "template"
    ),
    "Flow Pineapple. More."
  );
  assert.equal(
    productMetaDescription(
      { descriptionMarkdown: aroma, descriptions: "Old text." },
      "template"
    ),
    markdownSummary(aroma)
  );
});

test("the template is used when a product has no description", () => {
  assert.equal(productMetaDescription({}, "template"), "template");
  assert.equal(productMetaDescription(undefined, "template"), "template");
  assert.notEqual(
    productMetaDescription({ descriptionMarkdown: aroma }, "template"),
    "template"
  );
});
