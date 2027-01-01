import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { guideLocales, readGuide } from "./support/guide-texts.mjs";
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

for (const id of GUIDE_IDS)
  for (const locale of guideLocales) {
    test(`${id} ${locale}: no placeholder is left in the fragment`, () => {
      const html = readGuide(id, `${locale}.html`);
      const placeholders = [
        ...html.matchAll(/<a class="related" href="guide:[a-z]+">([^<]*)<\/a>/g)
      ];

      const all = new Map(
        GUIDE_IDS.map((guide) => [guide, `article-${guide}`])
      );
      const linked = resolveGuideLinks(html, all, locale);
      assert.doesNotMatch(linked, /guide:/);
      assert.equal(plainText(linked), plainText(html));
      assert.equal(
        linked.split(`href="/${locale}/blog/article-`).length - 1,
        placeholders.length
      );

      const bare = resolveGuideLinks(html, new Map(), locale);
      assert.doesNotMatch(bare, /guide:/);
      assert.equal(
        bare,
        placeholders.reduce(
          (rest, [anchor]) =>
            rest.replace(
              rest.includes(` ${anchor}`) ? ` ${anchor}` : anchor,
              ""
            ),
          html
        )
      );
      assert.equal(
        plainText(bare),
        plainText(
          placeholders.reduce(
            (text, [anchor]) => text.replace(anchor, ""),
            html
          )
        )
      );
    });
  }
