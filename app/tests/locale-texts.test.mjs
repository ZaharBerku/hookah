import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import ts from "typescript";

import { src } from "./helpers/load-ts.mjs";

const readMessages = (locale) =>
  JSON.parse(
    readFileSync(new URL(`../messages/${locale}.json`, import.meta.url), "utf8")
  );

const strings = (node, path = []) =>
  typeof node === "string"
    ? [[path.join("."), node]]
    : Object.entries(node ?? {}).flatMap(([key, value]) =>
        strings(value, [...path, key])
      );

// Leftover copy that no page reads.
const UNUSED_PATHS = ["Accessory.Brands."];
const UKRAINIAN_ONLY = /[іїєґІЇЄҐ]/;

test("Russian messages contain no Ukrainian-only letters", () => {
  const found = strings(readMessages("ru")).filter(
    ([path, value]) =>
      !UNUSED_PATHS.some((prefix) => path.startsWith(prefix)) &&
      UKRAINIAN_ONLY.test(value)
  );
  assert.deepEqual(found, []);
});

const CUSTOMER_FLOW_FILES = [
  "componets/pages/CartPage.tsx",
  "componets/pages/CheckoutPage.tsx",
  "componets/pages/ErrorPage.tsx",
  "componets/organisms/ListCartCard/index.tsx",
  "componets/organisms/ContactForm/index.tsx",
  "componets/organisms/OrderAmount/index.tsx",
  "componets/organisms/PromocodeField/index.tsx",
  "componets/molecules/Autocomplete/index.tsx",
  "componets/molecules/MainSearch/index.tsx",
  "app/[locale]/not-found.tsx",
  "app/[locale]/error.tsx"
];

const cyrillicTexts = (filename) => {
  const source = ts.createSourceFile(
    filename,
    readFileSync(filename, "utf8"),
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  );
  const found = [];
  const visit = (node) => {
    if (
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node) ||
        ts.isJsxText(node)) &&
      /[А-Яа-яЁёІіЇїЄєҐґ]/.test(node.text)
    ) {
      found.push(node.text.trim());
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
};

test("cart, checkout and error pages take every visible text from translations", () => {
  for (const file of CUSTOMER_FLOW_FILES) {
    assert.deepEqual(cyrillicTexts(resolve(src, file)), [], file);
  }
});
