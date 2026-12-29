import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const RealSlider = appRequire("rc-slider").default;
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
      onChange: (next) => {
        range = next;
        changes.push(next);
      }
    });
  const input = (index) =>
    group().props.children[index].props.children.find(
      (child) => child?.type === "input"
    ).props;
  return {
    changes,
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
  const { changes, text, type, blur, enter } = mountInputs(false);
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
});

test("a sidebar draft is dropped when the price changes elsewhere", () => {
  const { changes, text, type, blur, slide } = mountInputs(false);
  type(1, "1933");
  slide([0, 4000]);
  assert.deepEqual(text(), ["", "4000"]);
  blur(false);
  assert.deepEqual(changes, []);
});

test("the address gets the last price of a drag, not the one it started from", () => {
  const values = { price: { between: [0, 1933] } };
  const written = [];
  const Slider = () => null;
  const { SliderBar } = createLoader({
    react: {
      ...React,
      useState: () => [undefined, () => {}],
      useRef: (() => {
        const ref = { current: null };
        return () => ref;
      })()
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
  const slider = () =>
    SliderBar({ name: "price.between", min: MIN, max: MAX }).props.children[0]
      .props.children.props;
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
      handleRender: (node, { index }) => {
        handles[index] = node.props;
        return node;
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

test("a handle that reaches the other one still pushes it on", () => {
  const { values, stepUp } = mountBar({ between: [1900, 1933] });
  stepUp(0);
  assert.deepEqual(values.price.between, [1933, 2000]);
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

  const previous = globalThis.window;
  globalThis.window = { location: { search: "?brand.slug.in=hornet" } };
  t.after(() => (globalThis.window = previous));
  const early = chip("price.between=0,1933&brand.slug.in=hornet", false);
  early.button.onClick();
  assert.deepEqual(early.fetched, [{ brand: { slug: { in: ["hornet"] } } }]);
});
