import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { FakeElement, FakeTarget, installPage } from "./support/fake-dom.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({});
const { defineMount } = load(resolve(src, "guides/mount.ts"));
const { jumpInSteps } = load(resolve(src, "utils/smoothJump.ts"));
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

const PLAIN_CLICK = {
  button: 0,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  shiftKey: false,
  defaultPrevented: false
};

const PAGE_STATE = { router: "what it needs to show this page again" };

// A page whose browser follows a fragment at once, as it does when a script assigns the address:
// the new history entry has no state, and its history event is over before the assignment returns.
const linkedPage = ({
  lands = 1000,
  reduced = false,
  state = PAGE_STATE
} = {}) => {
  const page = scrollingPage();
  const { view } = page;
  const followed = [];
  const replaced = [];
  view.matchMedia = () => ({ matches: reduced });
  view.history = {
    state,
    replaceState(...given) {
      replaced.push(given);
      [this.state] = given;
    }
  };
  view.location = {
    assign(href) {
      followed.push(href);
      view.scrollY = lands;
      view.history.state = null;
      view.emit("popstate");
    }
  };
  const link = new FakeElement({ matches: ['a[href^="#"]'] });
  link.setAttribute("href", "#questions");
  const click = (overrides = {}) => {
    const result = { prevented: false };
    result.end = jumpInSteps({
      ...PLAIN_CLICK,
      target: link,
      ...overrides,
      preventDefault: () => (result.prevented = true)
    });
    return result;
  };
  return { ...page, link, followed, replaced, click };
};

