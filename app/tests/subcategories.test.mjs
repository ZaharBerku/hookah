import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({});
const { SUBTYPES, isSubtypeOf, subtypeSlugs } = load(
  resolve(src, "utils/catalog/subtypes.ts")
);
const { getListingSubtypeMessages } = load(
  resolve(src, "utils/catalog/listingType.ts")
);

const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(
        new URL(`../messages/${locale}.json`, import.meta.url),
        "utf8"
      )
    )
  ])
);

const registered = Object.entries(SUBTYPES).flatMap(([type, slugs]) =>
  slugs.map((slug) => [type, slug])
);

test("the registry lists the bowl sub-categories in menu order", () => {
  assert.deepEqual(subtypeSlugs("chasha"), [
    "hlyniani",
    "elektronni",
    "sylikonovi"
  ]);
  assert.deepEqual(subtypeSlugs("kolbi"), []);
  assert.deepEqual(subtypeSlugs("__proto__"), []);
  assert.deepEqual(subtypeSlugs("constructor"), []);
});

test("registry slugs match the messages in both locales", () => {
  for (const [locale, catalog] of Object.entries(messages)) {
    for (const [type, slug] of registered) {
      const entry = catalog.Accessory.Types[type]?.Subtypes?.[slug];
      assert.equal(typeof entry?.title, "string", `${locale} ${type}/${slug}`);
      assert.equal(
        typeof entry?.Metadata?.title,
        "string",
        `${locale} ${type}/${slug} metadata`
      );
    }
  }
});

const linkSegments = (items) =>
  (items ?? []).flatMap((item) => [
    ...(typeof item.link === "string"
      ? [item.link.split("/").filter(Boolean).at(-1)]
      : []),
    ...linkSegments(item.list)
  ]);

test("subtype slugs never collide with brand or type slugs", () => {
  const subtypeSet = new Set(registered.map(([, slug]) => slug));
  for (const catalog of Object.values(messages)) {
    const taken = [
      ...Object.keys(catalog.Hookah?.Brands ?? {}),
      ...Object.keys(catalog.Tobacco?.Brands ?? {}),
      ...Object.keys(catalog.Coal?.Brands ?? {}),
      ...Object.keys(catalog.Coal?.Types ?? {}),
      ...Object.keys(catalog.Accessory.Types),
      ...Object.values(catalog.Accessory.Types).flatMap((entry) =>
        Object.keys(entry?.Brands ?? {})
      ),
      ...linkSegments(catalog.Nav.menu)
    ];
    assert.ok(taken.length > 0);
    for (const slug of taken) {
      assert.ok(!subtypeSet.has(slug), `${slug} is also a sub-category`);
    }
  }
});

test("isSubtypeOf rejects other types and prototype keys", () => {
  assert.equal(isSubtypeOf("chasha", "hlyniani"), true);
  assert.equal(isSubtypeOf("chasha", "elektronni"), true);
  assert.equal(isSubtypeOf("chasha", "sylikonovi"), true);
  assert.equal(isSubtypeOf("kolbi", "hlyniani"), false);
  assert.equal(isSubtypeOf("chasha", "constructor"), false);
  assert.equal(isSubtypeOf("chasha", "gorilla"), false);
  assert.equal(isSubtypeOf("__proto__", "x"), false);
  assert.equal(isSubtypeOf("constructor", "length"), false);
});

test("getListingSubtypeMessages reads only registered subtypes", () => {
  const catalog = {
    Accessory: {
      Types: {
        chasha: {
          title: "Bowls",
          Subtypes: {
            hlyniani: { title: "Clay bowls" },
            elektronni: { Metadata: {} },
            unknown: { title: "Unknown" }
          }
        },
        kolbi: { title: "Bases", Subtypes: { hlyniani: { title: "x" } } }
      }
    }
  };
  assert.deepEqual(
    getListingSubtypeMessages(catalog, "Accessory", "chasha", "hlyniani"),
    { title: "Clay bowls" }
  );
  assert.equal(
    getListingSubtypeMessages(catalog, "Accessory", "chasha", "elektronni"),
    undefined
  );
  assert.equal(
    getListingSubtypeMessages(catalog, "Accessory", "chasha", "unknown"),
    undefined
  );
  assert.equal(
    getListingSubtypeMessages(catalog, "Accessory", "kolbi", "hlyniani"),
    undefined
  );
  assert.equal(
    getListingSubtypeMessages(catalog, "Accessory", "chasha", "__proto__"),
    undefined
  );
  assert.equal(
    getListingSubtypeMessages({}, "Accessory", "chasha", "hlyniani"),
    undefined
  );
  const proto = Object.create({ hlyniani: { title: "Inherited" } });
  assert.equal(
    getListingSubtypeMessages(
      { Accessory: { Types: { chasha: { title: "B", Subtypes: proto } } } },
      "Accessory",
      "chasha",
      "hlyniani"
    ),
    undefined
  );
  const real = getListingSubtypeMessages(
    messages.uk,
    "Accessory",
    "chasha",
    "hlyniani"
  );
  assert.equal(typeof real?.title, "string");
});
