import assert from "node:assert/strict";
import { resolve } from "node:path";

import { FakeElement, installPage } from "./support/fake-dom.mjs";
import { guideTest } from "./support/guide-texts.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const { mount } = createLoader({})(resolve(src, "guides/water/runtime.ts"));
const SHOWN = {
  uk: {
    empty: "Колба порожня",
    dry: "Усі отвори над водою",
    exposed: "Частина отворів над водою",
    edge: "Вода на рівні верхнього ряду",
    low: "Малий запас над отворами",
    covered: "Усі отвори під водою",
    high: "Вище орієнтира на схемі",
    dryTube: "Трубка над водою",
    edgeTube: "Вода торкається зрізу",
    lowTube: "Зріз трубки під водою",
    coveredTube: "Трубка занурена на 2,0\u00a0см",
    printAmount: "У кожній посудині по 700 мл"
  },
  ru: {
    empty: "Колба пуста",
    dry: "Все отверстия над водой",
    exposed: "Часть отверстий над водой",
    edge: "Вода на уровне верхнего ряда",
    low: "Мало воды над отверстиями",
    covered: "Все отверстия под водой",
    high: "Выше ориентира на схеме",
    dryTube: "Трубка над водой",
    edgeTube: "Вода касается среза",
    lowTube: "Срез трубки под водой",
    coveredTube: "Трубка погружена на 2,0\u00a0см",
    printAmount: "В каждом сосуде по 700 мл"
  }
};
let fragment;
let shown;
const test = guideTest("water", ({ locale, html }) => {
  fragment = html;
  shown = SHOWN[locale];
});

class Part extends FakeElement {
  children = [];
  captured = new Set();
  style = {
    setProperty(name, value) {
      this[name] = value;
    }
  };
  constructor(props) {
    super();
    Object.assign(this, props);
  }
  getAttribute(name) {
    return this.attributes.get(name) ?? null;
  }
  getBoundingClientRect() {
    return { top: this.top, height: 606 };
  }
  replaceChildren(...children) {
    this.children = children;
  }
  setPointerCapture(id) {
    this.captured.add(id);
  }
  hasPointerCapture(id) {
    return this.captured.has(id);
  }
  releasePointerCapture(id) {
    this.captured.delete(id);
  }
}

const PLAIN = [
  "#vessel",
  "#model",
  "#start",
  "#grip",
  "#water-zone",
  "#water-handle",
  "#diffuser",
  "#water-mask",
  "#water-fill",
  "#water-tint",
  "#surface",
  "#water-back-line",
  "#bubbles",
  "#measure",
  "#ref-dot",
  "#ref-line",
  "#level-line",
  "#bracket",
  "#depth",
  "#diagram-note",
  "#height-value",
  "button#decrease",
  "button#increase",
  "button#reset",
  "#response",
  "#signal",
  "#state",
  "#hint",
  "#airBubble",
  "#check",
  "#info",
  "#level-a",
  "#level-b",
  "#pool-a",
  "#pool-b",
  "#result",
  ".amounts legend",
  "#guide"
];
const PRESET = 'input[name="preset"]';
const AMOUNT = 'input[name="amount"]';
const DIFFUSER = 'input[name="mode"][value="diffuser"]';
const TUBE = 'input[name="mode"][value="plain"]';

const openPage = (page) => {
  const view = installPage(page);
  const frames = new Map();
  let last = 0;
  view.innerWidth = 1440;
  view.requestAnimationFrame = (run) => frames.set(++last, run) && last;
  view.cancelAnimationFrame = (id) => frames.delete(id);
  return { view, frames };
};

const waterRoot = () => {
  const found = new Map(PLAIN.map((selector) => [selector, [new Part()]]));
  const radios = (name, values, checked) =>
    values.map(
      (value) =>
        new Part({ type: "radio", name, value, checked: value === checked })
    );
  found.set("input#level", [
    new Part({ type: "range", min: "0", max: "100", step: "1", value: "60" })
  ]);
  found.set(DIFFUSER, [new Part({ type: "radio", checked: true })]);
  found.set(TUBE, [new Part({ type: "radio", checked: false })]);
  found.set(PRESET, radios("preset", ["40", "60", "80"], "60"));
  found.set(AMOUNT, radios("amount", ["300", "500", "700"], "500"));
  found.set(".demo-link", [
    new Part({ dataset: { level: "40", mode: "diffuser" } })
  ]);
  found.set(".toc a", [
    new Part({ hash: "#start" }),
    new Part({ hash: "#guide" })
  ]);
  found.get("#guide")[0].top = 1000;
  const messages = [
    ...fragment.matchAll(/<span data-id="(\w+)">([^<]*)<\/span>/g)
  ].map(
    ([, id, text]) =>
      new Part({
        attributes: new Map([["data-id", id]]),
        textContent: text.replaceAll("&nbsp;", "\u00a0")
      })
  );
  found.set("template#messages", [
    new Part({ content: { children: messages } })
  ]);
  const root = new Part({
    found,
    ownerDocument: { createElementNS: () => new Part() }
  });
  const at = (selector, index = 0) => found.get(selector)[index];
  const listeners = () =>
    root.count() +
    [...found.values()].flat().reduce((sum, part) => sum + part.count(), 0);
  return { root, found, messages, at, listeners };
};

