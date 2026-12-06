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
  const document = {
    activeElement: link,
    querySelector: (selector) => ({
      getBoundingClientRect: () =>
        selector === "[data-store-header]" ? rect(0, 161) : rect(barTop, 167)
    })
  };
  const scrolls = [];
  let frame;
  const load = createLoader(
    { react: { useEffect() {}, useRef: () => ({ current: null }) } },
    (code) =>
      runInNewContext(code, {
        process: { env: {} },
        HTMLAnchorElement: Anchor,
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
  const focus = () =>
    CompatiblePartList({ children: null }).props.onFocus({ target: link });

  focus();
  frame();
  assert.deepEqual(scrolls, [-131]);

  barTop = 677;
  link.getBoundingClientRect = () => rect(188, 498);
  focus();
  frame();
  assert.deepEqual(scrolls, [-131, 13]);

  focus();
  document.activeElement = null;
  frame();
  assert.deepEqual(scrolls, [-131, 13]);
});
