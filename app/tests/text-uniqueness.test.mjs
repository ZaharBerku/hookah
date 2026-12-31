import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { test } from "node:test";

import { appRequire } from "./support/load-tsx.mjs";
import { LOCALES, messages, pageTexts } from "./support/page-texts.mjs";
import {
  MAX_SIMILARITY,
  SHINGLE_SIZE,
  duplicates,
  isFixed,
  pairKey,
  shrink,
  unallowed,
  words
} from "./support/text-similarity.mjs";

const ALLOWLIST = new URL(
  "./support/text-uniqueness-allowlist.json",
  import.meta.url
);
const BOILERPLATE = JSON.parse(
  readFileSync(new URL("./support/shared-boilerplate.json", import.meta.url))
);
const SHOWN = 10;

const RULES = {
  similarity: {
    what: `pages with more than ${MAX_SIMILARITY} of their 5-word runs in common`,
    // An edit nearby moves a ratio slightly; repeated texts must match exactly.
    slack: 0.01
  },
  sentences: { what: "pages repeating sentences of 12+ words", slack: 0 },
  titles: { what: "pages with the same title", slack: 0 },
  descriptions: { what: "pages with the same meta description", slack: 0 }
};

const pages = await pageTexts();
const found = Object.fromEntries(
  LOCALES.map((locale) => [locale, duplicates(pages[locale], BOILERPLATE)])
);
const current = (locale, rule) => found[locale].violations[rule];

const size = (value) => (Array.isArray(value) ? value.length : value);
const worstFirst = (entries) =>
  entries.sort(([a, x], [b, y]) => size(y) - size(x) || a.localeCompare(b));

const readAllowlist = () =>
  existsSync(ALLOWLIST) ? JSON.parse(readFileSync(ALLOWLIST)) : undefined;

const writeAllowlist = async (list) => {
  for (const rules of Object.values(list)) {
    for (const [rule, pairs] of Object.entries(rules)) {
      rules[rule] = Object.fromEntries(worstFirst(Object.entries(pairs)));
    }
  }
  const prettier = appRequire("prettier");
  writeFileSync(
    ALLOWLIST,
    await prettier.format(JSON.stringify(list), { parser: "json" })
  );
};

// Only removes and lowers entries; a missing file is recorded from scratch.
const updateAllowlist = async () => {
  const old = readAllowlist();
  const next = {};
  for (const locale of LOCALES) {
    next[locale] = {};
    for (const rule of Object.keys(RULES)) {
      next[locale][rule] = old
        ? Object.fromEntries(
            Object.entries(old[locale][rule])
              .map(([pair, allowed]) => [
                pair,
                shrink(allowed, current(locale, rule)[pair])
              ])
              .filter(([, kept]) => kept !== undefined)
          )
        : { ...current(locale, rule) };
    }
  }
  await writeAllowlist(next);
};

// The one way to add to the allowlist: named pairs, announced in the output.
const allowPairs = async (request) => {
  const list = readAllowlist();
  for (const item of request.split(",")) {
    const [a, b] = item.split("|").map((path) => path.trim());
    assert.ok(a && b, `ALLOW_NEW_PAIR expects <pageA>|<pageB>, got "${item}"`);
    const pair = pairKey(a, b);
    let added = 0;
    for (const locale of LOCALES) {
      for (const rule of Object.keys(RULES)) {
        const value = current(locale, rule)[pair];
        if (value === undefined) continue;
        if (!unallowed(value, list[locale][rule][pair]).length) continue;
        list[locale][rule][pair] = value;
        added++;
        console.warn(
          `WARNING: allowing duplicate text, ${locale} ${rule} ${pair}`
        );
      }
    }
    assert.ok(added, `ALLOW_NEW_PAIR: nothing new to allow for ${pair}`);
  }
  await writeAllowlist(list);
};

if (process.env.UPDATE_ALLOWLIST) await updateAllowlist();
if (process.env.ALLOW_NEW_PAIR) await allowPairs(process.env.ALLOW_NEW_PAIR);
const allowlist = readAllowlist();

const example = (locale, [id]) => {
  const text = found[locale].textOf.get(id);
  return text ? `\n      "${text}"` : "";
};

for (const [rule, { what }] of Object.entries(RULES)) {
  test(`no new ${what}`, () => {
    const failures = LOCALES.flatMap((locale) => {
      const allowed = allowlist[locale][rule];
      const worse = worstFirst(
        Object.entries(current(locale, rule))
          .map(([pair, value]) => [pair, unallowed(value, allowed[pair])])
          .filter(([, extra]) => extra.length)
          .map(([pair, extra]) => [
            pair,
            rule === "similarity" ? extra[0] : extra
          ])
      );
      if (!worse.length) return [];
      return [
        `${locale}: ${worse.length} new or worse pairs, worst first:`,
        ...worse
          .slice(0, SHOWN)
          .map(([pair, value]) =>
            Array.isArray(value)
              ? `  ${pair}: ${value.length} not allowed${example(locale, value)}`
              : `  ${pair}: ${value} (allowed ${allowed[pair] ?? "none"})`
          )
      ];
    });
    assert.ok(!failures.length, `Rewrite these texts.\n${failures.join("\n")}`);
  });
}

