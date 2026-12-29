import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const RealSlider = appRequire("rc-slider").default;
const useOffset = appRequire("rc-slider/lib/hooks/useOffset").default;
const load = createLoader({});
const {
  parsePriceText,
  priceDigits,
  priceStep,
  priceText,
  shownPriceRange,
  typedPriceMarks
} = load(resolve(src, "utils/catalog/priceRange.ts"));

const MIN = 0;
const MAX = 10000;

test("the slider step grows with the price range", () => {
  assert.equal(priceStep(0, 10000), 100);
  assert.equal(priceStep(0, 5000), 50);
  assert.equal(priceStep(0, 1000), 10);
  assert.equal(priceStep(0, 300), 1);
});

test("typed prices become a valid range", () => {
  const parse = (from, to) => parsePriceText({ from, to }, MIN, MAX);
  assert.deepEqual(parse("", ""), [0, 10000]);
  assert.deepEqual(parse("", "1933"), [0, 1933]);
  assert.deepEqual(parse("500", ""), [500, 10000]);
  assert.deepEqual(parse("5000", "1933"), [1933, 5000]);
  assert.deepEqual(parse("", "15000"), [0, 10000]);
  assert.deepEqual(parse("12000", ""), [10000, 10000]);
  assert.deepEqual(parse("", "0"), [0, 10000]);
  assert.equal(priceDigits("1 933 грн"), "1933");
  assert.equal(priceDigits("-5e3"), "53");
  assert.equal(priceDigits("₴123,45"), "123");
  assert.equal(priceDigits("1 933,50 грн"), "1933");
  assert.equal(priceDigits("1933.5"), "1933");
  assert.equal(priceDigits("1,933"), "1933");
  assert.equal(priceDigits("2.239,50"), "2239");
});

test("a price at the edge of the range leaves its field empty", () => {
  assert.deepEqual(priceText([0, 10000], MIN, MAX), { from: "", to: "" });
  assert.deepEqual(priceText([500, 1933], MIN, MAX), {
    from: "500",
    to: "1933"
  });
  assert.deepEqual(shownPriceRange(undefined, MIN, MAX), [0, 10000]);
  assert.deepEqual(shownPriceRange([4000, 20], MIN, MAX), [20, 4000]);
});

test("typed prices between the steps become exact slider positions", () => {
  const marks = (range) =>
    Object.keys(typedPriceMarks(range, MIN, MAX)).map(Number);
  assert.deepEqual(marks([333, 1933]), [333, 1933]);
  assert.deepEqual(marks([0, 9999]), [9999]);
  assert.deepEqual(marks([500, 10000]), []);
});

const mountInputs = (live) => {
  let draft = null;
  let range = [MIN, MAX];
  const changes = [];
  const entered = [];
  const blurs = [];
  const { PriceInputs } = createLoader({
    react: {
      ...React,
      useState: () => [draft, (next) => (draft = next)]
    },
    "next-intl": { useTranslations: () => (key) => key }
  })(resolve(src, "componets/molecules/SliderBar/PriceInputs.tsx"));
  const group = () =>
    PriceInputs({
      range,
      min: MIN,
      max: MAX,
      live,
      onChange: (next, byEnter) => {
        range = next;
        changes.push(next);
        entered.push(Boolean(byEnter));
      }
    });
  const input = (index) =>
    group().props.children[index].props.children.find(
      (child) => child?.type === "input"
    ).props;
  return {
    changes,
    entered,
    blurs,
    input,
    text: () => [input(0).value, input(1).value],
    type: (index, value) => input(index).onChange({ target: { value } }),
    enter: (index) => {
      let prevented = false;
      input(index).onKeyDown({
        key: "Enter",
        currentTarget: { blur: () => blurs.push(index) },
        preventDefault: () => (prevented = true)
      });
      return prevented;
    },
    blur: (inside) =>
      group().props.onBlur({
        currentTarget: { contains: () => inside },
        relatedTarget: null
      }),
    slide: (next) => (range = next)
  };
};

test("the fields open a number keyboard and show the open top", () => {
  const { input } = mountInputs(true);
  assert.equal(input(0).inputMode, "numeric");
  assert.equal(input(0).placeholder, "0");
  assert.equal(input(1).placeholder, "10000+");
});

