import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const { IMAGE_SIZES } = createLoader({})(resolve(src, "utils/imageSizes.ts"));

const REM = 16;

const length = (value, viewport) => {
  const text = value.trim();
  const calc = text.match(/^calc\(([\d.]+)vw - ([\d.]+)px\)$/);
  if (calc) return (Number(calc[1]) * viewport) / 100 - Number(calc[2]);
  const unit = text.match(/^([\d.]+)(px|rem|vw)$/);
  assert.ok(unit, `unsupported length ${text}`);
  const amount = Number(unit[1]);
  return unit[2] === "px"
    ? amount
    : unit[2] === "rem"
      ? amount * REM
      : (amount * viewport) / 100;
};

// The slot width the browser assumes for `sizes` at a viewport width.
const slotWidth = (sizes, viewport) => {
  for (const entry of sizes.split(/,(?![^(]*\))/)) {
    const condition = entry
      .trim()
      .match(/^\((max|min)-width: (\d+)px\)\s+(.+)$/);
    if (!condition) return length(entry, viewport);
    const [, kind, limit, value] = condition;
    const matches =
      kind === "max" ? viewport <= Number(limit) : viewport >= Number(limit);
    if (matches) return length(value, viewport);
  }
  throw new Error(`no default size in ${sizes}`);
};

// CSS widths measured on hookahstore.com.ua in Chrome on 2026-12-08, in CSS pixels.
const MEASURED = {
  catalogGrid: {
    360: 146,
    412: 172,
    767: 165.8,
    768: 295,
    1024: 295,
    1440: 270.3
  },
  catalogLarge: { 360: 294, 767: 701, 1440: 270.3 },
  catalogList: { 360: 96, 767: 96, 1440: 270.3 },
  productRow: { 360: 156, 767: 198, 1440: 287 },
  galleryMain: { 360: 328, 768: 389.2, 780: 389.2, 1024: 389.2, 1440: 389.2 },
  galleryThumb: { 360: 102.7, 768: 48.9, 780: 166.8, 1024: 166.8, 1440: 166.8 },
  articleCard: { 360: 328, 1440: 381.3 },
  cartItem: { 360: 64, 1440: 128 }
};

for (const [slot, widths] of Object.entries(MEASURED)) {
  test(`${slot} sizes match the rendered slot`, () => {
    for (const [viewport, measured] of Object.entries(widths)) {
      const assumed = slotWidth(IMAGE_SIZES[slot], Number(viewport));
      // At most 10% or 3 px wide: the browser never takes a much larger file than the slot needs.
      assert.ok(
        assumed >= measured - 1 &&
          assumed <= Math.max(measured * 1.1, measured + 3),
        `${slot} at ${viewport}px: sizes says ${assumed}, the slot is ${measured}`
      );
    }
  });
}

test("the sizes parser reads every slot", () => {
  for (const sizes of Object.values(IMAGE_SIZES)) {
    for (const viewport of [320, 360, 412, 640, 768, 1024, 1440, 1920]) {
      assert.ok(Number.isFinite(slotWidth(sizes, viewport)));
    }
  }
});
