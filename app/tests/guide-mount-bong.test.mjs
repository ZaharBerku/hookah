import assert from "node:assert/strict";
import { resolve } from "node:path";

import { FakeElement, FakeTarget, installPage } from "./support/fake-dom.mjs";
import { guideTest } from "./support/guide-texts.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const { mount } = createLoader({})(resolve(src, "guides/bong/runtime.ts"));
let locale;
let strings;
const test = guideTest("bong", (text) => ({ locale, strings } = text));
const DIFFERENCE = {
  uk: "Різниця рівнів — 7,6 см",
  ru: "Разница уровней — 7,6 см"
};
const keys = ["straight", "beaker", "bubbler", "mini", "disc", "multi"];

class Node extends FakeElement {
  children = [];
  style = { setProperty: (key, value) => (this.style[key] = value) };
  constructor(props) {
    super(props);
    this.classList.toggle = (key, on) =>
      on ? this.classes.add(key) : this.classes.delete(key);
  }
  append(child) {
    this.children.push(child);
  }
  replaceChildren() {
    this.children = [];
  }
}

function fixture() {
  const view = installPage();
  view.getComputedStyle = () => ({ getPropertyValue: () => "80px" });
  const reduced = new FakeTarget();
  reduced.matches = false;
  view.matchMedia = () => reduced;
  const root = new Node({ ownerDocument: { createElement: () => new Node() } });
  const add = (selector, props = {}) => {
    const item = new Node(props);
    root.found.set(selector, [item]);
    return item;
  };
  for (const selector of [
    ".lab",
    ".modes",
    "#model",
    "#render",
    ".lead",
    ".nameplates",
    "#parts",
    "#compare-panel",
    "#study-panel",
    "button#reset",
    "button#exchange",
    "button#motion",
    "#motion span",
    "#motion use",
    "#play",
    "#pause",
    "output#amount",
    "#name-left b",
    "#name-left span",
    "#name-right b",
    "#name-right span",
    "#result",
    "#result-text",
    "#scene-title",
    "#scene-desc",
    "#scale",
    "#category",
    "#part-title",
    "#part-copy",
    ".game",
    "#shadow",
    "#round",
    "#score",
    "#answers",
    "button#next",
    "#prompt",
    "#progress",
    "#start",
    "#guess"
  ])
    add(selector);
  add('button#compare[aria-controls="compare-panel"]');
  add('button#explore[aria-controls="study-panel"]');
  add('input#volume[type="range"][min="0"][max="150"][step="5"]');
  add('input#cutaway[type="checkbox"]', { checked: true });
  for (const side of ["left", "right"]) {
    add("select#" + side, { options: keys.map((value) => ({ value })) });
  }
  for (const selector of [".form-picker button", ".inspect"]) {
    root.found.set(
      selector,
      keys.map((key) => new Node({ dataset: { key }, tagName: "BUTTON" }))
    );
  }
  root.found.set(
    ".plate",
    root.querySelectorAll(".inspect").map(
      (button) =>
        new Node({
          closest: () => new Node({ found: new Map([[".inspect", [button]]]) })
        })
    )
  );
  root.found.set(
    ".text-action",
    ["baseline", "chambers"].map(
      (demo) => new Node({ dataset: { demo }, tagName: "BUTTON" })
    )
  );
  const game = add(".game-link", { hash: "#guess" });
  root.found.set(".toc a", [new Node({ hash: "#start" }), game]);
  const listeners = () =>
    [view, reduced, root, ...Array.from(root.found.values()).flat()].reduce(
      (n, item) => n + item.count(),
      0
    );
  return { root, listeners };
}

test("the comparison starts at 120 ml, swaps both sides and stops listening on cleanup", () => {
  const { root, listeners } = fixture();
  const cleanup = mount(root, strings);
  assert.ok(root.classes.has("enhanced"));
  assert.equal(root.querySelector("output#amount").value, "120 мл");
  assert.equal(root.querySelector("#result").textContent, DIFFERENCE[locale]);
  const pair = () =>
    ["left", "right"].map((side) => root.querySelector("select#" + side).value);
  assert.deepEqual(pair(), ["straight", "beaker"]);
  root.querySelector("button#exchange").emit("click");
  assert.deepEqual(pair(), ["beaker", "straight"]);
  assert.equal(root.querySelector("#answers").children.length, 3);
  cleanup();
  assert.equal(listeners(), 0);
});

