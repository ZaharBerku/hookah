import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const load = createLoader({});
const { Price } = load(resolve(src, "componets/molecules/Price/index.tsx"));

const render = (props) =>
  renderToStaticMarkup(
    React.createElement(Price, { price: 500, discount: 0, ...props })
  );

test("the pod line is its own wrappable element outside the nowrap price span", () => {
  const html = render({ line: "1000 мАг · 30 Вт · 3 мл" });
  const nowrap = html.match(
    /<span class="inline-flex[^"]*whitespace-nowrap">[\s\S]*?<\/span><\/span>/
  )[0];
  assert.doesNotMatch(nowrap, /мАг/);
  assert.match(
    html,
    /<span class="basis-full[^"]*">1000 мАг · 30 Вт · 3 мл<\/span>/
  );
  assert.doesNotMatch(
    html.match(/<span class="basis-full[^"]*"/)[0],
    /whitespace-nowrap/
  );
});

test("a price without a line keeps its markup", () => {
  const html = render({});
  assert.doesNotMatch(html, /basis-full/);
  assert.match(
    html,
    /^<div class="flex flex-wrap[^"]*"><span class="inline-flex items-baseline gap-1.5 whitespace-nowrap"><span class="text-base-xl select-none">₴500<\/span><\/span><\/div>$/
  );
});
