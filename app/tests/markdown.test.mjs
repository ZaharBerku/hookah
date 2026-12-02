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
