import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { FakeElement, FakeTarget, installPage } from "./support/fake-dom.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const read = (file) => readFileSync(resolve(src, "guides/draw", file), "utf8");
const html = read("uk.html");
const { strings } = JSON.parse(read("uk.json"));
const { mount } = createLoader({})(resolve(src, "guides/draw/runtime.ts"));

const VOID_TAGS = new Set(["br", "input"]);

// A node of the real fragment: enough of a tree for the selectors and properties of the runtime.
class Node extends FakeElement {
  children = [];
  bottom = 10_000;
  text = "";
  properties = new Map();
  passive = new Map();
  style = {
    setProperty: (name, value) => this.properties.set(name, value)
  };
  classList = {
    add: (name) => this.classes.add(name),
    remove: (name) => this.classes.delete(name),
    toggle: (name, on) =>
      on ? this.classes.add(name) : this.classes.delete(name)
  };
  constructor(localName, attributes = {}, parent = null) {
    super({ localName, parent });
    for (const [name, value] of Object.entries(attributes)) {
      this.attributes.set(name, value);
      if (name.startsWith("data-")) this.dataset[name.slice(5)] = value;
    }
    this.id = attributes.id ?? "";
    this.hash = attributes.href ?? "";
    this.value = attributes.value ?? "";
    this.checked = "checked" in attributes;
    this.classes = new Set((attributes.class ?? "").split(/\s+/));
    this.hidden = "hidden" in attributes;
  }
  addEventListener(type, listener, options) {
    this.passive.set(type, options?.passive);
    super.addEventListener(type, listener, options);
  }
  get valueAsNumber() {
    return Number(this.value);
  }
  get textContent() {
    return this.text + this.children.map((child) => child.textContent).join("");
  }
  set textContent(text) {
    this.text = text;
    this.children = [];
  }
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  append(child) {
    child.parent = this;
    this.children.push(child);
  }
  replaceChildren(...children) {
    this.text = "";
    this.children = [];
    children.forEach((child) => this.append(child));
  }
  descendants() {
    return this.children.flatMap((child) => [child, ...child.descendants()]);
  }
  fits(compound) {
    return [
      ...compound.matchAll(/([.#]?)([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g)
    ].every(([, kind, name, attribute, value]) => {
      if (attribute) {
        const actual = this.getAttribute(attribute);
        return value === undefined ? actual !== null : actual === value;
      }
      if (kind === ".") return this.classes.has(name);
      return name === (kind === "#" ? this.id : this.localName);
    });
  }
  within([compound, ...rest]) {
    if (!compound) return true;
    for (let node = this.parent; node; node = node.parent) {
      if (node.fits(compound) && node.within(rest)) return true;
    }
    return false;
  }
  querySelectorAll(selector) {
    const chains = selector
      .split(",")
      .map((part) => part.trim().split(/\s+/).reverse());
    return this.descendants().filter((node) =>
      chains.some(([own, ...outer]) => node.fits(own) && node.within(outer))
    );
  }
  querySelector(selector) {
    return this.querySelectorAll(selector)[0] ?? null;
  }
  getBoundingClientRect() {
    return { top: this.top, bottom: this.bottom, height: 555 };
  }
  click() {
    this.emit("click");
  }
  setPointerCapture(pointer) {
    this.captured = pointer;
  }
  hasPointerCapture(pointer) {
    return this.captured === pointer;
  }
  releasePointerCapture() {
    this.captured = undefined;
  }
}

const parse = (markup) => {
  const root = new Node("div");
  let current = root;
  for (const [, close, name, attributes, empty, text] of markup.matchAll(
    /<(\/?)([a-z][\w-]*)((?:\s+[\w:-]+(?:="[^"]*")?)*)\s*(\/?)>|([^<]+)/gi
  )) {
    if (text) {
      if (text.trim()) current.append(new Text(text));
    } else if (close) {
      assert.equal(name, current.localName);
      current = current.parent;
    } else {
      const pairs = [...attributes.matchAll(/([\w:-]+)(?:="([^"]*)")?/g)];
      const node = new Node(
        name,
        Object.fromEntries(pairs.map(([, key, value = ""]) => [key, value]))
      );
      current.append(node);
      if (!empty && !VOID_TAGS.has(name)) current = node;
    }
  }
  assert.equal(current, root);
  return root;
};
class Text extends Node {
  constructor(text) {
    super("#text");
    this.text = text;
  }
}

const open = (markup = html, { reduced = false, header = "80px" } = {}) => {
  const view = installPage();
  const motion = Object.assign(new FakeTarget(), { matches: reduced });
  view.matchMedia = (query) =>
    query.includes("reduced-motion") ? motion : { matches: false };
  view.getComputedStyle = () => ({
    getPropertyValue: (name) => (name === "--guide-top" ? header : "")
  });
  globalThis.document = {
    createElement: (tag) => new Node(tag)
  };
  const root = parse(markup);
  const at = (selector) => {
    const node = root.querySelector(selector);
    assert.ok(node, selector);
    return node;
  };
  const listeners = () =>
    [view, motion, root, ...root.descendants()].reduce(
      (total, target) => total + target.count(),
      0
    );
  return { root, view, motion, at, listeners };
};
const start = (options) => {
  const page = open(html, options);
  return { ...page, cleanup: mount(page.root, strings) };
};
const texts = (nodes) => nodes.map((node) => node.textContent);

test("the draw runtime starts with the usual draw and leaves nothing behind", () => {
  const { root, view, motion, at, listeners, cleanup } = start();
  assert.equal(root.classes.has("enhanced"), true);
  assert.equal(at("#settings").hidden, false);
  assert.equal(at("#quiz").hidden, true);
  assert.equal(at("#resistance").textContent, strings.resistance[1]);
  assert.equal(at("#report-title").textContent, strings.reports.usual.title);
  assert.deepEqual(
    root.querySelectorAll(".toc a").map((link) => link.getAttribute("href")),
    ["#start", "#check", "#tight", "#leak", "#splashes", "#heat", "#questions"]
  );
  assert.equal(at('.toc a[href="#start"]').getAttribute("aria-current"), null);
  assert.equal(
    at('.toc a[href="#questions"]').getAttribute("aria-current"),
    "location"
  );

  at("#check").top = 5000;
  for (const id of ["tight", "leak", "splashes", "heat", "questions"]) {
    at(`#${id}`).top = 6000;
  }
  view.emit("scroll");
  assert.equal(
    at('.toc a[href="#start"]').getAttribute("aria-current"),
    "location"
  );
  // The line lies at 30% of the window below the header: 80 + 720 * 0.3 = 296.
  for (const [top, marked] of [
    [297, "#start"],
    [296, "#check"]
  ]) {
    at("#check").top = top;
    view.emit("scroll");
    assert.equal(
      at(`.toc a[href="${marked}"]`).getAttribute("aria-current"),
      "location"
    );
  }
  motion.emit("change", { matches: true });
  assert.equal(at("#pause-motion").checked, true);

  at("#handle").emit("pointerdown", {
    isPrimary: true,
    button: 0,
    pointerId: 7,
    preventDefault() {}
  });
  assert.equal(at("#handle").captured, 7);
  assert.ok(listeners() > 0);
  cleanup();
  cleanup();
  assert.equal(at("#handle").captured, undefined);
  assert.equal(listeners(), 0);
});

test("the end of the draw guide marks the last link though its heading is still low", () => {
  const { root, view, at } = start();
  for (const id of ["check", "tight", "leak", "splashes", "heat"]) {
    at(`#${id}`).top = -500;
  }
  at("#questions").top = 400;
  // The original marks it less than 3px before the end, in a window of 800 here.
  for (const [bottom, marked] of [
    [803, "#heat"],
    [802, "#questions"],
    [803, "#heat"],
    [-100, "#questions"]
  ]) {
    root.bottom = bottom;
    view.emit("scroll");
    assert.deepEqual(
      root
        .querySelectorAll(".toc a")
        .filter((link) => link.getAttribute("aria-current") !== null)
        .map((link) => link.getAttribute("href")),
      [marked],
      String(bottom)
    );
  }
});

test("every way through the draw questions ends in a finding with its example", () => {
  const { root, at } = start({ reduced: true });
  assert.equal(at("#pause-motion").checked, true);
  at("#diagnose").click();
  const visited = new Set();
  const title = () => at("#q-body h2").textContent;
  const walk = (depth) => {
    const heading = title();
    const question = Object.values(strings.questions).find(
      (item) => item.title === heading
    );
    if (!question) {
      const finding = Object.values(strings.findings).find(
        (item) => item.title === heading
      );
      assert.deepEqual(
        texts(root.querySelectorAll("#q-body li")),
        finding.checks
      );
      assert.equal(at("#q-number").textContent, strings.quiz.result);
      assert.equal(at("#try-it").hidden, false);
      if (visited.has(heading)) return;
      visited.add(heading);
      at("#try-it").click();
      assert.equal(at("#quiz").hidden, true);
      assert.equal(at("#model").focused, true);
      at("#diagnose").click();
      assert.equal(title(), heading);
      return;
    }
    visited.add(heading);
    assert.equal(
      at("#q-number").textContent,
      strings.quiz.step.replace("{step}", depth)
    );
    assert.equal(at("#q-body p").textContent, question.hint);
    assert.equal(at("#try-it").hidden, true);
    assert.equal(at("#previous").hidden, depth === 1);
    question.answers.forEach((answer, index) => {
      const options = root.querySelectorAll("#choices button");
      assert.deepEqual(texts(options), question.answers);
      options[index].click();
      walk(depth + 1);
      at("#previous").click();
      assert.equal(title(), heading);
    });
  };
  walk(1);
  const reachable = Object.entries(strings.findings)
    .filter(([id]) => id !== "mixed")
    .map(([, { title: text }]) => text);
  const asked = Object.values(strings.questions).map((item) => item.title);
  assert.deepEqual([...visited].sort(), [...asked, ...reachable].sort());
});

test("a changed part shows its state, its resistance and its advice", () => {
  const { at } = start();
  const state = () => ({
    title: at("#report-title").textContent,
    resistance: at("#resistance").textContent
  });
  at('.tag[data-change="hose"]').click();
  assert.deepEqual(state(), {
    title: strings.titles.bend,
    resistance: strings.resistance[4]
  });
  assert.equal(at('#settings input[name="hose"]').checked, true);
  assert.ok(
    at('.tag[data-change="hose"]')
      .getAttribute("aria-label")
      .endsWith(strings.states.hose.on)
  );
  at('[data-part="seal"]').click();
  assert.deepEqual(state(), {
    title: strings.titles.leakAndBend,
    resistance: strings.resistance[2]
  });
  at("#settings").emit("reset", { preventDefault() {} });
  assert.equal(state().title, strings.reports.usual.title);

  at('.example[data-case="mixed"]').click();
  assert.equal(state().title, strings.titles.leakMasksNarrowing);
  assert.equal(at(".lab").scrolledWith.block, "start");

  for (const depth of ["3,5", "5", "0", "1", "2"]) {
    at('.tag[data-change="water"]').click();
    assert.equal(at("#depth").value, strings.depth.replace("{depth}", depth));
  }
});

test("a touch drag of the water level keeps the page still, a touch without a drag does not", () => {
  const { at, cleanup } = start();
  const handle = at("#handle");
  let prevented = 0;
  const event = (props) => ({
    isPrimary: true,
    button: 0,
    pointerId: 3,
    preventDefault() {},
    ...props
  });
  const touchMove = (cancelable = true) =>
    handle.emit("touchmove", {
      cancelable,
      preventDefault: () => prevented++
    });

  touchMove();
  assert.equal(prevented, 0);
  handle.emit("pointerdown", event());
  touchMove();
  touchMove(false);
  assert.equal(prevented, 1);
  handle.emit("pointermove", event({ clientY: 300 }));
  touchMove();
  assert.equal(at("#level").value, "5");
  assert.equal(prevented, 2);
  handle.emit("pointerup", event());
  touchMove();
  assert.equal(prevented, 2);

  at("#diagnose").click();
  handle.emit("pointerdown", event());
  touchMove();
  assert.equal(prevented, 2);
  at("#simulate").click();

  handle.emit("pointerdown", event());
  handle.emit("pointercancel", event());
  touchMove();
  assert.equal(prevented, 2);

  assert.equal(handle.passive.get("touchmove"), false);
  cleanup();
  handle.emit("pointerdown", event());
  touchMove();
  assert.equal(prevented, 2);
  assert.equal(handle.count(), 0);
});

test("a question under the site header is brought back into view", () => {
  const scrolled = (top, header) => {
    const { at } = start({ header });
    at("#diagnose").click();
    at("#control-panel").top = top;
    at("#choices button").click();
    return Boolean(at("#control-panel").scrolledWith);
  };
  assert.equal(scrolled(40, "80px"), true);
  assert.equal(scrolled(100, "80px"), false);
  assert.equal(scrolled(40, ""), false);
  assert.equal(scrolled(700, "80px"), true);
});

const without = (part) => {
  assert.ok(html.includes(part), part);
  return html.replace(part, "");
};
const swapped = (part, other) => {
  assert.ok(html.includes(part), part);
  return html.replace(part, other);
};

test("a draw fragment that lacks a part or has a control that cannot work fails whole", () => {
  const cases = [
    [swapped('id="simulate"', 'id="other"'), /\.modes #simulate$/],
    [swapped('id="airflow"', 'id="other"'), /#airflow$/],
    [swapped('id="handle"', 'id="other"'), /#handle$/],
    [without('id="level"'), /#settings input#level$/],
    [without('value="clog"'), /input\[name="diffuser"\]\[value="clog"\]$/],
    [without('value="shut"'), /input\[name="valve"\]\[value="shut"\]$/],
    [without('role="switch" name="seal"'), /input\[name="seal"\]$/],
    [without('type="reset"'), /button\[type="reset"\]$/],
    [without('id="try-it"'), /#quiz #try-it$/],
    [without('data-change="bowl"'), /\.tag\[data-change="bowl"\]$/],
    [
      swapped(' aria-label="Чаша. Змінити прохідність отворів"', ""),
      /aria-label on the \.tag of bowl$/
    ],
    [
      swapped('data-part="hose"', 'data-part="mouth"'),
      /\.tag for data-part="mouth"$/
    ],
    [html.replaceAll("data-part=", "data-other="), /\[data-part\]$/],
    [html.replaceAll('class="example ', 'class="'), /\.example$/],
    [without(' data-case="hose"'), /example for data-case="undefined"$/],
    [
      swapped('data-case="mixed"', 'data-case="toString"'),
      /example for data-case="toString"$/
    ],
    [
      swapped(
        '<div id="choices">',
        '<div id="choices"><button id="extra">?</button>'
      ),
      /use for its control button#extra$/
    ],
    [swapped('<nav class="toc">', '<nav class="other">'), /\.toc a$/],
    [swapped('<section id="heat">', '<section id="other">'), /#heat$/]
  ];
  for (const [markup, message] of cases) {
    const { root, listeners } = open(markup);
    assert.throws(
      () => mount(root, strings),
      (error) => {
        assert.match(error.message, /^The guide has no /);
        assert.match(error.message, message);
        return true;
      }
    );
    assert.equal(listeners(), 0, String(message));
    assert.equal(root.classes.has("enhanced"), false, String(message));
  }
});
