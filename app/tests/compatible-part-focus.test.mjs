import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { createLoader, src } from "./support/load-tsx.mjs";

test("keyboard focus reveals the full row or its name between the sticky bars", () => {
  const rect = (top, height) => ({ top, height, bottom: top + height });
  const title = {
    getBoundingClientRect: () => rect(34, 298),
    parentElement: { getBoundingClientRect: () => rect(32, 472) }
  };
  class Anchor {
    matches(selector) {
      return selector === ":focus-visible";
    }
    querySelector(selector) {
      return selector === "strong" ? title : null;
    }
    getBoundingClientRect() {
      return rect(19, 498);
    }
  }
  const link = new Anchor();
  let barTop = 473;
  const document = Object.assign(new EventTarget(), {
    activeElement: link,
    querySelector: (selector) => ({
      getBoundingClientRect: () =>
        selector === "[data-store-header]" ? rect(0, 161) : rect(barTop, 167)
    })
  });
  const scrolls = [];
  let frame;
  const load = createLoader(
    { react: { useEffect() {}, useRef: () => ({ current: null }) } },
    (code) =>
      runInNewContext(code, {
        process: { env: {} },
        HTMLAnchorElement: Anchor,
        AbortController,
        document,
        window: { scrollBy: ({ top }) => scrolls.push(top) },
        requestAnimationFrame: (callback) => {
          frame = callback;
        }
      })
  );
  const { CompatiblePartList } = load(
    join(src, "componets/organisms/CompatibleParts/CompatiblePartList.tsx")
  );
  const list = CompatiblePartList({ children: null }).props;
  const focus = () => list.onFocus({ target: link });

  focus();
  frame();
  assert.deepEqual(scrolls, [-131]);

  barTop = 677;
  link.getBoundingClientRect = () => rect(188, 498);
  focus();
  frame();
  assert.deepEqual(scrolls, [-131, 13]);

  link.getBoundingClientRect = () => rect(146, 498);
  document.dispatchEvent(new Event("scroll"));
  assert.equal(scrolls.at(-1), -19);

  for (const input of ["wheel", "keydown", "pointerdown", "touchstart"]) {
    focus();
    frame();
    const count = scrolls.length;
    document.dispatchEvent(new Event(input));
    document.dispatchEvent(new Event("scroll"));
    assert.equal(scrolls.length, count, input);
  }

  const count = scrolls.length;
  focus();
  document.activeElement = null;
  frame();
  assert.equal(scrolls.length, count);
});
