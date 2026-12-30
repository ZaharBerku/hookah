import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { FakeElement, FakeTarget, installPage } from "./support/fake-dom.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({});
const { mount } = load(resolve(src, "guides/heat/runtime.ts"));
const strings = {
  counts: ["None", "One", "Two", "Three"],
  open: "Open.",
  closed: "Closed.",
  legend: "Key."
};

function fragment() {
  const view = installPage();
  view.getComputedStyle = () => ({ getPropertyValue: () => "80px" });
  const motion = new FakeTarget();
  view.matchMedia = () => motion;
  const frames = new Set();
  view.requestAnimationFrame = (callback) => {
    frames.add(callback);
    return callback;
  };
  view.cancelAnimationFrame = (callback) => frames.delete(callback);

  const root = new FakeElement({
    ownerDocument: { scrollingElement: { scrollHeight: 3000 } },
    getBoundingClientRect: () => ({ bottom: 3000 })
  });
  const add = (selector, props) => {
    const node = new FakeElement(props);
    root.found.set(selector, [node]);
    return node;
  };
  const lab = add(".lab");
  lab.classList.remove = (name) => lab.classes.delete(name);
  const styles = new Map();
  lab.style = {
    setProperty: (key, value) => styles.set(key, value),
    removeProperty: (key) => styles.delete(key)
  };
  add(".lab #simulator");
  add(".lab #vessel", { getBoundingClientRect: () => ({ width: 640 }) });
  add(".lab fieldset.placement");
  add(".lab input#freeze[type=checkbox]");
  const description = add("#diagram-description");
  add(".lab .response strong", {
    textContent: "Result",
    getClientRects: () => [{}]
  });
  const lid = add(".lab #vessel .lid");
  root.found.set(".lid", [lid]);
  const blocks = ["first", "second", "third"].map((coal) => {
    const block = add(`.lab #vessel .block.${coal}`, { dataset: { coal } });
    block.setPointerCapture = (id) => (block.captured = id);
    block.hasPointerCapture = (id) => block.captured === id;
    block.releasePointerCapture = () => (block.captured = null);
    return block;
  });
  root.found.set(".block", blocks);
  const buttons = ["2 center closed", "0 edge open"].map(
    (preset) => new FakeElement({ dataset: { preset } })
  );
  root.found.set(".show", buttons);
  const link = add(".toc a", { hash: "#start" });
  add("#start");
  const radio = (name, id, value = id) =>
    add(`.lab input#${id}[type=radio][name=${name}][value="${value}"]`, {
      value,
      checked: ["two", "edge", "closed"].includes(id)
    });
  ["none", "one", "two", "three"].forEach((id, i) =>
    radio("count", id, String(i))
  );
  for (const id of ["center", "edge"]) radio("position", id);
  for (const id of ["closed", "open"]) radio("cover", id);
  const targets = new Set([
    view,
    motion,
    root,
    ...[...root.found.values()].flat()
  ]);
  const listeners = () =>
    [...targets].reduce((sum, target) => sum + target.count(), 0);
  return {
    root,
    view,
    lab,
    description,
    blocks,
    buttons,
    link,
    frames,
    styles,
    listeners
  };
}

test("an incomplete heat diagram or contents list fails before enhancement", () => {
  for (const selector of [
    "#diagram-description",
    ".lab .response strong",
    ".toc a",
    "#start",
    ".lab input#freeze[type=checkbox]",
    ".lab #vessel .lid",
    '.lab input#open[type=radio][name=cover][value="open"]',
    '.lab input#center[type=radio][name=position][value="center"]',
    '.lab input#three[type=radio][name=count][value="3"]'
  ]) {
    const { root, listeners } = fragment();
    root.found.delete(selector);
    assert.throws(() => mount(root, strings), {
      message: `The guide has no ${selector}`
    });
    assert.equal(listeners(), 0);
    assert.equal(root.classes.has("enhanced"), false);
  }
});

