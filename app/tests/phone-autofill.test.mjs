import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { createElement } = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const load = createLoader({});
const { resolvePatternChange } = load(resolve(src, "lib/patternChange.ts"));
const { FieldFormat } = load(
  resolve(src, "componets/atoms/FieldFormat/index.tsx")
);
const { UA_PHONE_FORMAT, normalizeUaPhoneDigits } = load(
  resolve(src, "lib/phone.ts")
);

function autofill(browser, value) {
  let input;
  let digits;
  renderToStaticMarkup(
    createElement(FieldFormat, {
      format: UA_PHONE_FORMAT,
      mask: "_",
      allowEmptyFormatting: true,
      normalizeDigits: normalizeUaPhoneDigits,
      value: "",
      type: "tel",
      onValueChange: (values) => {
        digits = values.value;
      },
      customInput: (props) => {
        input = props;
        return null;
      }
    })
  );

  const target = {
    value: input.value,
    focus() {},
    setSelectionRange(start, end) {
      this.selectionStart = start;
      this.selectionEnd = end;
    }
  };
  target.setSelectionRange(5, 5);
  if (browser === "Blink") input.onKeyDown({ target });
  target.value = value;
  target.setSelectionRange(value.length, value.length);
  if (browser === "Chrome iOS") input.onKeyDown({ target });
  input.onChange({ target });
  return { formatted: target.value, digits };
}

for (const browser of ["Chrome iOS", "Blink"]) {
  for (const value of [
    "+380956934372",
    "0956934372",
    "+380 95 693 4372",
    "956934372",
    "380956934372",
    "80956934372"
  ]) {
    test(`${browser} autofill keeps all subscriber digits for ${value}`, () => {
      assert.deepEqual(autofill(browser, value), {
        formatted: "+380 95 693 43 72",
        digits: "956934372"
      });
    });
  }
}

test("typing, deleting and pasting over a selection keep the original caret range", () => {
  const lastValue = "+380 95 693 43 72";
  for (const [value, start, fromEnd, toEnd] of [
    ["+380 995 693 43 72", 5, 5, 6],
    ["+380 95 63 43 72", 9, 10, 9],
    ["+380 95 604 43 72", 8, 11, 11]
  ]) {
    const meta = {
      lastValue,
      from: { start, end: fromEnd },
      to: { start, end: toEnd }
    };
    assert.equal(resolvePatternChange(value, meta), meta, value);
  }
});

test("a stale caret excludes the unchanged prefix and suffix from the edit", () => {
  const lastValue = "+380 95 693 43 72";
  const caret = { start: 16, end: 16 };
  assert.deepEqual(
    resolvePatternChange("+380 95 63 43 72", {
      lastValue,
      from: caret,
      to: caret
    }),
    { lastValue, from: { start: 9, end: 10 }, to: { start: 9, end: 9 } }
  );
});
