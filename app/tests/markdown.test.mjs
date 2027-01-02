import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const { micromark } = await import("micromark");
const load = createLoader({ micromark: { micromark } });
const { markdownToHtml, articleMarkdownToHtml, withDescriptionHtml } = load(
  resolve(src, "utils/markdown.ts")
);
const { DescriptionProduct } = load(
  resolve(src, "componets/atoms/DescriptionProduct/index.tsx")
);

test("markdown becomes HTML with raw HTML and unsafe links neutralised", () => {
  assert.equal(
    markdownToHtml("**a**\n\n- b"),
    "<p><strong>a</strong></p>\n<ul>\n<li>b</li>\n</ul>"
  );
  assert.doesNotMatch(markdownToHtml("<script>x</script>"), /<script/);
  assert.doesNotMatch(
    markdownToHtml("[x](javascript:alert(1))"),
    /javascript:/
  );
  assert.equal(markdownToHtml(null), "");
  assert.equal(markdownToHtml(""), "");
});

test("a product gets its description as HTML and drops the markdown", () => {
  const product = Object.freeze({
    id: "1",
    attributes: Object.freeze({ name: "N", descriptionMarkdown: "# T" })
  });
  assert.deepEqual(withDescriptionHtml(product), {
    id: "1",
    attributes: {
      name: "N",
      descriptionMarkdown: null,
      descriptionHtml: "<h1>T</h1>"
    }
  });
  assert.equal(withDescriptionHtml(undefined), undefined);
});

const productHtml = (descriptionMarkdown, locale) =>
  withDescriptionHtml({ attributes: { descriptionMarkdown } }, locale)
    .attributes.descriptionHtml;

test("product descriptions link directly to the nine moved hoses in each locale", () => {
  const hoses = [
    "2183-shlang-silikonovij-bez-mundshtuku-leopard-bilij-z-korichnevim",
    "2184-shlang-silikonovij-bez-mundshtuku-liberty-riznokolorovij",
    "2185-shlang-silikonovij-bez-mundshtuku-yellow-strike-riznokolorovij",
    "2186-shlang-silikonovij-bez-mundshtuku-zebra-flow-bilij-z-chornim",
    "2187-shlang-silikonovij-bez-mundshtuku-black-marble-chornij-z-bilim",
    "2188-shlang-silikonovij-bez-mundshtuku-carnage-black-chornij-z-bilim",
    "2189-shlang-silikonovij-bez-mundshtuku-jolly-roger-chornij-z-bilim",
    "2190-shlang-silikonovij-bez-mundshtuku-manga-twist-riznokolorovij",
    "2191-shlang-silikonovij-bez-mundshtuku-urban-pop-riznokolorovij"
  ];
  for (const locale of ["uk", "ru"]) {
    const base = `/${locale}/accessory/shlangi`;
    for (const slug of hoses) {
      assert.equal(
        productHtml(`[hose](${base}/hookah-store/${slug})`, locale),
        `<p><a href="${base}/2x2-hookah/${slug}">hose</a></p>`
      );
    }
  }
});

test("hose links preserve formatting, titles, query escaping and fragments", () => {
  const slug =
    "2190-shlang-silikonovij-bez-mundshtuku-manga-twist-riznokolorovij";
  const old = `/uk/accessory/shlangi/hookah-store/${slug}`;
  const current = `/uk/accessory/shlangi/2x2-hookah/${slug}`;
  const markdown = (href) =>
    `[**Manga Twist**](${href}?a=1&b=2#info "A & B") and [details][hose]\n\n[hose]: ${href}#details`;
  assert.equal(productHtml(markdown(old), "uk"), micromark(markdown(current)));
});

test("only exact same-locale hose anchors in product markdown change", () => {
  const slug =
    "2183-shlang-silikonovij-bez-mundshtuku-leopard-bilij-z-korichnevim";
  const old = `/uk/accessory/shlangi/hookah-store/${slug}`;
  const untouched = [
    old.replace("2183", "2182"),
    old.replace("2183", "2192"),
    old.replace("2183", "2184"),
    `${old}-other`,
    `${old}/more`,
    old.replace("hookah-store", "another-brand"),
    old.replace("hookah-store", "2x2-hookah"),
    old.replace("shlangi", "kolbi"),
    old.replace("/uk/", "/ru/"),
    old.replace("/uk/", "/en/"),
    `https://example.org${old}`,
    `//example.org${old}`,
    `/uk/search?next=${old}`
  ];
  const markdown = [
    ...untouched.map((href) => `[link](${href})`),
    old,
    `![hose](${old})`,
    `<a href="${old}">raw</a>`,
    `\`[code](${old})\``
  ].join("\n\n");
  assert.equal(productHtml(markdown, "uk"), micromark(markdown));
  const link = `[Leopard](${old})`;
  assert.equal(markdownToHtml(link), micromark(link));
  assert.equal(articleMarkdownToHtml(link), micromark(link));
});

test("the description renders server HTML in the markdown wrapper", () => {
  const render = (props) =>
    renderToStaticMarkup(React.createElement(DescriptionProduct, props));
  assert.equal(
    render({ descriptionHtml: "<p>fixture</p>" }),
    '<div class="markdown text-3xs text-black text-opacity-60 font-normal"><p>fixture</p></div>'
  );
  assert.equal(
    render({ descriptions: "plain" }),
    '<p class="text-3xs text-black text-opacity-60 font-normal">plain</p>'
  );
  assert.equal(render({}), "");
});

test("article markdown renders tables inside scroll containers without passing through raw HTML", () => {
  const table = "| Key | Value |\n| --- | --- |\n| A | B |";
  const body = articleMarkdownToHtml(
    table + "\n\n<script>alert(1)</script>\n\n" + table
  );
  assert.equal(
    (body.match(/<div class="article-table-scroll"><table>/g) || []).length,
    2
  );
  assert.equal((body.match(/<\/table><\/div>/g) || []).length, 2);
  assert.match(body, /<th>Key<\/th>/);
  assert.match(body, /<td>B<\/td>/);
  assert.match(body, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
  assert.doesNotMatch(body, /<script/);
});

test("article markdown demotes H1 headings without changing code or escaped HTML", () => {
  const html = articleMarkdownToHtml(
    "# Title\n\nSetext title\n============\n\n## Subhead\n\n`# Example`\n\n<h1>Raw</h1>\n\n~~~\n# Code\n~~~"
  );
  assert.doesNotMatch(html, /<h1>/);
  assert.match(html, /<h2>Title<\/h2>/);
  assert.match(html, /<h2>Setext title<\/h2>/);
  assert.match(html, /<h2>Subhead<\/h2>/);
  assert.match(html, /<code># Example<\/code>/);
  assert.match(html, /&lt;h1&gt;Raw&lt;\/h1&gt;/);
  assert.match(html, /<pre><code># Code\n<\/code><\/pre>/);
});

test("product markdown keeps the exact CommonMark rendering without tables or demotion", () => {
  const input = "# Title\n\n| Key | Value |\n| --- | --- |\n| A | B |";
  assert.equal(
    markdownToHtml(input),
    "<h1>Title</h1>\n<p>| Key | Value |\n| --- | --- |\n| A | B |</p>"
  );
});