test("in the sheet the form follows every digit and swaps only after the pair is left", () => {
  const { changes, blurs, text, type, blur, slide, enter } = mountInputs(true);
  type(1, "1933");
  assert.deepEqual(changes, [[0, 1933]]);
  type(0, "5000");
  assert.deepEqual(changes.at(-1), [1933, 5000]);
  assert.deepEqual(text(), ["5000", "1933"]);
  blur(true);
  assert.deepEqual(text(), ["5000", "1933"]);
  blur(false);
  assert.deepEqual(text(), ["1933", "5000"]);
  type(0, "");
  assert.deepEqual(text(), ["", "5000"]);
  slide([700, 5000]);
  assert.deepEqual(text(), ["700", "5000"]);
  assert.equal(enter(0), true, "Enter never submits the sheet");
  assert.deepEqual(blurs, [0]);
});

test("in the sidebar a price applies once, on Enter or on leaving the pair", () => {
  const { changes, entered, text, type, blur, enter } = mountInputs(false);
  type(1, "1");
  type(1, "1933");
  assert.deepEqual(changes, []);
  assert.deepEqual(text(), ["", "1933"]);
  assert.equal(enter(1), true);
  assert.deepEqual(changes, [[0, 1933]]);
  blur(false);
  type(0, "500");
  blur(true);
  assert.equal(changes.length, 1);
  blur(false);
  assert.deepEqual(changes, [
    [0, 1933],
    [500, 1933]
  ]);
  assert.deepEqual(entered, [true, false], "only the first came with Enter");
});

test("a pasted price loses its kopecks and keeps its size", () => {
  const { changes, text, type } = mountInputs(true);
  type(1, "₴123,45");
  assert.deepEqual(changes, [[0, 123]]);
  assert.deepEqual(text(), ["", "123"]);
});

test("a sidebar draft is dropped when the price changes elsewhere", () => {
  const { changes, text, type, blur, slide } = mountInputs(false);
  type(1, "1933");
  slide([0, 4000]);
  assert.deepEqual(text(), ["", "4000"]);
  blur(false);
  assert.deepEqual(changes, []);
});

// Refs and state kept between the renders of one component, each in the slot of its call.
const keptHooks = () => {
  const slots = [];
  let at = 0;
  const slot = (initial) => (slots[at++] ??= { current: initial });
  return {
    rendering: () => (at = 0),
    useRef: slot,
    useState: (initial) => {
      const kept = slot(initial);
      const set = (next) =>
        (kept.current = typeof next === "function" ? next(kept.current) : next);
      return [kept.current, set];
    }
  };
};

test("the address gets the last price of a drag, not the one it started from", () => {
  const values = { price: { between: [0, 1933] } };
  const written = [];
  const Slider = () => null;
  const hooks = keptHooks();
  const { SliderBar } = createLoader({
    react: {
      ...React,
      useState: () => [undefined, () => {}],
      useRef: hooks.useRef
    },
    formik: {
      useFormikContext: () => ({
        values,
        setFieldValue: (name, value) => {
          values.price[name.split(".")[1]] = value;
        }
      })
    },
    "next-intl": { useTranslations: () => (key) => key },
    "rc-slider": { __esModule: true, default: Slider },
    "@/hooks": {
      useURLParams: () => ({
        updateURLParamsMany: (changes) => written.push(changes)
      })
    },
    "@/hooks/useFilterUrlSync": { useFilterUrlSync: () => true }
  })(resolve(src, "componets/molecules/SliderBar/index.tsx"));
  const slider = () => {
    hooks.rendering();
    return SliderBar({ name: "price.between", min: MIN, max: MAX }).props
      .children[0].props.children.props;
  };
  const start = slider();
  start.onChangeComplete([0, 1900]);
  assert.deepEqual(written, [], "a tap without a move writes nothing");
  slider().onChange([0, 2200]);
  slider().onChange([0, 1900]);
  start.onChangeComplete([0, 1900]);
  assert.deepEqual(values.price.between, [0, 1900]);
  assert.deepEqual(written, [
    { "price.between": [0, 1900], "price.gte": undefined }
  ]);
});