const pointer = (clientY, props) => ({
  pointerId: 1,
  isPrimary: true,
  button: 0,
  clientY,
  preventDefault() {},
  ...props
});

test("the water runtime starts from the level of the fragment", () => {
  const { view, frames } = openPage();
  const { root, at } = waterRoot();
  mount(root, {})();

  assert.equal(root.classes.has("enhanced"), true);
  assert.equal(at("#height-value").textContent, "6,0\u00a0см");
  assert.equal(at("#depth").textContent, "1,5\u00a0см");
  assert.equal(at("#response").dataset.tone, "good");
  assert.equal(at("#signal").attributes.get("href"), "#check");
  assert.equal(at("#state").textContent, shown.covered);
  assert.equal(at("#level-a").textContent, "6,4\u00a0см");
  assert.equal(at(".toc a").attributes.get("aria-current"), "location");
  assert.equal(at("#bubbles").children.length, 30);
  assert.equal(frames.size, 0);
  assert.equal(view.count(), 0);
});

test("water marks the section a contents link opened in a low window", () => {
  openPage({ innerHeight: 300, guideTop: "80px" });
  const { root, found, at } = waterRoot();
  at("#guide").top = 110;
  mount(root, {})();
  assert.deepEqual(
    found.get(".toc a").map((link) => link.attributes.has("aria-current")),
    [false, true]
  );
});

test("every depth has its own explanation", () => {
  openPage();
  const { root, at } = waterRoot();
  mount(root, {});
  const level = at("input#level");
  const seen = (height, plain) => {
    at(DIFFUSER).checked = !plain;
    at(TUBE).checked = plain;
    level.value = String(height);
    level.emit("input");
    return [at("#state").textContent, at("#response").dataset.tone];
  };

  assert.deepEqual(seen(0, false), [shown.empty, "warn"]);
  assert.deepEqual(seen(32, false), [shown.dry, "warn"]);
  assert.deepEqual(seen(33, false), [shown.exposed, "warn"]);
  assert.equal(at("#depth").textContent, "−1,2\u00a0см");
  assert.deepEqual(seen(45, false), [shown.edge, "warn"]);
  assert.deepEqual(seen(54, false), [shown.low, "neutral"]);
  assert.deepEqual(seen(55, false), [shown.covered, "good"]);
  assert.deepEqual(seen(65, false), [shown.covered, "good"]);
  assert.deepEqual(seen(66, false), [shown.high, "warn"]);
  assert.deepEqual(seen(29, true), [shown.dryTube, "warn"]);
  assert.deepEqual(seen(30, true), [shown.edgeTube, "warn"]);
  assert.deepEqual(seen(49, true), [shown.lowTube, "neutral"]);
  assert.deepEqual(seen(50, true), [shown.coveredTube, "good"]);
  assert.deepEqual(seen(61, true), [shown.high, "warn"]);
});

test("buttons, presets and the link to the diagram set the level", () => {
  const { view } = openPage();
  const { root, at } = waterRoot();
  mount(root, {});
  const level = at("input#level");

  at("button#increase").emit("click");
  assert.equal(level.value, "61");
  assert.equal(at(PRESET, 1).checked, false);
  at("button#decrease").emit("click");
  assert.equal(level.value, "60");
  assert.equal(at(PRESET, 1).checked, true);
  at(PRESET, 2).checked = true;
  at(PRESET, 2).emit("change");
  assert.equal(level.value, "80");
  at("button#reset").emit("click");
  assert.equal(level.value, "60");

  at(".demo-link").emit("click");
  assert.equal(level.value, "40");
  assert.equal(at(DIFFUSER).checked, true);
  assert.equal(level.focused, true);
  assert.equal(at("#start").scrolledWith.block, "center");
  view.innerWidth = 760;
  at(".demo-link").emit("click");
  assert.equal(at("#model").scrolledWith.block, "start");
});

test("the surface follows a drag, and a tap on it switches between two levels", () => {
  openPage();
  const { root, at } = waterRoot();
  mount(root, {});
  const level = at("input#level");
  const grip = at("#grip");
  const zone = at("#water-zone");

  grip.emit("pointerdown", pointer(388));
  grip.emit("pointermove", pointer(386));
  assert.equal(level.value, "60");
  grip.emit("pointermove", pointer(364));
  assert.equal(level.value, "70");
  grip.emit("pointermove", pointer(300, { pointerId: 2 }));
  assert.equal(level.value, "70");
  grip.emit("pointerup", pointer(364));
  assert.equal(level.value, "70");

  grip.emit("pointerdown", pointer(364));
  grip.emit("pointerup", pointer(364));
  assert.equal(level.value, "40");
  zone.emit("pointerdown", pointer(436));
  zone.emit("pointerup", pointer(436));
  assert.equal(level.value, "60");
  zone.emit("pointerdown", pointer(484));
  assert.equal(level.value, "20");
  zone.emit("pointercancel", pointer(484));
  assert.equal(level.value, "20");
  zone.emit("pointerdown", pointer(300, { button: 2 }));
  assert.equal(level.value, "20");
});

