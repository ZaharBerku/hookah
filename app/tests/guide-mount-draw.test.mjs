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
const HTML = "http://www.w3.org/1999/xhtml";
const SVG = "http://www.w3.org/2000/svg";

// A node of the real fragment: enough of a tree for the selectors and properties of the runtime.
class Node extends FakeElement {
  children = [];
  bottom = 10_000;
  text = "";
  properties = new Map();
  passive = new Map();
  captured = new Set();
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
    this.value = attributes.value ?? "";
    this.checked = "checked" in attributes;
    this.classes = new Set((attributes.class ?? "").split(/\s+/));
    this.hidden = "hidden" in attributes;
  }
  addEventListener(type, listener, options) {
    this.passive.set(type, options?.passive);
    super.addEventListener(type, listener, options);
  }
  get namespaceURI() {
    if (this.localName === "svg") return SVG;
    if (!this.parent || this.parent.localName === "foreignObject") return HTML;
    return this.parent.namespaceURI;
  }
  get hash() {
    if (this.namespaceURI === SVG) return undefined;
    const [hash = ""] = this.getAttribute("href")?.match(/#.+$/) ?? [];
    return hash;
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
  get enabled() {
    return (
      this.getAttribute("disabled") === null &&
      (!this.parent ||
        this.parent.localName !== "fieldset" ||
        this.parent.enabled)
    );
  }
  get tree() {
    return this.parent ? this.parent.tree : this;
  }
  get form() {
    const owner = this.getAttribute("form");
    if (owner !== null) return this.tree.querySelector(`form#${owner}`);
    let node = this.parent;
    while (node && node.localName !== "form") node = node.parent;
    return node;
  }
  get labels() {
    return this.tree.querySelectorAll("label").filter((label) => {
      const target = label.getAttribute("for");
      return target === null
        ? label.descendants().includes(this)
        : target === this.id;
    });
  }
  matches(selector) {
    const [, excluded] = selector.match(/^:not\((.*)\)$/) ?? [];
    return excluded ? !this.fits(excluded) : this.fits(selector);
  }
  append(child) {
    child.parent = this;
    this.children.push(child);
  }
  remove() {
    if (!this.parent) return;
    this.parent.children = this.parent.children.filter(
      (child) => child !== this
    );
    this.parent = null;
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
      ...compound.matchAll(/([.#:]?)([\w-]+)|\[([\w-]+)(?:="([^"]*)")?\]/g)
    ].every(([, kind, name, attribute, value]) => {
      if (attribute) {
        const actual = this.getAttribute(attribute);
        return value === undefined ? actual !== null : actual === value;
      }
      if (kind === ".") return this.classes.has(name);
      if (kind === ":") return this[name];
      return name === (kind === "#" ? this.id : this.localName);
    });
  }
  within([compound, ...rest]) {
    if (!compound) return true;
    if (compound === ">") {
      const [parent, ...outer] = rest;
      return Boolean(this.parent?.fits(parent) && this.parent.within(outer));
    }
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
    this.captured.add(pointer);
  }
  hasPointerCapture(pointer) {
    return this.captured.has(pointer);
  }
  releasePointerCapture(pointer) {
    assert.ok(this.captured.delete(pointer), `no capture of ${pointer}`);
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

let registered = 0;
const { addEventListener } = FakeTarget.prototype;
FakeTarget.prototype.addEventListener = function (...args) {
  registered++;
  return addEventListener.apply(this, args);
};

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
  assert.deepEqual([...at("#handle").captured], [7]);
  assert.ok(listeners() > 0);
  cleanup();
  cleanup();
  assert.equal(at("#handle").captured.size, 0);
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

test("two pointers held at once are both released, a finished one is left alone", () => {
  for (const [first, second] of [
    [1, 2],
    [2, 1]
  ]) {
    const hold = () => {
      const { at, cleanup } = start();
      const handle = at("#handle");
      for (const pointerId of [first, second]) {
        handle.emit("pointerdown", {
          isPrimary: true,
          button: 0,
          pointerId,
          preventDefault() {}
        });
      }
      assert.deepEqual([...handle.captured], [first, second]);
      return { handle, cleanup };
    };
    const { handle, cleanup } = hold();
    cleanup();
    assert.deepEqual([...handle.captured], []);

    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
      const { handle: other, cleanup: leave } = hold();
      other.emit(type, { pointerId: second });
      // A capture that outlives its press is not the guide's to release.
      leave();
      assert.deepEqual([...other.captured], [second], type);
    }
  }
});

test("a draw guide left during its questions can be mounted again on the same nodes", () => {
  for (const answers of [0, 1, 3]) {
    const { root, at, cleanup } = start();
    at("#diagnose").click();
    for (let index = 0; index < answers; index++) at("#choices button").click();
    cleanup();
    assert.equal(root.querySelectorAll("#choices button").length, 0);
    at("#level").value = "4.5";
    mount(root, strings)();
    assert.equal(at("#depth").value, strings.depth.replace("{depth}", "4,5"));
  }
});

test("a draw guide mounted again keeps the choices a visitor made", () => {
  const { root, at, cleanup } = start();
  const choose = (name, value) => {
    for (const radio of root.querySelectorAll(`input[name="${name}"]`)) {
      radio.checked = radio.value === value;
    }
  };
  choose("valve", "shut");
  choose("diffuser", "clean");
  cleanup();
  mount(root, strings);
  const label = (part) =>
    at(`.tag[data-change="${part}"]`).getAttribute("aria-label");
  assert.ok(label("valve").endsWith(strings.states.valve.shut));
  assert.ok(label("diffuser").endsWith(strings.states.diffuser.clean));

  choose("valve", null);
  at("#settings").emit("input");
  assert.ok(label("valve").endsWith(strings.states.valve.normal));
});

test("a draw guide takes only its own answers away", () => {
  const foreign = () => new Node("span");
  const early = start();
  const before = foreign();
  early.at("#choices").append(before);
  early.cleanup();
  assert.deepEqual(early.at("#choices").children, [before]);

  const { at, cleanup } = start();
  at("#diagnose").click();
  const after = foreign();
  at("#choices").append(after);
  assert.ok(at("#choices").children.length > 1);
  cleanup();
  assert.deepEqual(at("#choices").children, [after]);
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

const drawing = "#model svg#airflow";
const SHAPES = {
  bowl: "rect",
  valve: "ellipse",
  seal: "rect",
  diffuser: "rect",
  hose: "path"
};
const target = (part) =>
  `${drawing} > g > g.targets > ${SHAPES[part]}[data-part="${part}"]`;

const without = (part) => {
  assert.ok(html.includes(part), part);
  return html.replace(part, "");
};
const swapped = (part, other) => {
  assert.ok(html.includes(part), part);
  return html.replace(part, other);
};

const failsWhole = async (t, cases) => {
  for (const [markup, expected, prepare, title = String(expected)] of cases) {
    await t.test(title, () => {
      const { root, listeners } = open(markup);
      prepare?.(root);
      const before = registered;
      assert.throws(
        () => mount(root, strings),
        (error) => {
          assert.match(error.message, /^The guide has no /);
          if (expected instanceof RegExp) {
            assert.match(error.message, expected);
          } else {
            assert.equal(error.message, `The guide has no ${expected}`);
          }
          return true;
        }
      );
      assert.equal(registered, before);
      assert.equal(listeners(), 0);
      assert.equal(root.classes.has("enhanced"), false);
    });
  }
};

test("a draw fragment that lacks a part or has a control that cannot work fails whole", async (t) => {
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
    [swapped('data-part="hose"', 'data-part="mouth"'), target("hose")],
    [html.replaceAll("data-part=", "data-other="), target("bowl")],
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
  await failsWhole(t, cases);
});

const LEVEL =
  '<input type="range" id="level" min="0" max="5" step="0.5" value="2" aria-describedby="scale-note">';
const level = (part, other) => {
  assert.ok(LEVEL.includes(part), part);
  return swapped(LEVEL, LEVEL.replace(part, other));
};

test("a draw fragment with a field that would show or read a wrong state fails whole", async (t) => {
  const on = "on #settings input";
  await failsWhole(t, [
    [level('type="range"', 'type="text"'), `[type="range"] ${on}#level`],
    [level(' type="range"', ""), `[type="range"] ${on}#level`],
    [level(' min="0"', ""), `[min="0"] ${on}#level`],
    [level('min="0"', 'min="1"'), `[min="0"] ${on}#level`],
    [level(' max="5"', ""), `[max="5"] ${on}#level`],
    [level('max="5"', 'max="2"'), `[max="5"] ${on}#level`],
    [level('max="5"', 'max="8"'), `[max="5"] ${on}#level`],
    [level(' step="0.5"', ""), `[step="0.5"] ${on}#level`],
    [level('step="0.5"', 'step="1"'), `[step="0.5"] ${on}#level`],
    [level(' value="2"', ""), `[value="2"] ${on}#level`],
    [level('value="2"', 'value="99"'), `[value="2"] ${on}#level`],
    [level("<input", "<input disabled"), `:enabled ${on}#level`],
    [
      level("<input", '<input form="unknown"'),
      `form#settings for #settings input#level`
    ],
    [
      swapped(
        'type="radio" name="diffuser" value="clean"',
        'type="checkbox" name="diffuser" value="clean"'
      ),
      `[type="radio"] ${on}[name="diffuser"][value="clean"]`
    ],
    [
      swapped(
        'type="radio" name="valve" value="open"',
        'type="text" name="valve" value="open"'
      ),
      `[type="radio"] ${on}[name="valve"][value="open"]`
    ],
    [
      swapped(
        'name="diffuser" value="off" checked',
        'name="diffuser" value="off"'
      ),
      `[checked] ${on}[name="diffuser"][value="off"]`
    ],
    [
      swapped(
        'name="valve" value="normal" checked',
        'name="valve" value="normal"'
      ),
      `[checked] ${on}[name="valve"][value="normal"]`
    ],
    [
      swapped('name="valve" value="shut"', 'name="valve" value="shut" checked'),
      `:not([checked]) ${on}[name="valve"][value="shut"]`
    ],
    [
      swapped(
        'name="valve" value="shut"',
        'name="valve" value="shut" disabled'
      ),
      `:enabled ${on}[name="valve"][value="shut"]`
    ],
    [
      swapped(
        'name="valve" value="shut"',
        'name="valve" value="shut" form="unknown"'
      ),
      'form#settings for #settings input[name="valve"][value="shut"]'
    ],
    [
      swapped(
        'type="checkbox" role="switch" name="hose"',
        'type="text" role="switch" name="hose"'
      ),
      `[type="checkbox"] ${on}[name="hose"]`
    ],
    [
      swapped(
        'role="switch" name="bowl"',
        'role="switch" name="bowl" form="unknown"'
      ),
      'form#settings for #settings input[name="bowl"]'
    ],
    [
      swapped(
        'type="checkbox" id="pause-motion"',
        'type="radio" id="pause-motion"'
      ),
      '[type="checkbox"] on input#pause-motion'
    ],
    [
      swapped(
        'type="checkbox" id="pause-motion"',
        'type="checkbox" id="pause-motion" disabled'
      ),
      ":enabled on input#pause-motion"
    ]
  ]);
});

test("a draw fragment with a broken binding fails whole", async (t) => {
  const button = 'button[type="button"] on';
  await failsWhole(t, [
    ...Object.keys(SHAPES).map((part) => [
      swapped(` data-part="${part}"`, ""),
      target(part)
    ]),
    [swapped('data-part="hose"', 'data-part="seal"'), target("hose")],
    [
      swapped('<circle class="hose-tag"', '<circle class="seal-tag"'),
      `${drawing} .leaders circle.hose-tag`
    ],
    [
      html.replaceAll('class="bowl-tag"', 'class="other"'),
      `${drawing} .leaders path.bowl-tag`
    ],
    [
      swapped('data-focus="mouth" ', ""),
      `${drawing} g.focus[data-focus="mouth"]`
    ],
    [
      swapped("<i></i></span><strong", "</span><strong"),
      ".bars i for the resistance 5"
    ],
    [
      swapped('<form id="settings"', '<div id="settings"').replace(
        "</form>",
        "</div>"
      ),
      "form#settings"
    ],
    [
      swapped('<button type="reset"', '<button form="unknown" type="reset"'),
      'form#settings for #settings button[type="reset"]'
    ],
    [
      swapped('<button type="reset"', '<button disabled type="reset"'),
      ':enabled on #settings button[type="reset"]'
    ],
    ...["simulate", "diagnose"].flatMap((id) => [
      [
        swapped(`type="button" id="${id}"`, `id="${id}"`),
        `${button} .modes #${id}`
      ],
      [
        swapped(
          `type="button" id="${id}"`,
          `type="button" id="${id}" disabled`
        ),
        `:enabled on .modes #${id}`
      ]
    ]),
    [
      html.replace(
        /<button type="button" id="diagnose"([^]*?)<\/button>/,
        '<span type="button" id="diagnose"$1</span>'
      ),
      `${button} .modes #diagnose`
    ],
    ...["start-over", "previous", "try-it"].map((id) => [
      swapped(`type="button" id="${id}"`, `type="submit" id="${id}"`),
      `${button} #quiz #${id}`
    ]),
    [
      swapped(
        'type="button" data-change="water"',
        'type="submit" data-change="water"'
      ),
      `${button} .tag[data-change="water"]`
    ],
    [
      swapped(
        'type="button" class="example interactive" data-case="hose"',
        'class="example interactive" data-case="hose"'
      ),
      `${button} .example[data-case="hose"]`
    ],
    [
      swapped(
        'type="button" class="example interactive" data-case="hose"',
        'type="button" disabled class="example interactive" data-case="hose"'
      ),
      ':enabled on .example[data-case="hose"]'
    ],
    [
      swapped('<label for="level">', '<label for="unknown">'),
      "label for #settings input#level"
    ],
    [
      swapped(
        '<label><input type="checkbox" role="switch" name="hose">',
        '<label for="unknown"><input type="checkbox" role="switch" name="hose">'
      ),
      'label for #settings input[name="hose"]'
    ],
    [
      swapped('<label class="pause">', '<label for="unknown" class="pause">'),
      "label for input#pause-motion"
    ],
    [
      swapped('<output for="level"', '<output for="unknown"'),
      '#settings output#depth[for="level"]'
    ],
    [
      level(' aria-describedby="scale-note"', ""),
      '[aria-describedby="scale-note"] on #settings input#level'
    ],
    [swapped('id="scale-note"', 'id="other"'), "#settings #scale-note"],
    [
      swapped('id="model" tabindex="-1"', 'id="model"'),
      '#model[tabindex="-1"]'
    ],
    [swapped('<a href="#heat">', "<a>"), 'href="#…" on a .toc a'],
    [swapped('<a href="#heat">', '<a href="#">'), 'href="#…" on a .toc a']
  ]);
});

test("a draw fragment without exactly one selected radio in a group fails whole", async (t) => {
  const select = (name, wanted) => (root) => {
    for (const radio of root.querySelectorAll(`input[name="${name}"]`)) {
      radio.checked = wanted.includes(radio.value);
    }
  };
  await failsWhole(
    t,
    [
      ["valve", []],
      ["valve", ["normal", "shut"]],
      ["diffuser", []],
      ["diffuser", ["clean", "clog"]]
    ].map(([name, wanted]) => [
      html,
      `single :checked on #settings input[name="${name}"]`,
      select(name, wanted)
    ])
  );
});

test("a draw fragment with another element in place of the one it drives fails whole", async (t) => {
  const hose = /<path data-part="hose"[^>]*>/;
  assert.match(html, hose);
  const outside = (markup) =>
    swapped('<div class="finding"', `${markup}<div class="finding"`);
  await failsWhole(t, [
    [outside('<p data-part="hose"></p>').replace(hose, ""), target("hose")],
    [
      html.replace(
        hose,
        '<foreignObject><p data-part="hose"></p></foreignObject>'
      ),
      target("hose")
    ],
    [
      swapped(
        '<desc id="air-desc"',
        '<desc data-part="hose" id="air-desc"'
      ).replace(hose, ""),
      target("hose")
    ],
    [
      outside('<p class="leaders"><i class="seal-tag"></i></p>').replaceAll(
        'class="seal-tag"',
        (match, offset, all) =>
          all.slice(offset - 3, offset) === "<i " ? match : ""
      ),
      `${drawing} .leaders path.seal-tag`
    ],
    [
      swapped('<circle class="seal-tag"', "<circle"),
      `${drawing} .leaders circle.seal-tag`
    ],
    [
      outside('<p id="handle"></p>').replace('<g id="handle"', "<g"),
      `${drawing} #handle`
    ],
    [
      outside('<p id="bubbles"></p>').replace('<g id="bubbles"', "<g"),
      `${drawing} #bubbles`
    ],
    [
      html.replace(
        /<a href="#start">([^]*?)<\/a>/,
        '<svg><a href="#start">$1</a></svg>'
      ),
      ".toc a"
    ],
    [
      swapped('<a href="#heat">', '<a href="/uk/blog#heat">'),
      'href="#…" on a .toc a'
    ],
    [
      swapped(
        /<input type="checkbox" id="pause-motion"[^>]*>/.exec(html)[0],
        '<button type="checkbox" id="pause-motion"></button>'
      ),
      "input#pause-motion"
    ]
  ]);
});

test("a draw fragment with anything marked as a target but not driven fails whole", async (t) => {
  const [hose] = /<path data-part="hose"[^>]*>/.exec(html);
  const [valve] = /<ellipse data-part="valve"[^>]*>/.exec(html);
  const [mouth] = /<g data-focus="mouth" class="focus">/.exec(html);
  const group = /<g( class="targets"[^]*?)<\/g>/;
  assert.match(html, group);
  const bare = hose.replace(' data-part="hose"', "");
  const beside = (markup) =>
    swapped('<g id="handle"', `${markup}<g id="handle"`);
  const inside = (markup) => swapped(hose, `${hose}${markup}`);
  const below = (markup) =>
    swapped('<div class="finding"', `${markup}<div class="finding"`);
  const extra = (node, selector) => `use for its ${node} among ${selector}`;
  const lines = ".leaders path, .leaders circle";
  await failsWhole(t, [
    [
      swapped(
        hose,
        `${bare.replace("/>", ">")}<title data-part="hose">?</title></path>`
      ),
      target("hose")
    ],
    [swapped(hose, `<g data-part="hose">${bare}</g>`), target("hose")],
    [swapped(hose, `<defs>${hose}</defs>`), target("hose")],
    [html.replace(group, "<defs$1</defs>"), target("bowl")],
    [html.replace(group, "<defs><g$1</g></defs>"), target("bowl")],
    [swapped(valve, valve.replace("<ellipse", "<rect")), target("valve")],
    [beside(hose), extra("path", "[data-part]")],
    [inside(hose), extra("path", "[data-part]")],
    [inside('<rect data-part="water"/>'), extra("rect", "[data-part]")],
    [inside('<rect data-part=""/>'), extra("rect", "[data-part]")],
    [below('<p data-part="hose"></p>'), extra("p", "[data-part]")],
    [below('<p data-part="mouth"></p>'), extra("p", "[data-part]")],
    [
      below('<span class="tag" data-change="hose">?</span>'),
      extra("span", ".tag")
    ],
    [
      swapped(
        '<circle class="hose-tag"',
        '<circle class="hose-tag"/><circle class="hose-tag"'
      ),
      extra("circle", lines)
    ],
    [
      swapped(
        '<circle class="hose-tag"',
        '<path class="mouth-tag"/><circle class="hose-tag"'
      ),
      extra("path", lines)
    ],
    [
      swapped(mouth, `<g data-focus="mouth" class="focus"/>${mouth}`),
      extra("g", ".focus")
    ],
    [
      swapped(mouth, `<g data-focus="?" class="focus"/>${mouth}`),
      extra("g", ".focus")
    ],
    [below('<p data-focus="hose" class="focus"></p>'), extra("p", ".focus")],
    [
      swapped(
        mouth,
        `<title data-focus="mouth" class="focus"/>${mouth.replace('data-focus="mouth" class="focus"', "")}`
      ),
      `${drawing} g.focus[data-focus="mouth"]`
    ]
  ]);
});

test("a changed part lights its own name, line, dot and mark and no other", () => {
  const { root, at } = start();
  const lit = (selector) =>
    root
      .querySelectorAll(selector)
      .filter((node) => node.classes.has("lit"))
      .map((node) => node.getAttribute("class").replace(/\s*focus$/, ""));
  at('[data-part="bowl"]').click();
  assert.equal(at('#settings input[name="bowl"]').checked, true);
  assert.deepEqual(lit(".tag"), ["tag bowl-tag"]);
  assert.deepEqual(lit(".leaders path, .leaders circle"), [
    "bowl-tag",
    "bowl-tag"
  ]);
  assert.equal(at('.focus[data-focus="bowl"]').classes.has("lit"), true);
  assert.equal(root.querySelectorAll(".focus.lit").length, 1);
});

test("a draw fragment with one node where it drives two fails whole", async (t) => {
  const leader = (kind, part) =>
    new RegExp(`<${kind} class="${part}-tag"[^>]*>`);
  const shape = /<ellipse data-part="valve"[^>]*>/;
  const name = /<button type="button" data-change="valve"[^>]*>[^<]*<\/button>/;
  const mark = /<g data-focus="valve" class="focus">[^]*?<\/g>/;
  const dropped = (pattern, markup = html) => {
    assert.match(markup, pattern);
    return markup.replace(pattern, "");
  };
  const shared = (kind) =>
    dropped(leader(kind, "valve"), html).replace(
      `<${kind} class="bowl-tag"`,
      `<${kind} class="bowl-tag valve-tag"`
    );
  // No markup gives one node two values of an attribute: there the lookup itself is redirected.
  const answering = (selector, other) => (root) => {
    const ask = root.querySelectorAll.bind(root);
    root.querySelectorAll = (asked) => ask(asked === selector ? other : asked);
  };
  const twice = (node, selector) =>
    `single use for its ${node} among ${selector}`;
  await failsWhole(t, [
    ...["path", "circle"].map((kind) => [
      shared(kind),
      twice(kind, `${drawing} .leaders ${kind}.valve-tag`)
    ]),
    [
      dropped(leader("path", "hose"))
        .replace('<g class="targets"', '<g class="targets leaders"')
        .replace(
          '<path data-part="hose"',
          '<path class="hose-tag" data-part="hose"'
        ),
      twice("path", target("hose"))
    ],
    [
      dropped(shape),
      twice("rect", target("valve")),
      answering(target("valve"), target("bowl"))
    ],
    [
      dropped(name),
      twice("button", '.tag[data-change="valve"]'),
      answering('.tag[data-change="valve"]', '.tag[data-change="bowl"]')
    ],
    [
      dropped(mark),
      twice("g", `${drawing} g.focus[data-focus="valve"]`),
      answering(
        `${drawing} g.focus[data-focus="valve"]`,
        `${drawing} g.focus[data-focus="bowl"]`
      )
    ]
  ]);
});

test("a draw fragment with one element in two roles fails whole", async (t) => {
  const give = (node, attributes) => {
    for (const [name, value] of Object.entries(attributes)) {
      node.attributes.set(name, value);
      if (name === "id") node.id = value;
      if (name === "class") node.classes.add(value);
      if (name.startsWith("data-")) node.dataset[name.slice(5)] = value;
    }
  };
  const one = (root, selector) => {
    const node = root.querySelector(selector);
    assert.ok(node, selector);
    return node;
  };
  // The element at `kept` gets what makes it the other one too; the other one goes, or gives its place.
  const both =
    (kept, attributes, gone, place = false) =>
    (root) => {
      const node = one(root, kept);
      const other = gone && one(root, gone);
      if (place) {
        node.remove();
        const { parent } = other;
        parent.children[parent.children.indexOf(other)] = node;
        node.parent = parent;
        other.parent = null;
      } else other?.remove();
      give(node, attributes);
    };
  const example = { class: "example", "data-case": "hose" };
  const name = '.tag[data-change="bowl"]';
  const twice = (node, selector) =>
    `single use for its ${node} among ${selector}`;
  const pairs = [
    [
      "a name of a part and a mode",
      both(name, { id: "diagnose" }, "#diagnose", true),
      twice("button", name)
    ],
    [
      "a name of a part and a question button",
      both(name, { id: "previous" }, "#previous", true),
      twice("button", name)
    ],
    [
      "a name of a part and an example",
      both(name, example),
      twice("button", ".example")
    ],
    [
      "a mode and an example",
      both("#simulate", example),
      twice("button", ".example")
    ],
    [
      "a question button and an example",
      both("#try-it", example),
      twice("button", ".example")
    ],
    [
      "a switch and the pause",
      both(
        '#settings input[name="hose"]',
        { id: "pause-motion" },
        "#pause-motion"
      ),
      twice("input", "input#pause-motion")
    ],
    [
      "the water marker and a mark",
      both(
        "#handle",
        { class: "focus", "data-focus": "stem" },
        '.focus[data-focus="stem"]'
      ),
      twice("g", `${drawing} g.focus[data-focus="stem"]`)
    ],
    [
      "the air path of the flask and the path around the water",
      both("#chamber", { class: "bypass-water" }),
      twice("path", `${drawing} .bypass-water path`)
    ],
    [
      "the valve ball and a leader dot",
      both(".leaders circle.valve-tag", { class: "valve-ball" }, ".valve-ball"),
      twice("circle", `${drawing} .leaders circle.valve-tag`)
    ],
    [
      "the resistance word and a bar",
      both(".bars i", { id: "resistance" }, "#resistance"),
      twice("i", ".bars i")
    ],
    [
      "the lab and the panel",
      (root) => {
        one(root, ".lab").classes.delete("lab");
        give(one(root, "#control-panel"), { class: "lab" });
      },
      twice("div", "#control-panel")
    ]
  ];
  await failsWhole(
    t,
    pairs.map(([title, prepare, expected]) => [html, expected, prepare, title])
  );
});

test("a contents link may lead to an element the draw guide drives", () => {
  const { root, at } = open(
    swapped('<a href="#heat">', '<a href="#control-panel">')
  );
  mount(root, strings);
  assert.equal(root.classes.has("enhanced"), true);
  assert.ok(at('.toc a[href="#control-panel"]'));
});