// The bar as the server renders it, on the real slider; a key on a handle moves it by one step.
const mountBar = (price) => {
  const values = { price: { ...price } };
  const handles = [];
  const Slider = (props) =>
    React.createElement(RealSlider, {
      ...props,
      handleRender: (node, info) => {
        const handle = props.handleRender?.(node, info) ?? node;
        handles[info.index] = handle.props;
        return handle;
      }
    });
  const { SliderBar } = createLoader({
    formik: {
      useFormikContext: () => ({
        values,
        setFieldValue: (name, value) => {
          values.price[name.split(".")[1]] = value;
        }
      })
    },
    "next-intl": { useTranslations: () => (key) => key },
    "rc-slider": { __esModule: true, default: Slider },
    "@/hooks": { useURLParams: () => ({ updateURLParamsMany: () => {} }) },
    "@/hooks/useFilterUrlSync": { useFilterUrlSync: () => false }
  })(resolve(src, "componets/molecules/SliderBar/index.tsx"));
  const html = renderToStaticMarkup(
    React.createElement(SliderBar, {
      name: "price.between",
      min: MIN,
      max: MAX
    })
  );
  const press = (index, which) =>
    handles[index].onKeyDown({ which, preventDefault: () => {} });
  return {
    values,
    html,
    stepUp: (index) => press(index, 39),
    stepDown: (index) => press(index, 37),
    positions: () =>
      Array.from(html.matchAll(/aria-valuenow="(\d+)"/g), ([, at]) =>
        Number(at)
      )
  };
};

test("a handle moved next to a typed price leaves that price as typed", () => {
  const low = mountBar({ between: [1800, 1933] });
  low.stepUp(0);
  assert.deepEqual(low.values.price.between, [1900, 1933]);

  const high = mountBar({ between: [2239, 2400] });
  high.stepDown(1);
  assert.deepEqual(high.values.price.between, [2239, 2300]);

  const top = mountBar({ between: [9800, 9999] });
  top.stepUp(0);
  assert.deepEqual(
    top.values.price,
    { between: [9900, 9999], gte: undefined },
    "the typed top limit is not lifted"
  );
});

// The bar with its state kept between renders, and a drag as rc-slider runs one: measured from where it
// began for the dragged handle, from the last move for the other. `sync` writes to the address.
const mountDrag = (price, width = 326, sync = false) => {
  const values = { price: { ...price } };
  const written = [];
  const scrolled = [];
  const hooks = keptHooks();
  const { SliderBar } = createLoader({
    react: { ...React, useState: hooks.useState, useRef: hooks.useRef },
    formik: {
      useFormikContext: () => ({
        values,
        setFieldValue: (name, value) => {
          values.price[name.split(".")[1]] = value;
        }
      })
    },
    "next-intl": { useTranslations: () => (key) => key },
    "rc-slider": { __esModule: true, default: () => null },
    "@/hooks": {
      useURLParams: () => ({
        updateURLParamsMany: (changes, scroll = true) => {
          written.push(changes);
          scrolled.push(scroll);
        }
      })
    },
    "@/hooks/useFilterUrlSync": { useFilterUrlSync: () => sync }
  })(resolve(src, "componets/molecules/SliderBar/index.tsx"));
  const bar = () => {
    hooks.rendering();
    return SliderBar({ name: "price.between", min: MIN, max: MAX }).props
      .children;
  };
  // The element around the slider: the browser hands it the events of the handles.
  const around = () => bar()[0].props;
  const slider = () => around().children.props;
  // How rc-slider aligns a value and moves a handle with these props.
  const offsets = ({ min, max, step, marks, pushable }) => {
    let offset;
    const Probe = () => {
      offset = useOffset(
        min,
        max,
        step,
        Object.keys(marks ?? {}).map((mark) => ({ value: Number(mark) })),
        true,
        typeof pushable === "boolean" ? pushable && step : pushable
      );
      return null;
    };
    renderToStaticMarkup(React.createElement(Probe));
    return offset;
  };
  const pointerDown = () => {
    const { document, HTMLInputElement } = globalThis;
    globalThis.document = { activeElement: null };
    globalThis.HTMLInputElement = class {};
    try {
      around().onPointerDownCapture();
    } finally {
      globalThis.document = document;
      globalThis.HTMLInputElement = HTMLInputElement;
    }
  };
  const grab = (index) => {
    pointerDown();
    const start = slider();
    const origin = [...start.value];
    let kept = origin;
    start.onBeforeChange(origin);
    return {
      // One mouse or touch move, in pixels from where the handle was taken.
      move: (px) => {
        const props = slider();
        const from = [...kept];
        from[index] = origin[index];
        const distance = (px / width) * (props.max - props.min);
        kept = offsets(props)[1](from, distance, index, "dist").values;
        const next = [...kept].sort((a, b) => a - b);
        if (String(next) !== String(props.value)) props.onChange(next);
      },
      // rc-slider ends a drag with the callback it had when the drag began.
      drop: () => start.onChangeComplete()
    };
  };
  // A key event on a handle as the browser hands it on: to the element around the slider on its way
  // down, then to what the bar left on the handle, where rc-slider acts on it.
  const keyEvent = (type, index, act = () => {}) => {
    around()[`${type}Capture`]?.({});
    const props = slider();
    const node = React.createElement("div", { [type]: () => act(props) });
    const handle = props.handleRender(node, {
      index,
      value: props.value[index]
    });
    handle.props[type]({});
  };
  // One arrow key on a handle, by so many steps. rc-slider ends the change when the key is released
  // on a handle.
  const key = (index, steps) => {
    keyEvent("onKeyDown", index, (props) => {
      const [formatValue, offsetValues] = offsets(props);
      const raw = [...props.value].sort((a, b) => a - b).map(formatValue);
      const next = offsetValues(raw, steps, index).values.sort((a, b) => a - b);
      props.onBeforeChange(raw);
      if (String(next) !== String(raw)) props.onChange(next);
    });
    return {
      release: () =>
        keyEvent("onKeyUp", index, (props) => props.onChangeComplete())
    };
  };
  // Focus leaves a handle: for another part of the slider, or for anything outside it.
  const leave = (inside = false) =>
    around().onBlur?.({
      currentTarget: { contains: () => inside },
      relatedTarget: null
    });
  // Tab on a handle: rc-slider does nothing with the key, and focus leaves the slider.
  const tab = (index) => {
    keyEvent("onKeyDown", index);
    leave();
  };
  const cancel = () => around().onTouchCancel?.({});
  // A finger put on a handle. Tells whether rc-slider got the touch and began a drag with it.
  const touch = (index) => {
    let began = false;
    keyEvent("onTouchStart", index, (props) => {
      began = true;
      props.onBeforeChange([...props.value]);
    });
    return began;
  };
  // Which slider is on the page: React mounts a new one when the key of the element changes.
  const mounted = () => around().children.key;
  // A price from the fields: confirmed with Enter, or left there when the focus went elsewhere.
  const type = (range, byEnter = false) =>
    bar()[1].props.onChange(range, byEnter);
  const handle = (index, value) =>
    slider().handleRender(
      React.createElement("div", { style: { left: "18%" } }),
      { index, value }
    ).props;
  return {
    values,
    written,
    scrolled,
    slider,
    press: pointerDown,
    grab,
    key,
    leave,
    tab,
    cancel,
    touch,
    mounted,
    type,
    handle
  };
};

