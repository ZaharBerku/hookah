import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({});
const { GUIDE_IDS } = load(resolve(src, "guides/ids.ts"));
const { guideSlugs, resolveGuideLinks } = load(resolve(src, "guides/links.ts"));

const link = (id, text) => `<a class="related" href="guide:${id}">${text}</a>`;
const item = `<li>Text. ${link("water", "Water")} </li>`;

const plainText = (html) =>
  html
    .replace(/<[^>]*>/g, "")
    .replace(/\s+/g, " ")
    .trim();

test("a link to a published guide points at the article that shows it", () => {
  assert.equal(
    resolveGuideLinks(item, new Map([["water", "my-slug"]]), "uk"),
    '<li>Text. <a class="related" href="/uk/blog/my-slug">Water</a> </li>'
  );
  assert.equal(
    resolveGuideLinks(item, new Map([["water", "my-slug"]]), "ru"),
    '<li>Text. <a class="related" href="/ru/blog/my-slug">Water</a> </li>'
  );
});

test("a link to an unpublished guide goes away with the space before it", () => {
  const html = resolveGuideLinks(item, new Map(), "uk");
  assert.equal(html, "<li>Text. </li>");
  assert.doesNotMatch(html, /guide:/);
});

test("only the links that resolve stay", () => {
  const html = `<p>One.</p>\n  ${link("water", "Water")}\n<p>Two.</p> ${link("heat", "Heat")}`;
  assert.equal(
    resolveGuideLinks(html, new Map([["heat", "heat-slug"]]), "uk"),
    '<p>One.</p>\n \n<p>Two.</p> <a class="related" href="/uk/blog/heat-slug">Heat</a>'
  );
});

test("a slug that cannot be an article address counts as missing", () => {
  for (const slug of ["../x", "A b", "", '"><script>', "a/b"]) {
    assert.equal(
      resolveGuideLinks(item, new Map([["water", slug]]), "uk"),
      "<li>Text. </li>",
      slug
    );
  }
});

test("the first article in list order shows a guide", () => {
  assert.deepEqual(
    guideSlugs([
      { slug: "a", guide: "water" },
      { slug: "b", guide: "water" },
      { slug: "c", guide: null }
    ]),
    new Map([["water", "a"]])
  );
  assert.deepEqual(guideSlugs([]), new Map());
});

for (const id of GUIDE_IDS) {
  test(`${id}: no placeholder is left in the fragment`, () => {
    const html = readFileSync(resolve(src, "guides", id, "uk.html"), "utf8");
    const placeholders = [
      ...html.matchAll(/<a class="related" href="guide:[a-z]+">([^<]*)<\/a>/g)
    ];

    const all = new Map(GUIDE_IDS.map((guide) => [guide, `article-${guide}`]));
    const linked = resolveGuideLinks(html, all, "uk");
    assert.doesNotMatch(linked, /guide:/);
    assert.equal(plainText(linked), plainText(html));
    assert.equal(
      [...linked.matchAll(/href="\/uk\/blog\/article-[a-z]+"/g)].length,
      placeholders.length
    );

    const bare = resolveGuideLinks(html, new Map(), "uk");
    assert.doesNotMatch(bare, /guide:/);
    assert.equal(
      bare,
      placeholders.reduce(
        (rest, [anchor]) =>
          rest.replace(rest.includes(` ${anchor}`) ? ` ${anchor}` : anchor, ""),
        html
      )
    );
    assert.equal(
      plainText(bare),
      plainText(
        placeholders.reduce((text, [anchor]) => text.replace(anchor, ""), html)
      )
    );
  });
}
