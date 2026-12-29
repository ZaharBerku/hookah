import assert from "node:assert/strict";
import { test } from "node:test";

import { faqLinksAdvice, linkDensityAdvice } from "./support/link-norm.mjs";

test("FAQ link guidance includes both limits", () => {
  assert.match(faqLinksAdvice(1), /1 distinct FAQ link /);
  assert.equal(faqLinksAdvice(2), null);
  assert.equal(faqLinksAdvice(5), null);
  assert.match(faqLinksAdvice(6), /6 distinct FAQ links/);
});

test("long texts use 3–5 links per 100 words without rounding", () => {
  assert.equal(linkDensityAdvice(100, 3), null);
  assert.equal(linkDensityAdvice(100, 5), null);
  assert.match(linkDensityAdvice(100, 2), /2 links/);
  assert.match(linkDensityAdvice(100, 6), /6 links/);
  assert.match(linkDensityAdvice(101, 3), /3 links/);
  assert.match(linkDensityAdvice(119, 6), /6 links/);
});

test("short texts only need a link", () => {
  assert.match(linkDensityAdvice(99, 0), /0 links/);
  assert.equal(linkDensityAdvice(99, 1), null);
  assert.equal(linkDensityAdvice(34, 2), null);
});
