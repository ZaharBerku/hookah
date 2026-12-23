import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

import { src } from "./support/load-tsx.mjs";

const TOBACCO = [
  "app/[locale]/tobacco/page.tsx",
  "app/[locale]/tobacco/[brand]/page.tsx"
];

const files = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });

const routes = files(join(src, "app"))
  .filter((path) => path.endsWith(".tsx"))
  .filter((path) =>
    readFileSync(path, "utf8").includes("productItemListJsonLd(")
  )
  .map((path) => relative(src, path));

const positions = (path) => {
  const source = readFileSync(join(src, path), "utf8");
  const call = source.indexOf("productItemListJsonLd(");
  const head = source.lastIndexOf("<Head", call);
  const open = source.search(/<(ProductsPage|BrandPage)\b/);
  const indent = source.slice(source.lastIndexOf("\n", open) + 1, open);
  const close = source.indexOf(`\n${indent}/>`, open);
  return { head, open, close };
};

test("the route list covers every listing hub, type, brand and landing", () => {
  assert.ok(routes.length >= 16, `found only ${routes.length} routes`);
  for (const path of TOBACCO) assert.ok(routes.includes(path), path);
});

for (const path of routes.filter((path) => !TOBACCO.includes(path))) {
  test(`${path} renders the ItemList after the product list`, () => {
    const { head, open, close } = positions(path);
    assert.ok(open > 0 && close > open, "no product list element");
    assert.ok(head > close, "ItemList comes before the product list");
  });
}

for (const path of TOBACCO) {
  test(`${path} keeps the ItemList before the products while the tobacco pages stay frozen`, () => {
    const { head, open } = positions(path);
    assert.ok(open > 0 && head > 0);
    assert.ok(head < open);
  });
}