test("a missing comparison, study or quiz element leaves the guide inactive", () => {
  for (const selector of fixture().root.found.keys()) {
    const { root, listeners } = fixture();
    root.found.delete(selector);
    assert.throws(
      () => mount(root, strings),
      /^Error: The guide has no /,
      selector
    );
    assert.equal(listeners(), 0);
    assert.ok(!root.classes.has("enhanced"));
  }
});

test("revealed controls require valid models, demos, gallery buttons and link targets", () => {
  const cases = [
    ["select#left", (list) => list[0].options.pop(), /select#left/],
    [
      "select#right",
      (list) => (list[0].options[2].value = "unknown"),
      /select#right/
    ],
    [".form-picker button", (list) => delete list[2].dataset.key, /data-key/],
    [
      ".form-picker button",
      (list) => (list[2].dataset.key = "constructor"),
      /data-key/
    ],
    [".inspect", (list) => (list[1].dataset.key = "straight"), /data-key/],
    [".inspect", (list) => (list[2].dataset.key = ""), /data-key/],
    [".inspect", (list) => (list[1].tagName = "DIV"), /inspect/],
    [".plate", (list) => (list[1].closest = () => null), /inspect/],
    [".plate", (list) => (list[1].closest = () => new Node()), /inspect/],
    [".plate", (list) => (list[1].closest = list[0].closest), /inspect/],
    [".text-action", (list) => delete list[0].dataset.demo, /data-demo/],
    [".text-action", (list) => (list[1].dataset.demo = "other"), /data-demo/],
    [".toc a", (list) => (list[0].hash = ""), /href/],
    [".toc a", (list) => (list[0].hash = "#missing"), /#missing/],
    [".game-link", (list) => (list[0].hash = "#start"), /game-link/]
  ];
  for (const [selector, change, message] of cases) {
    const { root, listeners } = fixture();
    change(root.querySelectorAll(selector));
    assert.throws(() => mount(root, strings), message);
    assert.equal(listeners(), 0);
    assert.ok(!root.classes.has("enhanced"));
  }
});

test("choosing a model on a phone brings back a diagram whose top is under the site header", () => {
  for (const [top, moved] of [
    [40, true],
    [100, false]
  ]) {
    const { root } = fixture();
    window.matchMedia = () =>
      Object.assign(new FakeTarget(), { matches: true });
    root.querySelector("#model").top = top;
    const cleanup = mount(root, strings);
    root
      .querySelector('button#explore[aria-controls="study-panel"]')
      .emit("click");
    root.querySelector("#model").scrolledWith = undefined;
    root.querySelectorAll(".form-picker button")[1].emit("click");
    assert.equal(
      root.querySelector("#model").scrolledWith?.block,
      moved ? "start" : undefined,
      `${top}`
    );
    cleanup();
  }
});

test("the next round brings back a quiz whose top is under the site header", () => {
  for (const [top, moved] of [
    [-30, true],
    [8, true],
    [59, true],
    [60, false],
    [100, false]
  ]) {
    const { root } = fixture();
    root.querySelector(".game").top = top;
    const cleanup = mount(root, strings);
    root.querySelector("button#next").emit("click");
    assert.equal(
      root.querySelector(".game").scrolledWith?.block,
      moved ? "start" : undefined,
      `${top}`
    );
    cleanup();
  }
});

test("the introduction follows the active mode even when hidden controls fire", () => {
  const { root } = fixture();
  root.querySelector(".lead").textContent = "Original introduction";
  const cleanup = mount(root, strings);
  root
    .querySelector('button#explore[aria-controls="study-panel"]')
    .emit("click");
  const left = root.querySelector("select#left");
  left.value = "multi";
  left.emit("change");
  assert.equal(root.querySelector(".lead").textContent, strings.study);
  root.querySelector("button#reset").emit("click");
  const intro = root.querySelector(".lead").textContent;
  root.querySelectorAll(".form-picker button")[4].emit("click");
  assert.equal(root.querySelector("#parts").dataset.key, "disc");
  assert.equal(root.querySelector(".lead").textContent, intro);
  cleanup();
});

test("the contents cursor tracks the visible reading area below the header", () => {
  const { root } = fixture();
  root.querySelector("#guess").top = 290;
  const cleanup = mount(root, strings);
  assert.equal(
    root.querySelector(".game-link").attributes.get("aria-current"),
    "location"
  );
  cleanup();
});
