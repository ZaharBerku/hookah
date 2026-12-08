import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { parseFaqText, faqPlainText } = createLoader({})(
  resolve(src, "utils/faqText.ts")
);
const parse = (text, locale = "uk") => parseFaqText(text, locale);

test("FAQ links preserve explicit locales and localize unprefixed paths", () => {
  assert.deepEqual(parse("See [a](/uk/coal), [b](/ru), [c](/hookah)."), [
    [
      "See ",
      { text: "a", href: "/uk/coal" },
      ", ",
      { text: "b", href: "/ru" },
      ", ",
      { text: "c", href: "/uk/hookah" },
      "."
    ]
  ]);
  assert.deepEqual(parse("[home](/) [c](/coal)", "ru"), [
    [{ text: "home", href: "/ru" }, " ", { text: "c", href: "/ru/coal" }]
  ]);
});

test("FAQ text splits paragraphs without interpreting other markdown", () => {
  assert.deepEqual(parse("**plain**\nline\n\n[coal](/uk/coal)\n\nLast"), [
    ["**plain**\nline"],
    [{ text: "coal", href: "/uk/coal" }],
    ["Last"]
  ]);
});

test("FAQ links with disallowed destinations render only the anchor text", () => {
  for (const href of [
    "https://other.test",
    "//other.test",
    "/uk//coal",
    "relative",
    "javascript:alert(1)",
    "/https:other.test",
    "/\\other.test",
    "/uk/ coal",
    ""
  ]) {
    assert.deepEqual(
      parse(`See [anchor](${href}).`),
      [["See ", "anchor", "."]],
      href
    );
  }
});

test("FAQ malformed link syntax remains literal", () => {
  assert.deepEqual(parse("[link](/uk/coal"), [["[link](/uk/coal"]]);
});

test("FAQ renders semantic headings, paragraphs and only internal links", async () => {
  const { renderToStaticMarkup } = appRequire("react-dom/server");
  const { createComponent } = createLoader({})(
    resolve(src, "utils/helpers/createComponent.helper.tsx")
  );
  const { SectionFAQ } = createLoader({
    "@/utils/helpers": { createComponent, getLocale: ({ locale }) => locale },
    "next-intl/server": {
      getTranslations: async () =>
        Object.assign(() => "FAQ", {
          raw: () => [
            {
              title: "Question",
              subtitle:
                "Read [coal](/ru/coal).\n\n[external](https://example.com)"
            }
          ]
        })
    }
  })(resolve(src, "componets/organisms/SectionFAQ/index.tsx"));
  const html = renderToStaticMarkup(
    await SectionFAQ({ nameTranslations: "FAQ", params: { locale: "ru" } })
  );
  assert.match(html, /<h2[^>]*>FAQ<\/h2>/);
  assert.match(html, /<h3[^>]*>Question<\/h3>/);
  assert.doesNotMatch(html, /<h1/);
  assert.equal((html.match(/<p\b/g) || []).length, 2);
  assert.match(html, /<a[^>]*href="\/ru\/coal"[^>]*>coal<\/a>/);
  assert.match(html, /<p[^>]*>external<\/p>/);
  assert.doesNotMatch(html, /example\.com/);
  const titled = renderToStaticMarkup(
    await SectionFAQ({
      nameTranslations: "FAQ",
      title: "Own heading",
      params: { locale: "ru" }
    })
  );
  assert.match(titled, /<h2[^>]*>Own heading<\/h2>/);
});

test("structured data text keeps anchors and drops link targets", () => {
  assert.equal(
    faqPlainText(
      "See [coconut coal](/uk/coal/kokosove).\n\nAsk [us](https://x.y)."
    ),
    "See coconut coal.\n\nAsk us."
  );
});