test("a link of a guide is followed by the browser at once and the page gets there in steps", () => {
  const { view, frame, pending, followed, click } = linkedPage();

  assert.equal(click().prevented, true);
  assert.deepEqual(followed, ["#questions"]);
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

test("a click the browser should handle alone is left to it", () => {
  const cases = {
    "a pressed modifier": [{}, { metaKey: true }],
    "another button": [{}, { button: 1 }],
    "a click somebody has handled": [{}, { defaultPrevented: true }],
    "a click outside a link": [{}, { target: new FakeElement() }],
    "a click on something that is not an element": [{}, { target: {} }]
  };
  for (const [name, [options, overrides]] of Object.entries(cases)) {
    const { view, pending, followed, click } = linkedPage(options);
    const { prevented, end } = click(overrides);
    assert.equal(prevented, false, name);
    assert.deepEqual(followed, [], name);
    assert.equal(view.scrollY, 100, name);
    assert.equal(pending() + view.count(), 0, name);
    end();
  }

  const elsewhere = linkedPage();
  elsewhere.link.setAttribute("target", "_blank");
  assert.equal(elsewhere.click().prevented, false);
  assert.deepEqual(elsewhere.followed, []);
});

test("the history entry of a link keeps the state of the entry it was clicked on", () => {
  for (const reduced of [false, true]) {
    const { view, followed, replaced, click } = linkedPage({ reduced });

    assert.equal(click().prevented, true, String(reduced));
    assert.deepEqual(followed, ["#questions"]);
    assert.equal(view.history.state, PAGE_STATE);
    assert.deepEqual(replaced, [[PAGE_STATE, ""]]);
  }
});

test("a link clicked on an entry without a state leaves the new entry without one", () => {
  const { view, followed, replaced, click } = linkedPage({ state: null });

  assert.equal(click().prevented, true);
  assert.deepEqual(followed, ["#questions"]);
  assert.equal(view.history.state, null);
  assert.deepEqual(replaced, []);
});

test("a reader who asked for less motion is taken to a link by the browser alone", () => {
  const { view, pending, followed, click } = linkedPage({ reduced: true });

  const { prevented, end } = click();
  assert.equal(prevented, true);
  assert.deepEqual(followed, ["#questions"]);
  assert.equal(view.scrollY, 1000);
  assert.equal(pending() + view.count(), 0);
  end();
});

test("a click the browser handles alone makes no entry of the guide's own", () => {
  for (const overrides of [{ metaKey: true }, { defaultPrevented: true }]) {
    const { view, replaced, click } = linkedPage({ reduced: true });
    assert.equal(click(overrides).prevented, false);
    assert.deepEqual(replaced, []);
    assert.equal(view.history.state, PAGE_STATE);
  }
});

// The component called by hand, to reach the handler it puts on the root of a guide.
const guideClickHandler = () => {
  const react = {
    useRef: (current) => ({ current }),
    useLayoutEffect: () => {}
  };
  const { GuideRuntime } = createLoader({ react })(
    resolve(src, "componets/organisms/GuideArticle/GuideRuntime.tsx")
  );
  const handlers = [];
  const collect = (node) => {
    if (!node?.props) return;
    if (node.props.onClick) handlers.push(node.props.onClick);
    [node.props.children].flat().forEach(collect);
  };
  collect(GuideRuntime({ id: "purge", html: "", strings: {} }));
  assert.equal(handlers.length, 1);
  return handlers[0];
};

test("a click on a link inside a guide reaches the history through the guide's own handler", () => {
  for (const reduced of [false, true]) {
    const { view, link, followed } = linkedPage({ reduced });
    let prevented = false;
    guideClickHandler()({
      ...PLAIN_CLICK,
      target: link,
      preventDefault: () => (prevented = true)
    });
    assert.equal(prevented, true);
    assert.deepEqual(followed, ["#questions"]);
    assert.equal(view.history.state, PAGE_STATE);
  }
});

test("a link whose target is where the page stands changes the address and moves nothing", () => {
  const { view, pending, followed, click } = linkedPage({ lands: 100 });

  assert.equal(click().prevented, true);
  assert.deepEqual(followed, ["#questions"]);
  assert.equal(view.scrollY, 100);
  assert.equal(pending() + view.count(), 0);
});

test("a link jump in flight is ended by its starter, by the reader and by anything else that moves the page", () => {
  const ends = {
    "its starter": (page, jump) => jump.end(),
    "a wheel": ({ view }) => view.emit("wheel"),
    "a pointer": ({ view }) => view.emit("pointerdown"),
    "a key": ({ view }) => view.emit("keydown")
  };
  for (const [name, stop] of Object.entries(ends)) {
    const page = linkedPage();
    const jump = page.click();
    page.frame();
    const reached = page.view.scrollY;
    stop(page, jump);
    assert.equal(page.pending() + page.view.count(), 0, name);
    page.frame(2000);
    assert.equal(page.view.scrollY, reached, name);
    jump.end();
  }

  const moved = linkedPage();
  moved.click();
  moved.frame();
  moved.view.scrollY = 5000;
  moved.frame();
  assert.equal(moved.view.scrollY, 5000);
  assert.equal(moved.pending() + moved.view.count(), 0);
});

test("a link jump and a scroll of the guide replace each other", () => {
  const first = linkedPage({ lands: 3000 });
  const { guide } = mountedGuide();
  guide.bringIntoView(first.at(1000), SMOOTH);
  first.frame();
  const listeners = first.view.count();
  first.click();
  assert.equal(first.pending(), 1);
  assert.equal(first.view.count(), listeners);
  first.frame(2000);
  assert.equal(first.view.scrollY, 3000);
  assert.equal(first.pending() + first.view.count(), 0);

  const second = linkedPage({ lands: 3000 });
  const other = mountedGuide();
  second.click();
  second.frame();
  other.guide.bringIntoView(second.at(1000), SMOOTH);
  assert.equal(second.pending(), 1);
  assert.equal(second.view.count(), listeners);
  second.frame(2000);
  assert.equal(second.view.scrollY, 1000);
  assert.equal(second.pending() + second.view.count(), 0);
});

// The browser tells the page about a move through history and then puts it where that entry was left.
const goBack = ({ view }, restored = 100) => {
  view.emit("popstate");
  view.scrollY = restored;
};
const MOMENTS = {
  "before the first step": () => {},
  "after a step of 1 px": ({ view, frame }) => {
    frame(8);
    const moved = view.scrollY - 100;
    assert.ok(moved > 0 && moved <= 1, String(moved));
  },
  "mid-way": ({ view, frame }) => {
    frame();
    frame(200);
    assert.ok(view.scrollY > 300 && view.scrollY < 1000, String(view.scrollY));
  }
};

for (const [moment, reach] of Object.entries(MOMENTS)) {
  test(`a move through history ${moment} of a link jump ends it where the browser put the page`, () => {
    const page = linkedPage();
    page.click();
    reach(page);
    goBack(page);
    page.frame();
    page.frame(2000);
    assert.equal(page.view.scrollY, 100);
    assert.equal(page.pending() + page.view.count(), 0);
  });

  test(`a move through history ${moment} of a scroll of the guide ends it where the browser put the page`, () => {
    const page = scrollingPage();
    mountedGuide().guide.bringIntoView(page.at(1000), SMOOTH);
    reach(page);
    goBack(page);
    page.frame();
    page.frame(2000);
    assert.equal(page.view.scrollY, 100);
    assert.equal(page.pending() + page.view.count(), 0);
  });
}

test("a move through history ends a movement at once, before the browser has put the page anywhere", () => {
  const page = linkedPage();
  page.click();
  page.frame();
  const reached = page.view.scrollY;
  page.view.emit("popstate");
  assert.equal(page.pending() + page.view.count(), 0);
  page.frame(2000);
  assert.equal(page.view.scrollY, reached);
});

test("a move through history after a movement has ended finds nothing listening", () => {
  const page = linkedPage();
  page.click();
  page.frame(2000);
  assert.equal(page.view.scrollY, 1000);
  assert.equal(page.pending() + page.view.count(), 0);
  goBack(page);
  page.frame(2000);
  assert.equal(page.view.scrollY, 100);
  assert.equal(page.pending() + page.view.count(), 0);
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

test("purge marks the section a contents link opened in a low window", () => {
  installPage({ innerHeight: 320, guideTop: "80px" });
  const { root, links, at } = purgeRoot();
  at("symptoms").top = 110;
  mountPurge(root, {})();
  assert.deepEqual(
    links.map((link) => link.attributes.has("aria-current")),
    [false, true]
  );
});

test("purge takes the next section 180 px below the site header at most", () => {
  for (const [top, marked] of [
    [260, true],
    [261, false]
  ]) {
    installPage({ innerHeight: 1000, guideTop: "80px" });
    const { root, links, at } = purgeRoot();
    at("symptoms").top = top;
    mountPurge(root, {})();
    assert.equal(links[1].attributes.has("aria-current"), marked, `${top}`);
  }
});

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
