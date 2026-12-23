import assert from "node:assert/strict";
import { test } from "node:test";

import { KEPT_RU_TYPE_TITLES } from "./support/kept-type-titles.mjs";
import { LOCALES, messages } from "./support/page-texts.mjs";
import { words } from "./support/text-similarity.mjs";

// Types still waiting for their texts in both languages.
export const PENDING = new Set([]);

const EXCEPTIONS = {
  "Bong.Types.bonhy": {
    reason:
      "the pinned H1 has a buying word and the guide opens with the intro",
    buyingHeading: true,
    introInGuide: true
  }
};

const carrier = { uk: "Новою поштою", ru: "Новой почтой" };
const buyingWords = (text) => text.match(/купи|купу|покупа/giu)?.length ?? 0;
const nonEmpty = (text) => typeof text === "string" && text.trim().length > 0;

function checkMetadata(meta, locale, keptTitle = false) {
  const keys = [
    "title",
    "description",
    ...(keptTitle && meta?.titleWithPrice === undefined
      ? []
      : ["titleWithPrice"]),
    "descriptionWithPrice"
  ];
  for (const key of keys) {
    assert.ok(
      nonEmpty(meta?.[key]),
      `Metadata.${key} must be a non-empty string`
    );
    if (key.endsWith("WithPrice"))
      assert.ok(meta[key].includes("{price}"), `Metadata.${key} needs {price}`);
  }
  for (const key of keys) {
    const text = meta[key].replaceAll("{price}", "99999");
    const description = key.startsWith("description");
    const length = text.length;
    if (description) {
      assert.ok(
        length >= 120 && length <= 160,
        `Metadata.${key} length ${length} outside 120–160`
      );
      assert.ok(
        text.includes(carrier[locale]),
        `Metadata.${key} needs ${carrier[locale]}`
      );
    } else {
      assert.ok(length <= 65, `Metadata.${key} length ${length} exceeds 65`);
    }
    if (description || !keptTitle)
      assert.equal(buyingWords(text), 1, `Metadata.${key} buying word count`);
  }
}

function checkPage(entry, locale, exception, keptTitle) {
  const { title, Metadata, intro, sections, faq, faqTitle } = entry;
  checkMetadata(Metadata, locale, keptTitle);
  assert.ok(nonEmpty(title), "missing H1");
  assert.equal(
    buyingWords(title),
    exception?.buyingHeading ? 1 : 0,
    "H1 buying word count"
  );
  if (exception?.introInGuide) {
    assert.ok(sections?.[0]?.paragraphs?.some(nonEmpty), "missing guide intro");
  } else {
    assert.ok(
      Array.isArray(intro) && intro.length && intro.every(nonEmpty),
      "missing intro sentences"
    );
    const count = words(intro.join(" ")).length;
    assert.ok(
      count >= 30 && count <= 60,
      `intro has ${count} words, expected 30–60`
    );
  }
  assert.ok(
    Array.isArray(sections) && sections.length >= 2,
    "expected at least two sections"
  );
  assert.equal(
    sections[0].title,
    undefined,
    "the opening section must be untitled"
  );
  const headings = new Set([title.trim()]);
  for (const section of sections.slice(1)) {
    assert.ok(nonEmpty(section.title), "missing section heading");
    const heading = section.title.trim();
    assert.ok(!headings.has(heading), `repeated heading: ${heading}`);
    headings.add(heading);
  }
  assert.ok(
    Array.isArray(faq) && faq.length >= 3 && faq.length <= 6,
    "expected 3–6 FAQ items"
  );
  assert.ok(
    nonEmpty(faqTitle) && faqTitle.trim() !== title.trim(),
    "FAQ needs its own heading"
  );
  assert.doesNotMatch(
    JSON.stringify([intro, sections, faq]),
    /\d+\s?грн|₴/iu,
    "fixed price"
  );
}

const types = (locale) =>
  Object.fromEntries(
    ["Accessory", "Coal", "Bong"].flatMap((category) =>
      Object.entries(messages[locale][category].Types)
        .filter(([slug]) => category !== "Coal" || slug !== "list")
        .map(([slug, entry]) => [`${category}.Types.${slug}`, entry])
    )
  );
const pages = Object.fromEntries(
  LOCALES.map((locale) => [locale, types(locale)])
);

test("every pending type exists in both locales and still needs text changes", () => {
  for (const key of PENDING) {
    for (const locale of LOCALES)
      assert.ok(nonEmpty(pages[locale][key]?.title), `${locale} ${key}`);
    assert.throws(
      () => {
        for (const locale of LOCALES)
          checkPage(pages[locale][key], locale, EXCEPTIONS[key]);
      },
      assert.AssertionError,
      `Remove ${key} from PENDING: both locales meet the contract`
    );
  }
});

for (const key of new Set(
  LOCALES.flatMap((locale) => Object.keys(pages[locale]))
)) {
  if (PENDING.has(key)) continue;
  const exception = EXCEPTIONS[key];
  for (const locale of LOCALES) {
    const keptTitle = locale === "ru" && KEPT_RU_TYPE_TITLES.has(key);
    test(`${locale} ${key} meets the type page contract${exception ? ` (${exception.reason})` : ""}${keptTitle ? " (title kept from production)" : ""}`, () => {
      checkPage(pages[locale][key], locale, exception, keptTitle);
    });
  }
  test(`${key} has matching section and FAQ counts`, () => {
    for (const field of ["sections", "faq"])
      assert.equal(
        pages.uk[key][field]?.length,
        pages.ru[key][field]?.length,
        field
      );
  });
}
