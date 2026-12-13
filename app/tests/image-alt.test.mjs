import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { src } from "./support/load-tsx.mjs";

const IMAGE = /<(img|Image)\b[\s\S]*?\/>/g;
const CONTROL = /<(a|Link|MaybeLink|button)\b/g;

const sources = readdirSync(src, { recursive: true })
  .filter((file) => file.endsWith(".tsx"))
  .map((file) => ({ file, text: readFileSync(join(src, file), "utf8") }));

const images = sources.flatMap(({ file, text }) =>
  [...text.matchAll(IMAGE)].map((match) => ({
    file,
    element: match[0],
    index: match.index
  }))
);

const altOf = (element) =>
  element.match(/\balt=("[^"]*"|\{[^}]*\})/)?.[1] ?? null;
const isEmptyAlt = (alt) => alt === '""' || alt === '{""}';
const isHidden = (element) => /aria-hidden="true"/.test(element);

const closingIndex = (text, tag, from) => {
  const open = new RegExp(`<${tag}\\b|</${tag}>`, "g");
  open.lastIndex = from + 1;
  let depth = 1;
  for (const match of text.matchAll(open)) {
    depth += match[0].startsWith("</") ? -1 : 1;
    if (depth === 0) return match.index;
  }
  return -1;
};

// A link or button that renders its own text next to the image.
const enclosingControlWithText = ({ file, index }) => {
  const { text } = sources.find((source) => source.file === file);
  let found = null;
  for (const match of text.matchAll(CONTROL)) {
    if (match.index > index) break;
    const end = closingIndex(text, match[1], match.index);
    if (end > index) found = text.slice(match.index, end);
  }
  if (!found) return null;
  const inner = found.replace(IMAGE, "");
  const hasText =
    /(^|>)\s*\{[\w.?]+\}\s*($|<)/m.test(inner) || /\btext=\{/.test(inner);
  return hasText ? found : null;
};

const read = (path) => readFileSync(join(src, path), "utf8");

test("every image states its alt text", () => {
  const missing = images.filter(
    ({ element }) => !altOf(element) && !/\{\.\.\.\w+\}/.test(element)
  );
  assert.deepEqual(
    missing.map(({ file }) => file),
    []
  );
});

test("an image inside a link or button that shows the name is not read twice", () => {
  const checked = images.filter((image) => enclosingControlWithText(image));
  assert.ok(checked.length >= 6);
  const redundant = checked.filter(
    ({ element }) => !isEmptyAlt(altOf(element)) && !isHidden(element)
  );
  assert.deepEqual(
    redundant.map(({ file, element }) => `${file}: ${altOf(element)}`),
    []
  );
});

test("server-rendered brand, article and product thumbnails name what they show for crawlers and stay silent for screen readers", () => {
  for (const [file, alt] of [
    ["componets/molecules/DynamicLinkListList/index.tsx", "{label}"],
    ["componets/molecules/ArticleCard/index.tsx", "{article.title}"],
    ["componets/organisms/CompanionProducts/index.tsx", "{item.name}"],
    ["componets/organisms/CompatibleParts/index.tsx", "{part.name}"],
    ["componets/organisms/JointFit/index.tsx", "{item.name}"]
  ]) {
    const found = images.filter((image) => image.file === file);
    assert.deepEqual(
      found.map(({ element }) => [altOf(element), isHidden(element)]),
      [[alt, true]],
      file
    );
  }
});

test("filter icons and client-only search and cart thumbnails next to a visible name are decorative", () => {
  for (const file of [
    "componets/molecules/FilterTabs/index.tsx",
    "componets/molecules/SearchSheet/index.tsx",
    "componets/molecules/Autocomplete/index.tsx",
    "componets/molecules/CartCompanionStrip/index.tsx"
  ]) {
    const alts = images
      .filter((image) => image.file === file)
      .map(({ element }) => altOf(element));
    assert.deepEqual(alts, ['""'], file);
  }
});

test("an image that is the only content of a link keeps a meaningful alt", () => {
  assert.match(
    read("componets/molecules/Logo/index.tsx"),
    /alt="Hookah Store"/
  );
  assert.match(
    read("componets/organisms/CartCard/index.tsx"),
    /alt=\{image\?\.alt \|\| name\}/
  );
});

test("an empty alt is not doubled with aria-hidden", () => {
  const doubled = images.filter(
    ({ element }) => isEmptyAlt(altOf(element)) && /aria-hidden=/.test(element)
  );
  assert.deepEqual(
    doubled.map(({ file }) => file),
    []
  );
});
