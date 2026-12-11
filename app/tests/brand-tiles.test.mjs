import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const load = createLoader({
  "@/utils/navigation": {
    Link: ({ href, children }) => React.createElement("a", { href }, children)
  }
});
const { tileSlug, withoutUnbrandedTiles } = load(
  resolve(src, "utils/catalog/unbranded.ts")
);
const { DynamicLinkListList } = load(
  resolve(src, "componets/molecules/DynamicLinkListList/index.tsx")
);

const brand = (slug, name = slug) => ({ id: slug, attributes: { name, slug } });
const type = (slugType) => ({
  id: slugType,
  attributes: { name: slugType, slugType }
});
const hrefs = (html) => [...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]);
const render = (props) =>
  renderToStaticMarkup(React.createElement(DynamicLinkListList, props));

test("the unbranded brand gets no tile and other brands keep their order", () => {
  const list = [brand("yahya"), brand("hookah-store"), brand("hornet")];
  assert.deepEqual(withoutUnbrandedTiles(list).map(tileSlug), [
    "yahya",
    "hornet"
  ]);

  const html = render({
    list: [brand("yahya", "YAHYA"), brand("hookah-store", "Hookah Store")],
    category: "accessory",
    type: "shlangi"
  });
  assert.deepEqual(hrefs(html), ["/accessory/shlangi/yahya"]);
  assert.doesNotMatch(html, /Hookah Store|hookah-store/);
});

test("type and subtype tiles are left as they are", () => {
  const types = [type("shlangi"), type("kolbi")];
  const subtypes = [brand("hlyniani"), brand("sylikonovi")];
  assert.deepEqual(withoutUnbrandedTiles(types), types);
  assert.deepEqual(withoutUnbrandedTiles(subtypes), subtypes);
  assert.deepEqual(hrefs(render({ list: types, category: "accessory" })), [
    "/accessory/shlangi",
    "/accessory/kolbi"
  ]);
});

test("a list holding only the unbranded brand renders nothing", () => {
  const html = render({
    list: [brand("hookah-store", "Hookah Store")],
    category: "bong",
    type: "sitky"
  });
  assert.equal(html, "");
});

test("a tile logo carries the tile name for crawlers and is hidden from screen readers", () => {
  const html = render({
    list: [
      {
        id: "yahya",
        attributes: {
          name: "YAHYA",
          slug: "yahya",
          logo: { data: { attributes: { url: "https://cdn.example/y.png" } } }
        }
      }
    ],
    category: "hookah"
  });
  const [img] = html.match(/<img\b[^>]*>/g);
  assert.match(img, /\balt="YAHYA"/);
  assert.match(img, /\baria-hidden="true"/);
  assert.match(html, /<\/span>YAHYA<\/a>/);
});