test("the allowlist holds no entry that has been fixed", () => {
  const stale = LOCALES.flatMap((locale) =>
    Object.entries(RULES).flatMap(([rule, { slack }]) =>
      Object.entries(allowlist[locale][rule])
        .filter(([pair, allowed]) =>
          isFixed(allowed, current(locale, rule)[pair], slack)
        )
        .map(([pair]) => `${locale} ${rule} ${pair}`)
    )
  );
  assert.ok(
    !stale.length,
    `Shrink the allowlist with UPDATE_ALLOWLIST=1 node --test tests/text-uniqueness.test.mjs\n${stale.slice(0, SHOWN).join("\n")}\n(${stale.length} in total)`
  );
});

test("every shared boilerplate entry is a phrase two pages use", () => {
  const texts = LOCALES.flatMap((locale) => pages[locale]).map((page) =>
    page.texts.map((text) => ` ${words(text).join(" ")} `)
  );
  const useless = BOILERPLATE.filter((entry) => {
    const phrase = words(entry);
    const needle = ` ${phrase.join(" ")} `;
    return (
      phrase.length < SHINGLE_SIZE ||
      texts.filter((blocks) => blocks.some((text) => text.includes(needle)))
        .length < 2
    );
  });
  assert.deepEqual(useless, []);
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

const bodyTexts = (node, path = [], body = false) => {
  if (typeof node === "string") {
    return body ? [{ key: path.join("."), text: node }] : [];
  }
  return Object.entries(node ?? {}).flatMap(([key, value]) =>
    bodyTexts(
      value,
      [...path, key],
      body ||
        key === "paragraphs" ||
        key === "subtitle" ||
        (key === "items" && value !== null && typeof value === "object")
    )
  );
};

test("body texts include items collections but skip UI labels", () => {
  const texts = bodyTexts({
    dialog: { items: "Order contents" },
    section: { items: ["List entry", { items: "Nested entry" }] },
    details: { items: { first: "Named entry" } },
    paragraphs: ["Paragraph"],
    faq: [{ subtitle: "Answer" }]
  });
  assert.deepEqual(texts, [
    { key: "section.items.0", text: "List entry" },
    { key: "section.items.1.items", text: "Nested entry" },
    { key: "details.items.first", text: "Named entry" },
    { key: "paragraphs.0", text: "Paragraph" },
    { key: "faq.0.subtitle", text: "Answer" }
  ]);
});

test("every written paragraph and answer is on a compared page", () => {
  for (const locale of LOCALES) {
    const compared = new Set(pages[locale].flatMap(({ texts }) => texts));
    const unread = bodyTexts(messages[locale]).filter(
      ({ key, text }) =>
        // Every pod city writes its own answers, so the template's go unused.
        !key.startsWith("Pod.CityPage.faq.") &&
        !/\{\w/.test(text) &&
        !compared.has(text.replace(/<\/?\w+>/g, ""))
    );
    assert.deepEqual(
      unread.map(({ key }) => key),
      [],
      `${locale}: add these to support/page-texts.mjs`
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

test("a repeated sentence is allowed by its text, not by the count", () => {
  assert.deepEqual(unallowed(["new"], ["old"]), ["new"]);
  assert.deepEqual(unallowed(["old"], ["old", "gone"]), []);
  assert.equal(isFixed(["old", "gone"], ["old"], 0), true);
  assert.deepEqual(shrink(["old", "gone"], ["old", "new"]), ["old"]);
  assert.equal(shrink(["gone"], ["new"]), undefined);
});

test("shared boilerplate counts for neither runs nor sentences", () => {
  const boilerplate =
    "Payment is cash on delivery or a card transfer after the manager calls.";
  const page = (path, own) => ({
    path,
    titles: [path],
    descriptions: [path],
    texts: [`${boilerplate} ${own}`]
  });
  const pages = [
    page("/a", "Glass bowls for long evening sessions."),
    page("/b", "Steel shafts that survive a trip outdoors.")
  ];
  assert.ok(duplicates(pages).violations.sentences["/a | /b"]);
  const { violations } = duplicates(pages, [boilerplate]);
  assert.deepEqual(violations.similarity, {});
  assert.deepEqual(violations.sentences, {});
});