test("a handle that reaches the other one still pushes it on", () => {
  const { values, stepUp } = mountBar({ between: [1900, 1933] });
  stepUp(0);
  assert.deepEqual(values.price.between, [1933, 2000]);

  const dragged = mountDrag({ between: [1900, 1933] });
  dragged.grab(0).move(1);
  assert.deepEqual(dragged.values.price.between, [1933, 2000]);
});

test("a handle dragged off a price both limits share leaves the other limit on it", () => {
  const { values, slider, grab } = mountDrag({ between: [1933, 1933] });
  const upper = grab(1);
  for (const [px, between] of [
    [1, [1933, 1933]],
    [2, [1933, 2000]],
    [3, [1933, 2000]],
    [1, [1933, 1933]],
    [-3, [1800, 1933]],
    [-1, [1900, 1933]],
    [3, [1933, 2000]]
  ]) {
    upper.move(px);
    assert.deepEqual(values.price.between, between, `${px} px`);
  }
  assert.equal(slider().pushable, false, "the drag goes on as it began");
  upper.drop();
  assert.equal(slider().pushable, 1);

  const lower = mountDrag({ between: [1933, 1933] });
  lower.grab(0).move(3);
  assert.deepEqual(lower.values.price.between, [1933, 2000]);

  const narrow = mountDrag({ between: [2200, 2200] }, 226);
  const handle = narrow.grab(1);
  handle.move(1);
  assert.deepEqual(narrow.values.price.between, [2200, 2200]);
  handle.move(2);
  assert.deepEqual(narrow.values.price.between, [2200, 2300]);

  const edge = mountDrag({ gte: 10000 });
  edge.grab(1).move(5);
  assert.deepEqual(edge.values.price, { gte: 10000 });
  edge.grab(1).move(-33);
  assert.deepEqual(edge.values.price, { between: undefined, gte: 9000 });
});

test("a key on limits that share a price moves that handle alone", () => {
  const down = mountBar({ between: [1933, 1933] });
  down.stepDown(1);
  assert.deepEqual(down.values.price.between, [1900, 1933]);

  const up = mountBar({ between: [1933, 1933] });
  up.stepUp(0);
  assert.deepEqual(up.values.price.between, [1933, 2000]);

  const edge = mountBar({ gte: 10000 });
  edge.stepDown(1);
  assert.deepEqual(edge.values.price, { between: undefined, gte: 9900 });
});

