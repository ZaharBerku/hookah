import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { FakeElement, FakeTarget, installPage } from "./support/fake-dom.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const { mount } = createLoader({})(resolve(src, "guides/assembly/runtime.ts"));
const { strings } = JSON.parse(
  readFileSync(resolve(src, "guides/assembly/uk.json"), "utf8")
);

const buttons = [
  "button#build-mode",
  "button#quiz-mode",
  "button#auto",
  "button#back",
  "button#advance",
  'button[data-stage="4"]',
  "button#challenge",
  "button#reverse-demo"
];
const parts = ["shaft", "tray", "hose", "mouth", "seal", "bowl", "base"];

function fragment(page) {
  const view = installPage(page);
  globalThis.document = Object.assign(new FakeTarget(), {
    fonts: { ready: Promise.resolve() }
  });
  const nodes = [view, document];
  const element = () => {
    const node = new FakeElement({
      style: {},
      textContent: "part",
      getComputedTextLength: () => 50,
      getBoundingClientRect: () => ({ top: 0, bottom: 1200, width: 640 })
    });
    node.classList.toggle = (name, active) =>
      active ? node.classes.add(name) : node.classes.delete(name);
    node.classList.remove = (name) => node.classes.delete(name);
    nodes.push(node);
    return node;
  };
  const root = element();
  const add = (selector, parent = root) => {
    const node = element();
    parent.found.set(selector, [node]);
    return node;
  };
  const at = (selector) => root.querySelector(selector);
  for (const selector of [
    "#model",
    "#viewport",
    "#axis",
    "#goal",
    "#goal .signal",
    "#simulator",
    ".hero",
    "#message",
    "#message span",
    "#counter",
    "#amount",
    "#step-title",
    "#step-description",
    "#hint",
    "#auto use",
    "#auto span",
    "symbol#play",
    "symbol#pause",
    "symbol#reset",
    "#start",
    ...buttons
  ])
    add(selector);
  root.found.set("button.interactive, .interactive button", buttons.map(at));
  add(".toc a").hash = "#start";
  root.found.set(".progress i", Array.from({ length: 6 }, element));
  root.found.set(".liquid", [element(), element()]);
  const pieces = parts.map((key) => add(`.piece[data-piece="${key}"]`));
  const labels = parts.map((key) => add(`.label[data-tag="${key}"]`));
  root.found.set(".piece", pieces);
  root.found.set(".label", labels);
  root.found.set(
    ".tag-button",
    labels.map((tag) => {
      add(".leader", tag);
      add(".pin", tag);
      add("text", tag);
      return add(".tag-button", tag);
    })
  );
  return {
    root,
    at,
    pieces,
    labels,
    count: () => nodes.reduce((sum, node) => sum + node.count(), 0)
  };
}

test("assembly validates all controls and their targets before enhancing the fragment", () => {
  const cases = [
    ...[
      ...buttons,
      "#viewport",
      "#goal .signal",
      "symbol#pause",
      "#auto use",
      "#auto span",
      ".toc a",
      "#start",
      ".liquid",
      '.piece[data-piece="shaft"]',
      '.label[data-tag="tray"]'
    ].map((selector) => [({ root }) => root.found.delete(selector), selector]),
    [
      ({ root }) =>
        root.found
          .get("button.interactive, .interactive button")
          .push(new FakeElement()),
      "interactive"
    ],
    [({ root }) => root.found.get(".progress i").pop(), ".progress i"],
    [
      ({ root }) => {
        root.found.get("button.interactive, .interactive button")[0] =
          new FakeElement();
      },
      "button.interactive, .interactive button"
    ],
    [({ at }) => (at(".toc a").hash = ""), "href"],
    ...[".pin", ".leader", ".tag-button", "text"].map((selector) => [
      ({ labels }) => labels[4].found.delete(selector),
      selector
    ]),
    [({ labels }) => labels.push(new FakeElement()), ".label"],
    [({ pieces }) => pieces.push(new FakeElement()), ".piece"],
    [
      ({ root }) => root.found.get(".tag-button").push(new FakeElement()),
      ".tag-button"
    ]
  ];
  for (const [breakFragment, missing] of cases) {
    const fixture = fragment();
    breakFragment(fixture);
    assert.throws(
      () => mount(fixture.root, strings),
      (error) =>
        error.message.startsWith("The guide has no ") &&
        error.message.includes(missing),
      missing
    );
    assert.equal(fixture.count(), 0);
    assert.equal(fixture.root.classes.has("enhanced"), false);
  }
});

