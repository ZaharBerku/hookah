import assert from "node:assert/strict";
import { test } from "node:test";

import { KEPT_RU_TYPE_TITLES } from "./support/kept-type-titles.mjs";
import { LOCALES, messages } from "./support/page-texts.mjs";
import { words } from "./support/text-similarity.mjs";

const EXCEPTIONS = {
  "Accessory.Types.rozpaliuvachi-dlia-vuhillia": {
    reason: "the group includes gas, electric heaters and pumps",
    titles: {
      uk: {
        title: "Розпалювач для вугілля кальяну: плитки й пальники",
        titleWithPrice:
          "Розпалювач для вугілля кальяну, плитки й газ — від {price} грн"
      },
      ru: {
        title: "Раскуриватель для кальяна: плитка (печка) для углей",
        titleWithPrice:
          "Раскуриватель для кальяна, плитка для углей и газ — от {price} грн"
      }
    }
  },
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

function checkMetadata(meta, locale, keptTitle, pinnedTitles) {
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
    if (!description && pinnedTitles) {
      assert.equal(meta[key], pinnedTitles[key], `Metadata.${key}`);
    } else if (description || !keptTitle)
      assert.equal(buyingWords(text), 1, `Metadata.${key} buying word count`);
  }
}

function checkPage(entry, locale, exception, keptTitle) {
  const { title, Metadata, intro, sections, faq, faqTitle } = entry;
  checkMetadata(Metadata, locale, keptTitle, exception?.titles?.[locale]);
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
    Array.isArray(faq) && faq.length >= 3 && faq.length <= 7,
    "expected 3–7 FAQ items"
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

for (const key of new Set(
  LOCALES.flatMap((locale) => Object.keys(pages[locale]))
)) {
  const exception = EXCEPTIONS[key];
  for (const locale of LOCALES) {
    const keptTitle = locale === "ru" && KEPT_RU_TYPE_TITLES.has(key);
    test(`${locale} ${key} meets the type page contract${exception ? ` (${exception.reason})` : ""}${keptTitle ? " (pinned title)" : ""}`, () => {
      checkPage(pages[locale][key], locale, exception, keptTitle);
    });
  }
  const kept = KEPT_RU_TYPE_TITLES.get(key);
  if (kept)
    test(`ru ${key} keeps its pinned title and H1`, () => {
      const entry = pages.ru[key];
      assert.equal(entry.Metadata.title, kept.title, "Metadata.title");
      assert.equal(
        entry.Metadata.titleWithPrice,
        kept.titleWithPrice,
        "Metadata.titleWithPrice"
      );
      assert.equal(entry.title, kept.h1, "H1");
    });
  test(`${key} has matching section and FAQ counts`, () => {
    for (const field of ["sections", "faq"])
      assert.equal(
        pages.uk[key][field]?.length,
        pages.ru[key][field]?.length,
        field
      );
  });
}

test("every kept ru title belongs to a type page", () => {
  for (const key of KEPT_RU_TYPE_TITLES.keys())
    assert.ok(pages.ru[key], `${key} is not a type page`);
});