test("a key change ends when focus leaves the slider, though the key was never released on it", () => {
  const { values, written, slider, key, leave, type } = mountDrag(
    {},
    326,
    true
  );
  key(1, -1);
  leave(true);
  assert.deepEqual(written, [], "focus on the other handle ends nothing");
  leave();
  type([0, 9999]);
  assert.deepEqual(Object.keys(slider().marks), ["9999"]);
  key(0, 1).release();
  assert.deepEqual(values.price.between, [100, 9999]);
  assert.deepEqual(written, [
    { "price.between": [0, 9900], "price.gte": undefined },
    { "price.between": [0, 9999], "price.gte": undefined },
    { "price.between": [100, 9999], "price.gte": undefined }
  ]);
});

test("a tap on a handle after a typed price leaves that price", () => {
  const { values, written, grab, key, leave, type } = mountDrag({}, 326, true);
  key(1, -1);
  leave();
  type([0, 1933]);
  grab(1).drop();
  assert.deepEqual(values.price.between, [0, 1933]);
  assert.deepEqual(written.at(-1), {
    "price.between": [0, 1933],
    "price.gte": undefined
  });
});

test("a key change ends once: with its key, and not again when focus leaves", () => {
  const { written, key, leave } = mountDrag({}, 326, true);
  key(1, -1).release();
  leave();
  assert.deepEqual(written, [
    { "price.between": [0, 9900], "price.gte": undefined }
  ]);
});

test("a drag goes on as it began when the slider takes focus off a handle", () => {
  const { written, slider, grab, key, leave, type } = mountDrag({}, 326, true);
  key(1, -1).release();
  type([1933, 1933]);
  written.length = 0;
  const upper = grab(1);
  upper.move(2);
  leave();
  assert.equal(slider().pushable, false);
  assert.deepEqual(written, []);
  upper.drop();
  assert.deepEqual(written, [
    { "price.between": [1933, 2000], "price.gte": undefined }
  ]);
});

test("a drag goes on as it began when Tab takes focus off the slider", () => {
  const typed = mountDrag({ between: [0, 9999] }, 226, true);
  const upper = typed.grab(1);
  upper.move(-6);
  typed.tab(1);
  upper.move(-1);
  upper.drop();
  assert.deepEqual(typed.values.price.between, [0, 9999]);
  assert.deepEqual(typed.written, [
    { "price.between": [0, 9999], "price.gte": undefined }
  ]);

  const shared = mountDrag({ between: [1933, 1933] }, 226);
  const handle = shared.grab(1);
  handle.move(-3);
  shared.tab(1);
  handle.move(-4);
  assert.deepEqual(shared.values.price.between, [1800, 1933]);
});

test("a key that comes during a drag changes neither the price nor the drag", () => {
  const { values, written, slider, grab, key } = mountDrag(
    { between: [0, 9999] },
    226,
    true
  );
  const upper = grab(1);
  upper.move(-6);
  key(1, -1).release();
  assert.deepEqual(values.price.between, [0, 9700]);
  assert.deepEqual(written, []);
  assert.deepEqual(Object.keys(slider().marks), ["9999"]);
  upper.move(-1);
  upper.drop();
  assert.deepEqual(written, [
    { "price.between": [0, 9999], "price.gte": undefined }
  ]);

  // Dragged across the other handle, where rc-slider would step the other limit.
  const shared = mountDrag({ between: [9999, 9999] }, 226, true);
  const handle = shared.grab(1);
  handle.move(-3);
  shared.key(1, 1).release();
  handle.drop();
  assert.deepEqual(shared.values.price.between, [9900, 9999]);
  assert.deepEqual(shared.written, [
    { "price.between": [9900, 9999], "price.gte": undefined }
  ]);
});

test("keys pressed together are one change, with the marks of the first", () => {
  const { values, written, slider, key } = mountDrag(
    { between: [0, 9999] },
    326,
    true
  );
  const down = key(1, -1);
  key(1, 1);
  assert.deepEqual(values.price.between, [0, 9999]);
  assert.deepEqual(Object.keys(slider().marks), ["9999"]);
  key(0, 1);
  assert.deepEqual(values.price.between, [100, 9999]);
  down.release();
  assert.deepEqual(written, [
    { "price.between": [100, 9999], "price.gte": undefined }
  ]);
});

