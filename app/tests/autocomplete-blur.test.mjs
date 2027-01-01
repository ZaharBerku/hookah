import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, test } from "node:test";

import { createHookRunner } from "./support/hook-runner.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

afterEach(() => {
  delete globalThis.window;
});

const walk = (node, visit) => {
  if (Array.isArray(node)) return node.forEach((child) => walk(child, visit));
  if (!node || typeof node !== "object") return;
  visit(node);
  walk(node.props?.children, visit);
};

const mountField = (options) => {
  globalThis.window = {
    addEventListener: () => {},
    removeEventListener: () => {},
    innerHeight: 900
  };
  const runner = createHookRunner();
  const element = (type, props) => ({ type, props });
  const { Autocomplete } = createLoader({
    react: { ...runner.react, forwardRef: (render) => render },
    "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: "Fragment" },
    "next-intl": { useTranslations: () => (key) => key },
    "@/componets/atoms": { Label: "Label", Icon: "Icon", Button: "Button" },
    "../Price": { Price: "Price" }
  })(resolve(src, "componets/molecules/Autocomplete/index.tsx"));
  const reported = [];
  const view = () => {
    const found = {};
    const tree = runner.render(() =>
      Autocomplete(
        {
          options,
          name: "city",
          setCurrentValue: (value) => reported.push(value)
        },
        null
      )
    );
    walk(tree, (node) => {
      if (node.type === "input") found.input = node.props;
      if (node.type === "li" && node.props.onClick) {
        (found.options ??= []).push(node.props);
      }
      if (
        node.type === "div" &&
        String(node.props.className).includes("fixed")
      ) {
        found.backdrop = node.props;
      }
    });
    return found;
  };
  return {
    view,
    reported,
    replaceOptions: (next) => {
      options = next;
    }
  };
};

test("text dropped by a click outside the list is dropped for the form too", () => {
  const field = mountField([{ label: "Kyiv", value: "kyiv" }]);
  const { input } = field.view();
  input.onFocus();
  input.onChange({ target: { value: "Ky" } });
  assert.deepEqual(field.reported, ["Ky"]);
  field.view().backdrop.onClick();
  const after = field.view();
  assert.equal(after.input.value, "");
  assert.deepEqual(field.reported, ["Ky", ""]);
});

test("a chosen option survives a click outside the list", () => {
  const field = mountField([{ label: "Kyiv", value: "kyiv" }]);
  field.view().input.onFocus();
  field.view().options[0].onClick();
  field.view().input.onFocus();
  field.view().backdrop.onClick();
  assert.equal(field.view().input.value, "Kyiv");
  assert.deepEqual(field.reported, []);
});

test("a highlighted leading card stays selected when product results arrive", () => {
  const options = [
    { label: "№ 000", value: "/game/assembly", content: "Card" }
  ];
  const field = mountField(options);
  globalThis.document = { getElementById: () => null };
  try {
    field.view().input.onFocus();
    field.view().input.onKeyDown({ key: "ArrowDown", preventDefault() {} });
    field.view();
    field.replaceOptions([...options, { label: "Product", value: "/product" }]);
    field.view();
    assert.equal(field.view().options[0]["aria-selected"], true);
    field.replaceOptions([{ label: "Product", value: "/product" }]);
    field.view();
    assert.equal(field.view().options[0]["aria-selected"], false);
  } finally {
    delete globalThis.document;
  }
});