test("the amount is compared in both vessels and named in print", () => {
  const { view } = openPage();
  const { root, at } = waterRoot();
  at(".amounts legend").textContent = "legend";
  mount(root, {});
  const dry = at("#result").textContent;

  at(AMOUNT, 1).checked = false;
  at(AMOUNT, 2).checked = true;
  at(AMOUNT, 2).emit("change");
  assert.equal(at("#level-b").textContent, "3,5\u00a0см");
  assert.notEqual(at("#result").textContent, dry);
  view.emit("beforeprint");
  assert.equal(at(".amounts legend").textContent, shown.printAmount);
  view.emit("afterprint");
  assert.equal(at(".amounts legend").textContent, "legend");
});

test("a guide that leaves while water bubbles and a finger drags leaves nothing behind", () => {
  const { view, frames } = openPage();
  const { root, at, listeners } = waterRoot();
  const cleanup = mount(root, {});
  at("button#increase").emit("click");
  assert.equal(frames.size, 1);
  const [[id, run]] = frames;
  frames.delete(id);
  run(performance.now());
  assert.equal(frames.size, 1);
  at("#grip").emit("pointerdown", pointer(388));
  assert.equal(at("#grip").captured.size, 1);
  assert.ok(view.count() + listeners() > 20);

  cleanup();
  cleanup();
  assert.equal(frames.size, 0);
  assert.equal(at("#grip").captured.size, 0);
  assert.equal(view.count() + listeners(), 0);
});

test("a water fragment whose parts cannot all work fails whole", () => {
  const { view, frames } = openPage();
  const required = [...waterRoot().found.keys()];
  const cases = [
    ...required.map((selector) => [
      ({ found }) => found.delete(selector),
      selector
    ]),
    [({ at }) => delete at(".demo-link").dataset.mode, "data-mode"],
    [({ at }) => (at(".demo-link").dataset.mode = "other"), "data-mode"],
    [({ at }) => delete at(".demo-link").dataset.level, "data-level"],
    [({ at }) => (at(".demo-link").dataset.level = "full"), "data-level"],
    ...["", " ", "-1", "40.5", "101", "201", "1e2"].flatMap((level) => [
      [({ at }) => (at(".demo-link").dataset.level = level), "data-level"],
      [({ at }) => (at(PRESET, 1).value = level), "preset"]
    ]),
    [({ at }) => (at("input#level").type = "text"), 'type="range"'],
    [({ at }) => (at("input#level").min = ""), 'min="0"'],
    [({ at }) => (at("input#level").min = "10"), 'min="0"'],
    [({ at }) => (at("input#level").max = "50"), 'max="100"'],
    [({ at }) => (at("input#level").step = "20"), 'step="1"'],
    [({ at }) => (at("input#level").step = "any"), 'step="1"'],
    [({ at }) => (at(DIFFUSER).type = "text"), 'type="radio"'],
    [({ at }) => (at(PRESET, 1).type = "checkbox"), 'type="radio"'],
    [({ at }) => (at(AMOUNT, 1).type = "text"), 'type="radio"'],
    [({ at }) => (at(AMOUNT, 1).value = "much"), "amount"],
    [({ at }) => (at(AMOUNT, 1).value = " "), "amount"],
    [({ at }) => (at(AMOUNT, 1).value = "9".repeat(309)), "amount"],
    [({ at }) => (at(".toc a", 1).hash = ""), "hash"],
    [({ at }) => (at(AMOUNT, 1).checked = false), "amount"],
    [({ at }) => (at(".toc a", 1).hash = "#nowhere"), "#nowhere"],
    [({ messages }) => messages.pop(), "printAmount"]
  ];
  for (const [change, name] of cases) {
    const guide = waterRoot();
    change(guide);
    assert.throws(
      () => mount(guide.root, {}),
      ({ message }) =>
        message.startsWith("The guide has no ") && message.includes(name),
      name
    );
    assert.equal(view.count() + guide.listeners() + frames.size, 0, name);
    assert.equal(guide.root.classes.has("enhanced"), false, name);
  }
});

test("a second mount of the same nodes marks one section only", () => {
  openPage();
  const { root, found, at } = waterRoot();
  mount(root, {})();
  at("#guide").top = 100;
  mount(root, {});
  assert.deepEqual(
    found.get(".toc a").map((link) => link.attributes.has("aria-current")),
    [false, true]
  );
});
