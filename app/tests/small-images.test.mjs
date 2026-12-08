import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { src } from "./support/load-tsx.mjs";

const read = (path) => readFileSync(resolve(src, path), "utf8");

test("the mobile header logo stays a small, scalable SVG", () => {
  const logo = read("assets/logo.svg");
  assert.ok(Buffer.byteLength(logo) <= 50 * 1024);
  assert.match(logo, /viewBox="0 0 37 38"/);
});

test("brand line avatars are not loaded from S3", () => {
  assert.doesNotMatch(read("componets/pages/BrandPage.tsx"), /amazonaws\.com/);
});

test("brand avatars in catalog menus come from the CDN", () => {
  assert.match(
    read("componets/molecules/DynamicLinkListList/index.tsx"),
    /avatar=\{cmsImageUrl\(\s*item\.attributes\?\.logo\?\.data\?\.attributes,\s*\d+\s*\)\}/
  );
});
