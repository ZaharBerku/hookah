import assert from "node:assert/strict";
import { test } from "node:test";

import {
  changedTexts,
  countWords,
  plainText,
  searchCost,
  textsAt
} from "../scripts/copyscape-check.mjs";

test("sent text keeps what the visitor reads", () => {
  assert.equal(
    plainText("See [our bowls](/uk/accessory/chasha) for {name}, <b>now</b>."),
    "See our bowls for , now."
  );
  assert.equal(
    plainText(
      "{slug, select, storm {Storm text.} other {Items {name} in stock.}}"
    ),
    "Storm text. Items in stock."
  );
});

test("a key path gathers every text under it once", () => {
  const messages = {
    Page: { title: "Title", faq: [{ title: "Title", subtitle: "Answer" }] }
  };
  assert.equal(textsAt(messages, "Page"), "Title\n\nAnswer");
  assert.throws(() => textsAt(messages, "Page.missing"), /No messages/);
});

test("changed texts are grouped by page", () => {
  const before = { Coal: { Brands: { a: { faq: [{ subtitle: "Old" }] } } } };
  const after = {
    Coal: {
      Brands: {
        a: {
          title: "New title",
          faq: [{ subtitle: "Added" }, { subtitle: "Old" }]
        }
      }
    },
    Button: { buy: "Buy" }
  };
  assert.deepEqual(changedTexts(before, after), [
    { key: "Coal.Brands.a", text: "New title\n\nAdded" },
    { key: "Button", text: "Buy" }
  ]);
});

test("the estimate follows Copyscape's per-word price", () => {
  assert.equal(countWords("one two\n\nthree "), 3);
  assert.equal(searchCost(1), 0.03);
  assert.equal(searchCost(200), 0.03);
  assert.equal(searchCost(201), 0.04);
  assert.equal(searchCost(450), 0.06);
  assert.equal(searchCost(200, 3), 0.06);
  assert.equal(searchCost(450, 10), 0.16);
});
