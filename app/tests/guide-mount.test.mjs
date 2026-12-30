import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { FakeElement, FakeTarget, installPage } from "./support/fake-dom.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({});
const { defineMount } = load(resolve(src, "guides/mount.ts"));
const { mount: mountPurge } = load(resolve(src, "guides/purge/runtime.ts"));

test("a setup that throws half way leaves no listener and has its cleanups run once", () => {
  const target = new FakeTarget();
  const calls = { heard: 0, cleaned: 0 };
  const failure = new Error("The fragment is broken");
  const mount = defineMount(({ signal, onCleanup }) => {
    target.addEventListener("scroll", () => calls.heard++, { signal });
    onCleanup(() => calls.cleaned++);
    target.addEventListener("resize", () => calls.heard++, { signal });
    throw failure;
  });

  assert.throws(() => mount(new FakeElement(), {}), failure);
  assert.equal(target.count(), 0);
  target.emit("scroll");
  target.emit("resize");
  assert.deepEqual(calls, { heard: 0, cleaned: 1 });
});

test("a mount gives the setup its root and strings and one cleanup that works once", () => {
  const target = new FakeTarget();
  const root = new FakeElement();
  const strings = { label: "text" };
  const calls = { heard: 0, cleaned: [] };
  const mount = defineMount((guide) => {
    assert.equal(guide.root, root);
    assert.equal(guide.strings, strings);
    target.addEventListener("scroll", () => calls.heard++, {
      signal: guide.signal
    });
    guide.onCleanup(() => calls.cleaned.push("first"));
    guide.onCleanup(() => calls.cleaned.push("second"));
  });

  const cleanup = mount(root, strings);
  target.emit("scroll");
  assert.equal(calls.heard, 1);
  cleanup();
  cleanup();
  target.emit("scroll");
  assert.equal(target.count(), 0);
  assert.deepEqual(calls, { heard: 1, cleaned: ["first", "second"] });
});

test("a cleanup registered after the guide has gone runs at once", () => {
  let late;
  const mount = defineMount(({ onCleanup }) => {
    late = onCleanup;
  });
  mount(new FakeElement(), {})();
  let cleaned = 0;
  late(() => cleaned++);
  assert.equal(cleaned, 1);
});

test("two mounts of one runtime do not share their cleanups", () => {
  const cleaned = [];
  const mount = defineMount(({ strings, onCleanup }) => {
    onCleanup(() => cleaned.push(strings));
  });
  const first = mount(new FakeElement(), "first");
  mount(new FakeElement(), "second");
  first();
  assert.deepEqual(cleaned, ["first"]);
});

// A page that scrolls: frames run by hand, and a target lands at once unless the scroll is smooth.
const scrollingPage = ({ smooth = true } = {}) => {
  const view = installPage();
  const frames = new Map();
  let last = 0;
  let clock = 0;
  Object.assign(view, {
    scrollX: 0,
    scrollY: 100,
    performance: { now: () => clock },
    scrollTo: ({ left, top }) =>
      Object.assign(view, { scrollX: left, scrollY: top }),
    requestAnimationFrame: (run) => frames.set(++last, run) && last,
    cancelAnimationFrame: (id) => frames.delete(id)
  });
  const frame = (ms = 16) => {
    clock += ms;
    for (const [id, run] of [...frames]) {
      frames.delete(id);
      run(clock);
    }
  };
  const at = (top) =>
    new FakeElement({
      scrollIntoView(options) {
        this.scrolledWith = options;
        if (!smooth || options.behavior !== "smooth") view.scrollY = top;
      }
    });
  return { view, frame, at, pending: () => frames.size };
};
const SMOOTH = { behavior: "smooth", block: "start" };

const mountedGuide = () => {
  let guide;
  const cleanup = defineMount((given) => {
    guide = given;
  })(new FakeElement(), {});
  return { guide, cleanup };
};

