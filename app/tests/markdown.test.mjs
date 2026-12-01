import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const { micromark } = await import("micromark");
const load = createLoader({ micromark: { micromark } });
const { markdownToHtml, withDescriptionHtml } = load(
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
