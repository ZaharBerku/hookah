import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { walk } from "./support/contact-form.mjs";
import { createHookRunner } from "./support/hook-runner.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const element = (type, props) => ({ type, props });
const loadPicker = (file) => {
  const runner = createHookRunner();
  const react = {
    ...runner.react,
    forwardRef: (render) => (props) => render(props, null)
  };
  const picker = createLoader({
    react,
    "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: "Fragment" },
    "next-intl": { useTranslations: () => (key) => key },
    "@/componets/atoms": {
      Icon: "Icon",
      Label: "Label",
      Modal: "Modal",
      Portal: "Portal"
    }
  })(resolve(src, "componets/organisms/ContactForm", file));
  return (name, props) => {
    const nodes = [];
    walk(
      runner.render(() => picker[name](props)),
      (node) => nodes.push(node)
    );
    return nodes;
  };
};

const OPTIONS = [
  { label: "Відділення №1", value: "b1" },
  { label: "Відділення №2", value: "b2" }
];
const sheetProps = (extra = {}) => ({
  title: "Branch",
  searchLabel: "Number or address",
  search: "",
  onSearch: () => {},
  onClose: () => {},
  options: OPTIONS,
  onSelect: () => {},
  ...extra
});
const of = (nodes, type) => nodes.filter((node) => node.type === type);

test("the sheet is a labelled dialog with the leading row above the options", () => {
  const render = loadPicker("PickerSheet.tsx");
  const picked = [];
  const nodes = render(
    "PickerSheet",
    sheetProps({
      leading: element("button", { children: "Map" }),
      selected: "Відділення №2",
      caption: "Regional centres",
      onSelect: (option) => picked.push(option.value)
    })
  );
  const [modal] = of(nodes, "Modal");
  const [title] = of(nodes, "h2");
  assert.equal(modal.props.open, true);
  assert.equal(modal.props.labelledBy, title.props.id);
  assert.match(modal.props.classes.wrapper, /\bph-no-capture\b/);

  const rows = of(nodes, "button").filter(
    (button) => !button.props["aria-label"]
  );
  assert.deepEqual(
    rows.map((button) => button.props.children?.[0]?.props?.children ?? "Map"),
    ["Map", "Відділення №1", "Відділення №2"]
  );
  assert.deepEqual(
    rows.map((button) => button.props["aria-current"]),
    [undefined, undefined, "true"]
  );
  assert.equal(of(nodes, "h3")[0].props.children, "Regional centres");
  rows[1].props.onClick();
  assert.deepEqual(picked, ["b1"]);
});

test("the search box is labelled, reports typing and can be cleared", () => {
  const render = loadPicker("PickerSheet.tsx");
  const typed = [];
  const onSearch = (value) => typed.push(value);
  let nodes = render("PickerSheet", sheetProps({ onSearch }));
  const [input] = of(nodes, "input");
  const [label] = of(nodes, "label");
  assert.equal(label.props.htmlFor, input.props.id);
  assert.equal(label.props.children, "Number or address");
  assert.equal(input.props.autoFocus, undefined);
  input.props.onChange({ target: { value: "12" } });
  assert.equal(
    of(nodes, "button").some(
      (button) => button.props["aria-label"] === "clear"
    ),
    false
  );

  nodes = render("PickerSheet", sheetProps({ onSearch, search: "12" }));
  of(nodes, "button")
    .find((button) => button.props["aria-label"] === "clear")
    .props.onClick();
  assert.deepEqual(typed, ["12", ""]);
});

test("loading replaces the options with a status, and no options show the empty content", () => {
  const render = loadPicker("PickerSheet.tsx");
  let nodes = render(
    "PickerSheet",
    sheetProps({ isLoading: true, loadingText: "Loading branches" })
  );
  assert.equal(of(nodes, "li").length, 0);
  const [status] = nodes.filter((node) => node.props?.role === "status");
  assert.ok(status.props.children.includes("Loading branches"));
  assert.equal(status.props["aria-label"], undefined);

  nodes = render("PickerSheet", sheetProps({ isLoading: true }));
  assert.equal(
    nodes.find((node) => node.props?.role === "status").props["aria-label"],
    "loading"
  );

  nodes = render("PickerSheet", sheetProps({ options: [], empty: "Nothing" }));
  assert.equal(of(nodes, "li").length, 0);
  const [empty] = nodes.filter((node) => node.props?.children === "Nothing");
  assert.equal(empty.props.role, "status");
});

test("the field button is named by its label and value and opens the sheet", () => {
  const render = loadPicker("PickerField.tsx");
  const calls = [];
  const props = {
    label: "City",
    placeholder: "Kyiv",
    value: "",
    isRequred: true,
    expanded: false,
    onOpen: () => calls.push("open"),
    onClear: () => calls.push("clear")
  };
  let nodes = render("PickerField", props);
  let [button, ...others] = of(nodes, "button");
  const [label] = of(nodes, "Label");
  const [value] = of(nodes, "span");
  assert.equal(others.length, 0);
  assert.equal(button.props.type, "button");
  assert.equal(button.props["aria-haspopup"], "dialog");
  assert.equal(button.props["aria-labelledby"], label.props.id);
  assert.equal(value.props.children, "Kyiv");
  const inside = [];
  walk(button.props.children, (node) => inside.push(node.props?.type));
  assert.ok(inside.includes("ChevronDownIcon"));
  assert.match(button.props.className, /\bw-full\b/);
  button.props.onClick();

  nodes = render("PickerField", {
    ...props,
    value: "Lviv",
    helperText: "Pick a city"
  });
  [button, ...others] = of(nodes, "button");
  assert.equal(of(nodes, "span")[0].props.children, "Lviv");
  assert.equal(
    button.props["aria-labelledby"],
    `${of(nodes, "Label")[0].props.id} ${of(nodes, "span")[0].props.id}`
  );
  assert.equal(
    button.props["aria-describedby"],
    of(nodes, "span").at(-1).props.id
  );
  assert.equal(others[0].props["aria-label"], "clear: City");
  assert.match(others[0].props.className, /\bh-11 w-11\b/);
  others[0].props.onClick();
  assert.deepEqual(calls, ["open", "clear"]);
});

test("the branch button describes both the required field and the map result", () => {
  const render = loadPicker("PickerField.tsx");
  const nodes = render("PickerField", {
    label: "Branch",
    value: "",
    helperText: "Required",
    "aria-describedby": "map-result"
  });
  const [button] = of(nodes, "button");
  const helper = of(nodes, "span").at(-1);
  assert.deepEqual(button.props["aria-describedby"].split(" "), [
    helper.props.id,
    "map-result"
  ]);
});
