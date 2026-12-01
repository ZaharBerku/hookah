import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { src } from "./support/load-tsx.mjs";

const read = (path) => readFileSync(resolve(src, path), "utf8");

test("the mobile header logo stays a small, scalable SVG", () => {
  const logo = read("assets/logo.svg");
  assert.ok(Buffer.byteLength(logo) <= 50 * 1024);
  assert.match(logo, /viewBox="0 0 37 38"/);
});

test("brand line avatars are small local images", () => {
  const dir = resolve(src, "assets/brand-lines");
  const files = readdirSync(dir);
  assert.ok(files.length >= 3);
  for (const file of files) {
    assert.ok(statSync(resolve(dir, file)).size <= 8 * 1024, file);
  }
  assert.doesNotMatch(read("componets/pages/BrandPage.tsx"), /amazonaws\.com/);
});

test("brand avatars in catalog menus come from the CDN", () => {
  assert.match(
    read("componets/molecules/DynamicLinkListList/index.tsx"),
    /src=\{replaceS3WithCDN\(avatar\)\}/
  );
});