test("a press beside the handles leaves a key change to end when focus goes", () => {
  const { written, key, press, leave } = mountDrag({}, 326, true);
  key(1, -1);
  press();
  leave();
  assert.deepEqual(written, [
    { "price.between": [0, 9900], "price.gte": undefined }
  ]);
});

test("a cancelled touch ends its drag, and a key after it changes the price as usual", () => {
  const { written, grab, key, cancel } = mountDrag({}, 326, true);
  grab(1).move(-33);
  cancel();
  assert.deepEqual(written, [
    { "price.between": [0, 9000], "price.gte": undefined }
  ]);
  key(0, 1).release();
  assert.deepEqual(written.at(-1), {
    "price.between": [100, 9000],
    "price.gte": undefined
  });
});

test("the slider is mounted anew only to end a drag it did not end itself", () => {
  const { grab, key, cancel, type, mounted } = mountDrag({}, 326, true);
  const first = mounted();
  key(1, -1).release();
  type([0, 9999]);
  grab(1).drop();
  cancel();
  assert.equal(mounted(), first);
  grab(1).move(-33);
  cancel();
  const second = mounted();
  assert.notEqual(second, first, "a cancelled touch");
  grab(0).move(10);
  type([300, 1933]);
  assert.notEqual(mounted(), second, "a price typed during a drag");
});

test("a second finger on the slider does not begin a drag of its own", () => {
  const { touch, cancel, mounted } = mountDrag({ between: [0, 1933] });
  const first = mounted();
  assert.equal(touch(0), true);
  assert.equal(touch(1), false, "rc-slider follows one finger at a time");
  cancel();
  assert.notEqual(mounted(), first);
  assert.equal(touch(1), true, "the next touch drags again");

  const keyed = mountDrag({ between: [0, 1933] });
  keyed.key(1, -1);
  assert.equal(keyed.touch(0), true, "a key still held keeps no touch away");
});

test("a price that lands because focus left its control leaves the page where it is", () => {
  const { scrolled, type, grab, key, leave } = mountDrag(
    { between: [0, 9999] },
    326,
    true
  );
  type([0, 1933]);
  key(1, -1);
  leave();
  assert.deepEqual(
    scrolled,
    [false, false],
    "a field, then a key never released"
  );
  type([0, 2500], true);
  key(1, -1).release();
  const upper = grab(1);
  upper.move(-33);
  upper.drop();
  assert.deepEqual(
    scrolled.slice(2),
    [true, true, true],
    "Enter, a released key and a drag show the list from its top"
  );
});

test("a typed price is shown as typed after a drag the slider never ended", () => {
  const { values, written, slider, grab, key, type } = mountDrag({}, 326, true);
  grab(1).move(-33);
  type([0, 9999]);
  assert.deepEqual(Object.keys(slider().marks), ["9999"]);
  written.length = 0;
  key(1, -1).release();
  const keyed = [{ "price.between": [0, 9900], "price.gte": undefined }];
  assert.deepEqual(written, keyed, "a key after it ends as usual");
  type([0, 9999]);
  written.length = 0;
  grab(0).drop();
  assert.deepEqual(values.price.between, [0, 9999]);
  assert.deepEqual(written, []);
});

test("a handle is labelled with the price it holds, also while dragged across the other", () => {
  const { grab, handle } = mountDrag({ between: [1933, 1933] });
  grab(1).move(-3);
  assert.equal(handle(1, 1800).style["--before-text-2"], '"1800"');
  assert.equal(handle(1, 1800)["aria-valuetext"], "1800");
  assert.equal(handle(1, 1800)["aria-label"], "priceFrom");
  assert.equal(handle(0, 1933).style["--before-text-1"], '"1933"');
  assert.equal(handle(0, 1933)["aria-label"], "priceTo");
  assert.equal(handle(0, 1933).style.left, "18%");

  const open = mountDrag({ gte: 10000 });
  assert.equal(open.handle(0, 10000).style["--before-text-1"], '"10000"');
  assert.equal(open.handle(0, 10000)["aria-label"], "priceFrom");
  assert.equal(open.handle(1, 10000).style["--before-text-2"], '"10k+"');
  assert.equal(open.handle(1, 10000)["aria-label"], "priceTo");
  open.grab(1).move(-33);
  assert.equal(open.handle(1, 9000).style["--before-text-2"], '"9000"');
  assert.equal(open.handle(0, 10000).style["--before-text-1"], '"10k+"');
  assert.equal(open.handle(0, 10000)["aria-valuetext"], "10000+");
});

