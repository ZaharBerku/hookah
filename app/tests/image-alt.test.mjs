import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { test } from "node:test";

import { src } from "./support/load-tsx.mjs";

const sources = readdirSync(src, { recursive: true })
  .filter((file) => file.endsWith(".tsx"))
  .map((file) => ({ file, text: readFileSync(join(src, file), "utf8") }));

const imageElements = ({ file, text }) =>
  [...text.matchAll(/<(img|Image)\b[\s\S]*?\/>/g)].map((match) => ({
    file: relative(src, join(src, file)),
    element: match[0]
  }));

const elements = sources.flatMap(imageElements);
const read = (path) => readFileSync(join(src, path), "utf8");

test("every image states its alt text", () => {
  const missing = elements.filter(
    ({ element }) => !/\balt=/.test(element) && !/\{\.\.\.\w+\}/.test(element)
  );
  assert.deepEqual(
    missing.map(({ file }) => file),
    []
  );
});

test("images with an empty alt are hidden from assistive technology", () => {
  const empty = elements.filter(({ element }) =>
    /\balt=(""|\{""\})/.test(element)
  );
  assert.ok(empty.length > 0);
  const exposed = empty.filter(
    ({ element }) => !/aria-hidden="true"/.test(element)
  );
  assert.deepEqual(
    exposed.map(({ file }) => file),
    []
  );
});

test("brand logos carry the brand name", () => {
  assert.match(
    read("componets/molecules/DynamicLinkListList/index.tsx"),
    /src=\{replaceS3WithCDN\(avatar\)\}\s+alt=\{label\}/
  );
  assert.match(
    read("componets/molecules/FilterTabs/index.tsx"),
    /src=\{url\}\s+alt=\{label\}/
  );
});

test("product thumbnails carry the product name", () => {
  assert.match(
    read("componets/organisms/CompanionProducts/index.tsx"),
    /alt=\{item\.name\}/
  );
  assert.match(
    read("componets/organisms/CompatibleParts/index.tsx"),
    /alt=\{part\.name\}/
  );
  assert.match(
    read("componets/molecules/CartCompanionStrip/index.tsx"),
    /alt=\{item\.name\}/
  );
  assert.match(
    read("componets/molecules/SearchSheet/index.tsx"),
    /alt=\{option\.alt \|\| option\.label\}/
  );
});