test("a broken heat preset or drag target leaves no revealed controls or listeners", () => {
  for (const [breakControl, error] of [
    [({ root }) => root.found.delete(".show"), /no \.show/],
    ...[
      undefined,
      "",
      "1 edge",
      "0 center open extra",
      "4 edge open",
      "2 unknown closed",
      "2 edge unknown"
    ].map((preset) => [
      ({ buttons }) => (buttons[1].dataset.preset = preset),
      /data-preset/
    ]),
    [({ blocks }) => delete blocks[2].dataset.coal, /data-coal/],
    [({ blocks }) => (blocks[1].dataset.coal = "first"), /data-coal/],
    [
      ({ root }) => root.found.delete(".lab #vessel .block.second"),
      /\.block.second/
    ],
    [({ blocks }) => blocks.push(new FakeElement()), /\.block/],
    [({ root }) => root.found.get(".lid").push(new FakeElement()), /\.lid/],
    [({ link }) => (link.hash = ""), /href/]
  ]) {
    const page = fragment();
    breakControl(page);
    assert.throws(() => mount(page.root, strings), error);
    assert.equal(page.listeners(), 0);
    assert.equal(page.root.classes.has("enhanced"), false);
  }
});

test("the heat guide measures the reading position below the sticky header", () => {
  const { root, view, link } = fragment();
  const next = new FakeElement({ hash: "#how" });
  root.found.get(".toc a").push(next);
  root.found.set("#how", [new FakeElement({ top: 309 })]);
  view.innerHeight = 900;
  const cleanup = mount(root, strings);
  assert.equal(next.attributes.get("aria-current"), "location");
  assert.equal(link.attributes.has("aria-current"), false);
  cleanup();
});

test("the heat guide marks the last section within two pixels of its own end", () => {
  const { root, view, link, frames } = fragment();
  const last = new FakeElement({ hash: "#questions" });
  root.found.get(".toc a").push(last);
  root.found.set("#questions", [new FakeElement({ top: 350 })]);
  let bottom = view.innerHeight + 3;
  root.getBoundingClientRect = () => ({ bottom });
  const cleanup = mount(root, strings);
  assert.equal(link.attributes.get("aria-current"), "location");
  bottom = view.innerHeight + 2;
  view.emit("scroll");
  for (const callback of frames) callback();
  assert.equal(last.attributes.get("aria-current"), "location");
  assert.equal(link.attributes.has("aria-current"), false);
  cleanup();
});

test("leaving the heat guide releases a moving coal and cancels the pending section update", () => {
  const {
    root,
    view,
    lab,
    description,
    blocks,
    link,
    frames,
    styles,
    listeners
  } = fragment();
  const cleanup = mount(root, strings);
  assert.equal(root.classes.has("enhanced"), true);
  assert.equal(description.textContent, "Two. Closed. Result. Key.");
  assert.equal(link.attributes.get("aria-current"), "location");
  const first = blocks[0];
  first.emit("pointerdown", {
    pointerId: 7,
    button: 0,
    isPrimary: true,
    clientX: 0,
    clientY: 0,
    preventDefault() {}
  });
  first.emit("pointermove", { pointerId: 7, clientX: 87, clientY: 0 });
  assert.equal(first.captured, 7);
  assert.equal(styles.get("--first"), "261px");
  assert.equal(lab.classes.has("dragging"), true);
  view.emit("scroll");
  assert.equal(frames.size, 1);
  cleanup();
  cleanup();
  assert.equal(frames.size, 0);
  assert.equal(first.captured, null);
  assert.equal(lab.classes.has("dragging"), false);
  assert.equal(styles.size, 0);
  assert.equal(listeners(), 0);
});

test("only a captured coal blocks touch scrolling until the drag ends", () => {
  const { root, blocks } = fragment();
  const cleanup = mount(root, strings);
  const [first, second] = blocks;
  const blocked = (block, cancelable = true) => {
    let prevented = false;
    block.emit("touchmove", {
      cancelable,
      preventDefault: () => (prevented = true)
    });
    return prevented;
  };
  assert.equal(first.listeners.get("touchmove")?.size, 1);
  assert.equal(blocked(first), false);
  first.emit("pointerdown", {
    pointerId: 3,
    button: 0,
    isPrimary: true,
    clientX: 10,
    clientY: 20,
    preventDefault() {}
  });
  assert.equal(blocked(first), true);
  assert.equal(blocked(first, false), false);
  assert.equal(blocked(second), false);
  first.emit("pointercancel", { pointerId: 3 });
  assert.equal(blocked(first), false);
  cleanup();
  assert.equal(first.listeners.get("touchmove").size, 0);
});