test("the slider stands where the fields say", () => {
  const open = mountBar({});
  assert.deepEqual(open.positions(), [MIN, MAX]);
  assert.match(open.html, /aria-valuetext="10000\+"/);

  const swapped = mountBar({ between: [3000, 1000] });
  assert.deepEqual(swapped.positions(), [1000, 3000]);
  assert.match(swapped.html, /--before-text-1:&quot;1000&quot;/);
  assert.match(swapped.html, /--before-text-2:&quot;3000&quot;/);
});

// The hook that writes a filter into the address, as a filter rendered with `rendered` holds it
// while the address bar already shows `live`.
const mountAddress = (t, rendered, live) => {
  const pushed = [];
  const scrolls = [];
  const location = { search: live };
  const previous = globalThis.window;
  globalThis.window = {
    location,
    history: {
      pushState: (_state, _title, url) => {
        pushed.push(url);
        location.search = url.includes("?") ? url.slice(url.indexOf("?")) : "";
      }
    },
    scrollTo: (...to) => scrolls.push(to)
  };
  t.after(() => (globalThis.window = previous));
  const { useURLParams: address } = createLoader({
    "next/navigation": {
      useSearchParams: () => new URLSearchParams(rendered)
    },
    "@/hooks/usePublicPathname": { usePublicPathname: () => "/uk/hookah" }
  })(resolve(src, "hooks/useURLParams.tsx"));
  return { ...address(), pushed, scrolls };
};

test("a filter changed under the press that left a typed price keeps that price", (t) => {
  // The filter was rendered before the price landed in the address.
  const { updateURLParams, updateURLParamsMany, pushed, scrolls } =
    mountAddress(
      t,
      "sort=cheap&page=2",
      "?sort=cheap&page=2&price.between=0%2C1933"
    );
  updateURLParams("numberOf.gt", [0]);
  assert.deepEqual(pushed, [
    "/uk/hookah?sort=cheap&price.between=0%2C1933&numberOf.gt=0"
  ]);
  assert.deepEqual(
    scrolls,
    [[0, 0]],
    "a changed filter shows its list from the top"
  );
  updateURLParamsMany({ "price.between": [0, 2500] }, false);
  assert.equal(
    pushed.at(-1),
    "/uk/hookah?sort=cheap&price.between=0%2C2500&numberOf.gt=0"
  );
  assert.equal(
    scrolls.length,
    1,
    "a change told to stay leaves the page where it is"
  );
});

// The page links of a listing rendered with the address `rendered` while the address bar shows `live`.
const mountPages = (t, rendered, live) => {
  const previous = globalThis.window;
  globalThis.window = { location: { search: live } };
  t.after(() => (globalThis.window = previous));
  const hooks = keptHooks();
  const { usePageHref } = createLoader({
    react: { ...React, useCallback: (callback) => callback },
    "next/navigation": {
      useSearchParams: () => new URLSearchParams(rendered)
    },
    "@/hooks/usePublicPathname": { usePublicPathname: () => "/uk/hookah" }
  })(resolve(src, "hooks/usePageHref.ts"));
  const { ProductSection } = createLoader({
    react: { ...React, useState: hooks.useState },
    "@/componets/atoms": { Button: () => null, Icon: () => null },
    "@/hoc": { WrapperActionsProduct: ({ children }) => children },
    "../ProductList": { ProductList: () => null },
    "next-intl": { useTranslations: () => (key) => key }
  })(resolve(src, "componets/organisms/ProductSection/index.tsx"));
  const anchors = (node) =>
    [node.props.children]
      .flat(Infinity)
      .filter((child) => child?.props)
      .flatMap((child) => (child.type === "a" ? [child] : anchors(child)));
  return (props) => {
    hooks.rendering();
    const section = ProductSection({ pageHref: usePageHref(), ...props });
    const pagination = section.props.children.at(-1);
    return anchors(pagination.type(pagination.props));
  };
};

test("a page link pressed under the press that left a typed price keeps that price", (t) => {
  const pages = mountPages(
    t,
    "sort=cheap",
    "?sort=cheap&price.between=0%2C1933"
  );
  const links = pages({
    data: [{}],
    paginationData: { page: 1, pageCount: 3 }
  });
  assert.deepEqual(
    links.map((link) => link.props.href),
    [
      "/uk/hookah?sort=cheap",
      "/uk/hookah?sort=cheap&page=2",
      "/uk/hookah?sort=cheap&page=3"
    ],
    "a link is rendered from the address the listing was rendered with"
  );
  const priced = [
    "/uk/hookah?sort=cheap&price.between=0%2C1933",
    "/uk/hookah?sort=cheap&price.between=0%2C1933&page=2",
    "/uk/hookah?sort=cheap&price.between=0%2C1933&page=3"
  ];
  const followed = (press) =>
    links.map((link) => {
      const pressed = { href: link.props.href };
      link.props[press]?.({ currentTarget: pressed });
      return pressed.href;
    });
  assert.deepEqual(followed("onClick"), priced);
  assert.deepEqual(
    followed("onAuxClick"),
    priced,
    "the middle button opens the same address"
  );
});

