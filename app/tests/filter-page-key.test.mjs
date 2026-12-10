import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { resolve } from "node:path";
import { test } from "node:test";

import { load, src } from "./helpers/load-ts.mjs";

const { decodeFilterPage, encodeFilterPage } = load(
  resolve(src, "utils/catalog/filterPageKey.ts")
);

test("a filter page key never looks like a path and decodes back", () => {
  for (const page of [
    "/hookah/*",
    "/accessory/chasha",
    "/bong/bonhy/mistiq",
    "/category"
  ]) {
    const key = encodeFilterPage(page);
    assert.doesNotMatch(key, /\//, page);
    assert.equal(decodeFilterPage(key), page);
  }
});

test("a key from a tab opened before the change still decodes", () => {
  assert.equal(decodeFilterPage("/hookah/*"), "/hookah/*");
});

test("no page passes a path-shaped filter key to the browser", () => {
  let found = "";
  try {
    found = execFileSync(
      "grep",
      [
        "-rnE",
        'defaultPageFilter=\\{?["`]/',
        resolve(src, "app"),
        resolve(src, "lib")
      ],
      { encoding: "utf8" }
    );
  } catch (error) {
    assert.equal(error.status, 1);
  }
  assert.equal(found, "");
});
