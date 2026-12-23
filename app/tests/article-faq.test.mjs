import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { createTranslator } = appRequire("next-intl");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { micromark } = await import("micromark");

const locales = ["uk", "ru"];
const messages = Object.fromEntries(
  locales.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(
        new URL(`../messages/${locale}.json`, import.meta.url),
        "utf8"
      )
    )
  ])
);

const load = createLoader({
  "next-intl/server": {
    getTranslations: async ({ locale, namespace }) =>
      createTranslator({ locale, messages: messages[locale], namespace })
  },
  "@/utils/navigation": { locales },
  "@/utils/seo/breadcrumbs": { getBreadcrumbProps: async () => ({}) },
  "@/componets/molecules/Breadcrumb": { Breadcrumb: () => null },
  "@/componets/atoms/Icon": { Icon: () => null },
  "@/componets/organisms/ProductList": { ProductList: () => null },
  "@/lib/articleBrandHomes": {
    articleBrandHomes: async (_locale, links) => links
  },
  micromark: { micromark }
});
const { ArticlePage } = load(resolve(src, "componets/pages/ArticlePage.tsx"));
const { articleFaqJsonLd } = load(resolve(src, "utils/seo/articleJsonLd.ts"));

const article = (faq) => ({
  slug: "yake-vuhillia-vybraty",
  title: "Title",
  excerpt: null,
  cover: null,
  category: "coal",
  publishedOn: "2026-11-20",
  updatedAt: "2026-11-20T12:00:00.000Z",
  metaTitle: null,
  metaDescription: "Description",
  body: "Intro",
  brands: { data: [] },
  products: { data: [] },
  faq,
  localizations: []
});

const expand = async (node) => {
  if (Array.isArray(node)) return Promise.all(node.map(expand));
  if (!React.isValidElement(node)) return node;
  if (typeof node.type === "function" && !node.type.prototype?.render) {
    const rendered = await expand(await node.type(node.props));
    return node.key === null
      ? rendered
      : React.createElement(React.Fragment, { key: node.key }, rendered);
  }
  const { children } = node.props;
  if (children === undefined) return node;
  const expanded = await expand(children);
  return Array.isArray(children)
    ? React.cloneElement(node, undefined, ...expanded)
    : React.cloneElement(node, undefined, expanded);
};

const faqBlock = async (answer, locale = "uk") => {
  const html = renderToStaticMarkup(
    await expand(
      ArticlePage({
        locale,
        article: article([{ question: "Question?", answer }]),
        related: []
      })
    )
  );
  const start = html.indexOf("<h3");
  assert.ok(start >= 0, "no FAQ item rendered");
  return html.slice(start, html.indexOf("</div>", start));
};

const answerText = (answer) =>
  articleFaqJsonLd([{ question: "Question?", answer }]).mainEntity[0]
    .acceptedAnswer.text;

test("an answer without markup renders exactly as plain text", async () => {
  const answer =
    "Кокосове вугілля горить довше: 60–90 хвилин, а розпалюють його 8–10 хвилин.";
  assert.equal(
    await faqBlock(answer),
    `<h3 class="text-base font-bold text-black">Question?</h3><p class="text-sm text-black text-opacity-70">${answer}</p>`
  );
  assert.equal(answerText(answer), answer);
});

test("an internal link of the page locale renders as a link and leaves no markup in JSON-LD", async () => {
  const answer =
    "Оберіть [вугілля для кальяну](/uk/coal) і **кокосове** для довгої сесії.";
  const html = await faqBlock(answer);
  assert.match(html, /<a [^>]*href="\/uk\/coal"[^>]*>вугілля для кальяну<\/a>/);
  assert.match(html, /<strong>кокосове<\/strong>/);
  assert.doesNotMatch(html, /[[\]*]/);
  const text = answerText(answer);
  assert.equal(
    text,
    "Оберіть вугілля для кальяну і кокосове для довгої сесії."
  );
  assert.doesNotMatch(text, /[[\]()*]/);
});

test("the ru page links ru paths and keeps a uk path as text", async () => {
  const html = await faqBlock(
    "Смотрите [уголь](/ru/coal) и [вугілля](/uk/coal).",
    "ru"
  );
  assert.match(html, /<a [^>]*href="\/ru\/coal"[^>]*>уголь<\/a>/);
  assert.doesNotMatch(html, /href="\/uk\//);
  assert.match(html, /и вугілля\./);
});

test("raw HTML, script links and external links in an answer stay text", async () => {
  for (const answer of [
    'Read <script>alert(1)</script> <img src=x onerror="alert(1)">.',
    "Read [this](javascript:alert(1)).",
    "Read [this](https://example.com/coal).",
    "Read [this](//example.com/coal).",
    "Read ![this](/uk/coal.png)."
  ]) {
    const html = await faqBlock(answer);
    assert.doesNotMatch(html, /<script|<img|<a /, answer);
    assert.doesNotMatch(html, /javascript:|example\.com/, answer);
    assert.doesNotMatch(answerText(answer), /javascript:|example\.com/, answer);
  }
  assert.match(
    await faqBlock("Read <script>alert(1)</script>."),
    /&lt;script&gt;alert\(1\)&lt;\/script&gt;/
  );
});

test("an answer with blank lines keeps one paragraph per block", async () => {
  const html = await faqBlock("First [coal](/uk/coal).\n\nSecond.");
  assert.equal((html.match(/<p /g) || []).length, 2);
  assert.equal(
    answerText("First [coal](/uk/coal).\n\nSecond."),
    "First coal.\n\nSecond."
  );
});

const LINK = (href, text) =>
  `<a class="text-primary-text underline hover:text-primary-hover" href="${href}">${text}</a>`;

test("bold around, inside and next to a link renders as bold with no asterisks", async () => {
  const cases = [
    [
      "**[вугілля](/uk/coal)**",
      `<strong>${LINK("/uk/coal", "вугілля")}</strong>`,
      "вугілля"
    ],
    [
      "**купіть [вугілля](/uk/coal) зараз**",
      `<strong>купіть ${LINK("/uk/coal", "вугілля")} зараз</strong>`,
      "купіть вугілля зараз"
    ],
    [
      "Оберіть **кокосове** [вугілля](/uk/coal)**!**",
      `Оберіть <strong>кокосове</strong> ${LINK("/uk/coal", "вугілля")}<strong>!</strong>`,
      "Оберіть кокосове вугілля!"
    ]
  ];
  for (const [answer, inner, text] of cases) {
    const html = await faqBlock(answer);
    assert.equal(
      html.slice(html.indexOf("<p ")),
      `<p class="text-sm text-black text-opacity-70">${inner}</p>`,
      answer
    );
    assert.equal(answerText(answer), text, answer);
  }
});

test("a link with dot segments stays text", async () => {
  for (const answer of [
    "Read [this](/uk/../ru/coal).",
    "Read [this](/uk/%2e%2e/ru/coal).",
    "Read [this](/uk/./coal).",
    "Read [this](/uk/..)."
  ]) {
    const html = await faqBlock(answer);
    assert.doesNotMatch(html, /<a /, answer);
    assert.match(html, /Read this\./, answer);
  }
});

test("blank lines around an answer add no empty paragraph", async () => {
  for (const answer of ["One.\n\n", "\n\nOne.", "One.\n\n  \n\n"]) {
    const html = await faqBlock(answer);
    assert.equal((html.match(/<p /g) || []).length, 1, JSON.stringify(answer));
    assert.equal(answerText(answer), "One.", JSON.stringify(answer));
  }
});