test("the page numbers stay with the list they came with until another list arrives", (t) => {
  const pages = mountPages(
    t,
    "sort=cheap&page=2",
    "?sort=cheap&price.between=0%2C1933"
  );
  const numbers = (props) =>
    pages(props).map(
      (link) => `${link.props.children}${link.props["aria-current"] ? "*" : ""}`
    );
  const list = [{}];
  const paginationData = { page: 2, pageCount: 12 };
  const second = ["1", "2*", "3", "4", "12"];
  assert.deepEqual(
    numbers({ data: list, paginationData, currentPage: 2 }),
    second
  );
  assert.deepEqual(
    numbers({ data: list, paginationData, currentPage: 1 }),
    second,
    "a price that landed took the page out of the address, and the list shown is still the old one"
  );
  const more = [...list, {}];
  assert.deepEqual(
    numbers({
      data: more,
      paginationData: { page: 3, pageCount: 12 },
      currentPage: 2
    }),
    second,
    "a list that only grew is still on the page of the address"
  );
  assert.deepEqual(
    numbers({
      data: more,
      paginationData: { page: 3, pageCount: 12 },
      currentPage: 1
    }),
    second,
    "and keeps that page when the address drops it"
  );
  const priced = {
    data: [{}],
    paginationData: { page: 1, pageCount: 4 },
    currentPage: 1
  };
  assert.deepEqual(numbers(priced), ["1*", "2", "3", "4"]);
  assert.deepEqual(
    numbers(priced),
    ["1*", "2", "3", "4"],
    "another list brings the page of its own address, also when it is rendered again"
  );
});

test("the price chip names the limit and resets only the price", (t) => {
  const uk = appRequire("./messages/uk.json").Filter.price;
  const ru = appRequire("./messages/ru.json").Filter.price;
  assert.deepEqual(Object.keys(uk), Object.keys(ru));
  const chip = (query, filterReady = true) => {
    const updates = [];
    const fetched = [];
    const { PriceFilterChip } = createLoader({
      "next-intl": {
        useTranslations: () => (key, values) =>
          uk[key].replace(/\{(\w+)\}/g, (_, name) => values[name])
      },
      "@/hooks/useURLParams": {
        useURLParams: () => ({
          searchParams: new URLSearchParams(query),
          updateURLParamsMany: (changes) => updates.push(changes)
        })
      }
    })(resolve(src, "componets/molecules/PriceFilterChip/index.tsx"));
    const tree = PriceFilterChip({
      filterReady,
      fetchFilterProduct: (values) => fetched.push(values)
    });
    return { button: tree?.props.children.props, updates, fetched };
  };
  assert.equal(chip("sort=cheap").button, undefined);
  assert.equal(chip("price.between=x").button, undefined);
  assert.match(chip("price.gte=500").button["aria-label"], /^Ціна від 500 грн/);
  assert.match(
    chip("price.between=500,1933").button["aria-label"],
    /^Ціна 500–1933 грн/
  );
  const { button, updates, fetched } = chip("price.between=0,1933&sort=cheap");
  assert.equal(button["aria-label"], "Ціна до 1933 грн. Скинути фільтр ціни");
  button.onClick();
  assert.deepEqual(updates, [
    { "price.between": undefined, "price.gte": undefined }
  ]);
  assert.deepEqual(fetched, []);
  const foreign = chip("price=7&price.gte=500&price.lte=1933&sort=cheap");
  foreign.button.onClick();
  assert.deepEqual(
    foreign.updates,
    [
      {
        "price.between": undefined,
        "price.gte": undefined,
        "price.lte": undefined,
        price: undefined
      }
    ],
    "a price condition the filter did not write goes too"
  );

  const previous = globalThis.window;
  globalThis.window = { location: { search: "?brand.slug.in=hornet" } };
  t.after(() => (globalThis.window = previous));
  const early = chip("price.between=0,1933&brand.slug.in=hornet", false);
  early.button.onClick();
  assert.deepEqual(early.fetched, [{ brand: { slug: { in: ["hornet"] } } }]);
});