test("a guide scrolls through the helper: at once when asked, in steps when smooth, and leaves nothing", () => {
  const { view, frame, at, pending } = scrollingPage();
  const { guide } = mountedGuide();
  const target = at(1000);

  guide.bringIntoView(target, { behavior: "instant", block: "center" });
  assert.deepEqual(target.scrolledWith, {
    behavior: "instant",
    block: "center"
  });
  assert.equal(view.scrollY, 1000);
  assert.equal(pending() + view.count(), 0);

  view.scrollY = 100;
  guide.bringIntoView(target, SMOOTH);
  assert.equal(target.scrolledWith.block, "start");
  assert.equal(view.scrollY, 100);
  assert.equal(pending(), 1);
  frame();
  const early = view.scrollY;
  assert.ok(early > 100 && early < 1000, String(early));
  frame();
  assert.ok(view.scrollY > early && view.scrollY < 1000);
  frame(2000);
  assert.deepEqual([view.scrollX, view.scrollY], [0, 1000]);
  assert.equal(pending() + view.count(), 0);
});

test("a scroll in flight ends with the guide, and a guide that has gone scrolls nothing", () => {
  const { view, frame, at, pending } = scrollingPage();
  const { guide, cleanup } = mountedGuide();
  const target = at(1000);

  guide.bringIntoView(target, SMOOTH);
  frame();
  const reached = view.scrollY;
  assert.ok(reached > 100 && reached < 1000, String(reached));
  cleanup();
  assert.equal(pending() + view.count(), 0);
  frame();
  assert.equal(view.scrollY, reached);

  target.scrolledWith = null;
  guide.bringIntoView(target, SMOOTH);
  assert.equal(target.scrolledWith, null);
  assert.equal(view.scrollY, reached);
  assert.equal(pending() + view.count(), 0);
});

test("a setup that throws after starting a scroll leaves the page where it was", () => {
  const { view, frame, at, pending } = scrollingPage();
  const failure = new Error("The fragment is broken");
  const mount = defineMount(({ bringIntoView }) => {
    bringIntoView(at(1000), SMOOTH);
    throw failure;
  });

  assert.throws(() => mount(new FakeElement(), {}), failure);
  assert.equal(pending() + view.count(), 0);
  frame();
  assert.equal(view.scrollY, 100);
});

test("a second scroll replaces the one in flight", () => {
  const { view, frame, at, pending } = scrollingPage();
  const { guide } = mountedGuide();

  guide.bringIntoView(at(1000), SMOOTH);
  frame();
  const listeners = view.count();
  guide.bringIntoView(at(400), SMOOTH);
  assert.equal(pending(), 1);
  assert.equal(view.count(), listeners);
  frame(2000);
  assert.equal(view.scrollY, 400);
  assert.equal(pending() + view.count(), 0);
});

test("the reader's own input ends a scroll in flight", () => {
  for (const input of ["wheel", "pointerdown", "keydown"]) {
    const { view, frame, at, pending } = scrollingPage();
    const { guide } = mountedGuide();

    guide.bringIntoView(at(1000), SMOOTH);
    frame();
    const reached = view.scrollY;
    view.emit(input);
    assert.equal(pending() + view.count(), 0, input);
    frame();
    assert.equal(view.scrollY, reached, input);
  }
});

test("a scroll in flight gives way to anything else that moves the page", () => {
  const { view, frame, at, pending } = scrollingPage();
  const { guide } = mountedGuide();

  guide.bringIntoView(at(1000), SMOOTH);
  frame();
  view.scrollY = 3000;
  frame();
  assert.equal(view.scrollY, 3000);
  assert.equal(pending() + view.count(), 0);
});

test("a browser that jumps instead of scrolling smoothly is left alone", () => {
  const { view, at, pending } = scrollingPage({ smooth: false });
  const { guide } = mountedGuide();
  const target = at(1000);

  guide.bringIntoView(target, SMOOTH);
  assert.deepEqual(target.scrolledWith, SMOOTH);
  assert.equal(view.scrollY, 1000);
  assert.equal(pending() + view.count(), 0);
});