test("assembly preserves the build stage across a quiz and releases a live drag on cleanup", () => {
  const { root, at, pieces, labels, count } = fragment();
  window.matchMedia = (query) => ({
    matches: query.includes("reduced-motion")
  });
  const cleanup = mount(root, strings);
  assert.equal(root.classes.has("enhanced"), true);
  assert.equal(at(".toc a").attributes.get("aria-current"), "location");
  labels[0].emit("click");
  assert.equal(at("#amount").textContent, "17%");
  at("button#quiz-mode").emit("click");
  assert.equal(at("#amount").textContent, "0%");
  labels[1].emit("click");
  assert.equal(at("#amount").textContent, "25%");
  at("button#back").emit("click");
  assert.equal(at("#amount").textContent, "17%");
  let captured;
  pieces[1].setPointerCapture = (id) => (captured = id);
  pieces[1].hasPointerCapture = (id) => captured === id;
  pieces[1].releasePointerCapture = () => (captured = null);
  pieces[1].emit("pointerdown", { pointerId: 9, isPrimary: true, button: 0 });
  assert.equal(captured, 9);
  cleanup();
  assert.equal(captured, null);
  assert.equal(count(), 0);
});

test("assembly marks the section a contents link opened in a low window", () => {
  const { root } = fragment({ innerHeight: 360, guideTop: "80px" });
  const next = new FakeElement({ hash: "#how" });
  root.found.get(".toc a").push(next);
  root.found.set("#how", [new FakeElement({ top: 110 })]);
  const cleanup = mount(root, strings);
  assert.equal(next.attributes.get("aria-current"), "location");
  assert.equal(
    root.querySelector(".toc a").attributes.has("aria-current"),
    false
  );
  cleanup();
});

test("a step on a phone brings back a diagram whose top is under the site header", () => {
  for (const [top, guideTop, moved] of [
    [40, "80px", true],
    [-9, "80px", true],
    [75, "80px", false],
    [40, "", false],
    [-11, "", true]
  ]) {
    const { root, at } = fragment({ guideTop });
    window.matchMedia = () => ({ matches: true });
    at("#simulator").getBoundingClientRect = () => ({ top, bottom: top + 415 });
    const cleanup = mount(root, strings);
    at("button#advance").emit("click");
    assert.equal(
      at("#simulator").scrolledWith?.block,
      moved ? "start" : undefined,
      `${top} under "${guideTop}"`
    );
    cleanup();
  }
});

test("assembly prevents cancelable touch moves only on the piece being dragged", () => {
  const { root, pieces, count } = fragment();
  window.matchMedia = () => ({ matches: true });
  const [shaft, tray] = pieces;
  shaft.setPointerCapture = () => {};
  shaft.hasPointerCapture = () => false;
  const move = (piece, cancelable = true) => {
    let prevented = false;
    piece.emit("touchmove", {
      cancelable,
      preventDefault: () => (prevented = true)
    });
    return prevented;
  };
  const cleanup = mount(root, strings);
  for (const piece of pieces.slice(0, 6))
    assert.equal(piece.listeners.get("touchmove")?.size, 1);
  const pointer = { pointerId: 7, isPrimary: true, button: 0 };
  for (const end of ["pointercancel", "lostpointercapture", "pointerup"]) {
    assert.equal(move(shaft), false);
    shaft.emit("pointerdown", pointer);
    assert.equal(move(shaft), true);
    assert.equal(move(shaft, false), false);
    assert.equal(move(tray), false);
    shaft.emit(end, pointer);
    assert.equal(move(shaft), false);
  }
  cleanup();
  assert.equal(count(), 0);
  assert.equal(move(shaft), false);
});

test("hiding the page pauses autoplay and cleanup cancels the resumed interval and frame", () => {
  const { root, at, count } = fragment();
  const intervals = new Map();
  const frames = new Map();
  let id = 0;
  window.setInterval = (tick, delay) => {
    intervals.set(++id, { tick, delay });
    return id;
  };
  window.clearInterval = (key) => intervals.delete(key);
  globalThis.requestAnimationFrame = (callback) => {
    frames.set(++id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = (key) => frames.delete(key);
  const cleanup = mount(root, strings);
  try {
    at("button#auto").emit("click");
    assert.equal(at("#amount").textContent, "17%");
    assert.equal(intervals.size, 1);
    const [timer] = intervals.values();
    assert.equal(timer.delay, 1630);
    timer.tick();
    assert.equal(at("#amount").textContent, "33%");
    assert.equal(frames.size, 1);
    document.hidden = true;
    document.emit("visibilitychange");
    assert.equal(intervals.size, 0);
    assert.equal(at("#auto span").textContent, strings.resume);
    document.hidden = false;
    document.emit("visibilitychange");
    assert.equal(intervals.size, 0);
    at("button#auto").emit("click");
    assert.equal(at("#amount").textContent, "50%");
    assert.equal(intervals.size, 1);
    assert.equal(frames.size, 1);
    cleanup();
    assert.equal(frames.size + intervals.size + count(), 0);
  } finally {
    cleanup();
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  }
});
