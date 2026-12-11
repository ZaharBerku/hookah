import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

import { src } from "./support/load-tsx.mjs";

const NO_ITEM_LIST = new Set([
  "app/[locale]/top-products/page.tsx",
  "app/[locale]/new-products/page.tsx",
  "app/[locale]/discount-products/page.tsx",
  // Pod listings stay without price markup until the pod category is cleared for promotion.
  "app/[locale]/pod/page.tsx",
  "app/[locale]/pod/[type]/page.tsx",
  "app/[locale]/pod/[type]/[brand]/page.tsx"
]);

const files = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : [path];
  });

test("every listing that renders a product list also describes it as an ItemList", () => {
  const listings = files(join(src, "app"))
    .filter((path) => /\.tsx$/.test(path))
    .filter((path) => {
      const source = readFileSync(path, "utf8");
      return (
        source.includes("getInitialProductList(") &&
        /<(ProductsPage|BrandPage)\b/.test(source)
      );
    })
    .map((path) => relative(src, path));

  assert.ok(listings.length >= 15, `found only ${listings.length} listings`);
  const missing = listings.filter(
    (path) =>
      !NO_ITEM_LIST.has(path) &&
      !readFileSync(join(src, path), "utf8").includes("productItemListJsonLd(")
  );
  assert.deepEqual(missing, []);
});
