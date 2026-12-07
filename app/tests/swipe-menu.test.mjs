import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const { swipeAxis, swipeResult, dragTransform, SWIPE_DISTANCE } = createLoader(
  {}
)(`${src}hooks/useSwipeMenu.ts`);

test("the swipe locks to the dominant axis after a short move", () => {
  assert.equal(swipeAxis(3, 4), null);
  assert.equal(swipeAxis(30, 5), "x");
  assert.equal(swipeAxis(-30, 5), "x");
  assert.equal(swipeAxis(5, 30), "y");
});

test("a long enough swipe right opens and left closes the menu", () => {
  assert.equal(swipeResult(false, SWIPE_DISTANCE), "open");
  assert.equal(swipeResult(false, SWIPE_DISTANCE - 1), null);
  assert.equal(swipeResult(false, -200), null);
  assert.equal(swipeResult(true, -SWIPE_DISTANCE), "close");
  assert.equal(swipeResult(true, 200), null);
});

test("the panel follows the finger only in the allowed direction", () => {
  assert.equal(dragTransform(true, -40), "translateX(-40px)");
  assert.equal(dragTransform(true, 40), "translateX(0px)");
  assert.equal(dragTransform(false, 40), "translateX(calc(-100% + 40px))");
  assert.equal(dragTransform(false, -40), "translateX(calc(-100% + 0px))");
});

test("the menu ignores swipes while another dialog is open", () => {
  const source = readFileSync(`${src}hooks/useSwipeMenu.ts`, "utf8");
  assert.match(source, /otherModalOpen\(element\)\) return/);
});
