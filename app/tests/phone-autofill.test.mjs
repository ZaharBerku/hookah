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

function phoneField(value = "") {
  let input;
  let digits;
  renderToStaticMarkup(
    createElement(FieldFormat, {
      format: UA_PHONE_FORMAT,
      mask: "_",
      allowEmptyFormatting: true,
      normalizeDigits: normalizeUaPhoneDigits,
      value,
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
  const change = () => {
    input.onChange({ target });
    return { formatted: target.value, digits };
  };
  const paste = (start, end, text) => {
    target.value =
      target.value.slice(0, start) + text + target.value.slice(end);
    target.setSelectionRange(start + text.length, start + text.length);
    return change();
  };
  const mouseUp = (start, end) => {
    target.setSelectionRange(start, end);
    globalThis.requestAnimationFrame = (callback) => callback();
    try {
      input.onMouseUp({ target });
    } finally {
      delete globalThis.requestAnimationFrame;
    }
  };
  return { input, target, change, paste, mouseUp };
}

function autofill(browser, value, previous) {
  const { input, target, change } = phoneField(previous);
  target.setSelectionRange(5, 5);
  if (browser === "Blink") input.onKeyDown({ target });
  target.value = value;
  target.setSelectionRange(value.length, value.length);
  if (browser === "Chrome iOS") input.onKeyDown({ target });
  return change();
}

const expected = { formatted: "+380 95 693 43 72", digits: "956934372" };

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
      assert.deepEqual(autofill(browser, value), expected);
    });
  }
  test(`${browser} autofill replaces a full number`, () => {
    assert.deepEqual(
      autofill(browser, "0956934372", "+380 67 123 45 67"),
      expected
    );
  });
}

for (const [previous, text] of [
  ["+380 32 693 43 72", "380956934372"],
  ["+380 02 693 43 72", "0956934372"]
]) {
  test(`menu paste after Shift+End strips the shared prefix of ${text}`, () => {
    const { target, input, paste } = phoneField(previous);
    target.setSelectionRange(5, 5);
    input.onKeyDown({ target, key: "End", shiftKey: true });
    assert.deepEqual(paste(5, target.value.length, text), expected);
  });
}

for (const text of ["+380956934372", "0956934372"]) {
  test(`menu paste of ${text} into a later empty slot keeps all digits`, () => {
    const { mouseUp, paste } = phoneField();
    mouseUp(5, 5);
    assert.deepEqual(paste(11, 12, text), expected);
  });
}

test("paste at the end of an empty mask works without a recorded caret", () => {
  const { target, input, paste } = phoneField();
  const end = target.value.length;
  target.setSelectionRange(end, end);
  input.onFocus({ target, currentTarget: target });
  assert.deepEqual(paste(end, end, "+380956934372"), expected);
  input.onBlur({ target });
});

test("menu paste after Shift+Home replaces the entire number", () => {
  const { target, input, paste } = phoneField(expected.formatted);
  const end = target.value.length;
  target.setSelectionRange(end, end);
  input.onKeyDown({ target, key: "Home", shiftKey: true });
  assert.deepEqual(paste(0, end, "0671234567"), {
    formatted: "+380 67 123 45 67",
    digits: "671234567"
  });
});

test("a stale selection in the literal prefix never adds country code digits", () => {
  const { mouseUp, paste } = phoneField("+380 95 6__ __ __");
  mouseUp(0, 4);
  assert.deepEqual(paste(9, 9, "7"), {
    formatted: "+380 95 67_ __ __",
    digits: "9567"
  });
});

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
    assert.equal(resolvePatternChange(value, meta, 5), meta, value);
  }
});

test("a stale caret keeps a deletion separate from the unchanged digits", () => {
  const lastValue = "+380 95 693 43 72";
  for (const start of [5, 16]) {
    const meta = {
      lastValue,
      from: { start, end: start },
      to: { start, end: start === 5 ? 9 : 16 }
    };
    assert.deepEqual(resolvePatternChange("+380 95 63 43 72", meta, 5), {
      lastValue,
      from: { start: 9, end: 10 },
      to: { start: 9, end: 9 }
    });
  }
});