const purgeRoot = ({
  sections = ["start", "symptoms"],
  symptoms = 1,
  strays = 0
} = {}) => {
  const byId = new Map();
  const add = (id, props, tag = "") => {
    const element = new FakeElement({ id, ...props });
    byId.set(`${tag}#${id}`, [element]);
    return element;
  };
  const show = (dataset) => new FakeElement({ matches: [".show"], dataset });
  const buttons = Array.from({ length: symptoms }, (_, index) => {
    add(`mode-${index}`, { checked: false }, "input");
    add(`ball-${index}`, { checked: false }, "input");
    return show({ mode: `mode-${index}`, ball: `ball-${index}` });
  });
  const stray = Array.from({ length: strays }, () => show({}));
  const finder = new FakeElement({ found: new Map([[".show", buttons]]) });
  const links = sections.map((id, index) => {
    add(id, { top: index * 1000 });
    return new FakeElement({ hash: `#${id}` });
  });
  add("model");
  const root = new FakeElement({
    found: new Map([
      ...byId,
      [".finder", [finder]],
      [".show", [...buttons, ...stray]],
      [".toc a", links]
    ])
  });
  const at = (id) => (byId.get(`#${id}`) ?? byId.get(`input#${id}`))[0];
  return { root, finder, buttons, links, at };
};

test("the purge runtime marks the section in view, answers a symptom and leaves nothing behind", () => {
  const view = installPage();
  const { root, finder, buttons, links, at } = purgeRoot();
  const cleanup = mountPurge(root, {});

  assert.equal(root.classes.has("enhanced"), true);
  assert.equal(links[0].attributes.get("aria-current"), "location");
  assert.equal(links[1].attributes.has("aria-current"), false);
  at("symptoms").top = 100;
  view.emit("scroll");
  assert.equal(links[0].attributes.has("aria-current"), false);
  assert.equal(links[1].attributes.get("aria-current"), "location");

  finder.emit("click", { target: buttons[0] });
  assert.equal(at("mode-0").checked, true);
  assert.equal(at("ball-0").checked, true);
  assert.equal(at("mode-0").focused, true);
  assert.equal(at("model").scrolledWith.block, "center");

  assert.equal(view.count() + finder.count(), 3);
  cleanup();
  cleanup();
  assert.equal(view.count() + finder.count(), 0);
});

test("a purge fragment without a contents list fails whole: no listener stays to fail later", () => {
  const view = installPage();
  const { root, finder } = purgeRoot({ sections: [] });

  assert.throws(() => mountPurge(root, {}), /\.toc a/);
  assert.equal(view.count() + finder.count(), 0);
  view.emit("scroll");
  view.emit("scroll");
  view.emit("resize");
  assert.equal(root.classes.has("enhanced"), false);
});

test("a purge fragment is checked before the first listener, with the missing part named", () => {
  const view = installPage();
  const orphan = purgeRoot();
  orphan.buttons[0].dataset.ball = "missing";
  assert.throws(() => mountPurge(orphan.root, {}), /#missing/);
  assert.equal(view.count() + orphan.finder.count(), 0);

  const headless = purgeRoot();
  headless.links[1].hash = "#nowhere";
  assert.throws(() => mountPurge(headless.root, {}), /#nowhere/);
  assert.equal(view.count() + headless.finder.count(), 0);

  assert.throws(() => mountPurge(new FakeElement(), {}), /#model/);
  assert.equal(view.count(), 0);
});

test("a purge fragment whose revealed buttons cannot all work fails whole", () => {
  const view = installPage();
  const broken = (change, options) => {
    const fragment = purgeRoot({ symptoms: 2, ...options });
    change(fragment);
    return fragment;
  };
  const cases = [
    [broken(() => {}, { symptoms: 0 }), /no \.finder \.show/],
    [broken(() => {}, { strays: 1 }), /\.show outside \.finder/],
    [broken(({ buttons }) => delete buttons[1].dataset.mode), /data-mode/],
    [broken(({ buttons }) => delete buttons[1].dataset.ball), /data-ball/],
    [broken(({ buttons }) => (buttons[1].dataset.mode = "")), /data-mode/],
    [
      broken(({ buttons }) => (buttons[1].dataset.ball = "nothing")),
      /input#nothing/
    ],
    [
      broken(({ buttons }) => (buttons[1].dataset.mode = "symptoms")),
      /input#symptoms/
    ]
  ];
  for (const [{ root, finder }, message] of cases) {
    assert.throws(() => mountPurge(root, {}), message);
    assert.equal(view.count() + finder.count() + root.count(), 0);
    assert.equal(root.classes.has("enhanced"), false);
  }
});
