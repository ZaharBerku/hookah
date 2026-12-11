import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";

import { LOCALES, messages, pageTexts } from "./support/page-texts.mjs";
import {
  MAX_SIMILARITY,
  duplicates,
  pairKey
} from "./support/text-similarity.mjs";

const ALLOWLIST = new URL(
  "./support/text-uniqueness-allowlist.json",
  import.meta.url
);
const SHOWN = 10;

const RULES = {
  similarity: {
    what: `pages with more than ${MAX_SIMILARITY} of their 5-word runs in common`,
    // An edit nearby moves a ratio slightly; counts are exact.
    slack: 0.01
  },
  sentences: { what: "pages repeating sentences of 12+ words", slack: 0 },
  titles: { what: "pages with the same title", slack: 0 },
  descriptions: { what: "pages with the same meta description", slack: 0 }
};

const pages = await pageTexts();
const found = Object.fromEntries(
  LOCALES.map((locale) => [locale, duplicates(pages[locale])])
);
const scores = (locale, rule) =>
  Object.fromEntries(
    Object.entries(found[locale].violations[rule]).map(([pair, value]) => [
      pair,
      Array.isArray(value) ? value.length : value
    ])
  );

const worstFirst = (entries) =>
  entries.sort(([a, x], [b, y]) => y - x || a.localeCompare(b));

// Only removes and lowers entries; a missing file is recorded from scratch.
const updateAllowlist = () => {
  const old = existsSync(ALLOWLIST)
    ? JSON.parse(readFileSync(ALLOWLIST))
    : undefined;
  const next = {};
  for (const locale of LOCALES) {
    next[locale] = {};
    for (const rule of Object.keys(RULES)) {
      const current = scores(locale, rule);
      const kept = old
        ? Object.entries(old[locale][rule])
            .filter(([pair]) => pair in current)
            .map(([pair, score]) => [pair, Math.min(score, current[pair])])
        : Object.entries(current);
      next[locale][rule] = Object.fromEntries(worstFirst(kept));
    }
  }
  writeFileSync(ALLOWLIST, `${JSON.stringify(next, null, 2)}\n`);
};

if (process.env.UPDATE_ALLOWLIST) updateAllowlist();
const allowlist = JSON.parse(readFileSync(ALLOWLIST));

const example = (locale, rule, pair) => {
  const [id] = [found[locale].violations[rule][pair]].flat();
  const text = found[locale].textOf.get(id);
  return text ? `\n      "${text}"` : "";
};

for (const [rule, { what, slack }] of Object.entries(RULES)) {
  test(`no new ${what}`, () => {
    const failures = LOCALES.flatMap((locale) => {
      const allowed = allowlist[locale][rule];
      const worse = worstFirst(
        Object.entries(scores(locale, rule)).filter(
          ([pair, score]) => !(score <= allowed[pair])
        )
      );
      if (!worse.length) return [];
      return [
        `${locale}: ${worse.length} new or worse pairs, worst first:`,
        ...worse
          .slice(0, SHOWN)
          .map(
            ([pair, score]) =>
              `  ${pair}: ${score} (allowed ${allowed[pair] ?? "none"})${example(locale, rule, pair)}`
          )
      ];
    });
    assert.ok(!failures.length, `Rewrite these texts.\n${failures.join("\n")}`);
  });
}

test("the allowlist holds no entry that has been fixed", () => {
  const stale = LOCALES.flatMap((locale) =>
    Object.entries(RULES).flatMap(([rule, { slack }]) => {
      const current = scores(locale, rule);
      return Object.entries(allowlist[locale][rule])
        .filter(([pair, score]) => !(current[pair] >= score - slack))
        .map(
          ([pair, score]) =>
            `${locale} ${rule} ${pair}: ${score} is now ${current[pair] ?? "unique"}`
        );
    })
  );
  assert.ok(
    !stale.length,
    `Shrink the allowlist with UPDATE_ALLOWLIST=1 node --test tests/text-uniqueness.test.mjs\n${stale.slice(0, SHOWN).join("\n")}\n(${stale.length} in total)`
  );
});

const writtenBrands = (node, found = []) => {
  for (const [key, value] of Object.entries(node ?? {})) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    if (key === "Brands") {
      for (const [slug, entry] of Object.entries(value)) {
        if (entry.faq) found.push(slug);
      }
    } else writtenBrands(value, found);
  }
  return found;
};

test("every live brand page and written brand text is compared", () => {
  const live = JSON.parse(
    readFileSync(new URL("./fixtures/brand-pages.json", import.meta.url))
  );
  for (const locale of LOCALES) {
    const compared = pages[locale].map(({ path }) => path);
    assert.equal(new Set(compared).size, compared.length, "a page is repeated");
    // The unbranded hookah listing is noindex.
    const unread = live.filter(
      (path) => !compared.includes(`/${path}`) && path !== "hookah/hookah-store"
    );
    assert.deepEqual(unread, [], locale);
    const unlisted = writtenBrands(messages[locale]).filter(
      (slug) => !compared.some((path) => path.endsWith(`/${slug}`))
    );
    assert.deepEqual(
      unlisted,
      [],
      `${locale}: add to fixtures/brand-pages.json`
    );
  }
});

test("copied text between two pages is reported", () => {
  const sentence =
    "one two three four five six seven eight nine ten eleven twelve.";
  const page = (path, extra) => ({
    path,
    titles: ["Same title"],
    descriptions: [`Description of ${path}`],
    texts: [`[${sentence}](/uk/link) ${extra}`]
  });
  const { violations } = duplicates([
    page("/a", "Alpha."),
    page("/b", "Beta.")
  ]);
  const pair = pairKey("/b", "/a");
  assert.ok(violations.similarity[pair] > MAX_SIMILARITY);
  assert.equal(violations.sentences[pair].length, 1);
  assert.equal(violations.titles[pair].length, 1);
  assert.deepEqual(violations.descriptions, {});
});
