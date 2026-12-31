import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createHookRunner } from "./support/hook-runner.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

function mount(t, { header = 80, bottom = 57 } = {}) {
  const runner = createHookRunner();
  const frames = new Map();
  const scrolls = [];
  let next = 0;
  let y = 400;
  const target = {
    tabIndex: 0,
    closest: () => null,
    getBoundingClientRect: () => ({ top: y, bottom: y + 44, height: 44 })
  };
  const page = Object.assign(new EventTarget(), {
    activeElement: null,
    defaultView: {
      innerHeight: 844,
      requestAnimationFrame: (fn) => {
        frames.set(++next, fn);
        return next;
      },
      cancelAnimationFrame: (id) => frames.delete(id),
      scrollBy: (options) => scrolls.push(options)
    },
    querySelector: (selector) => ({
      getBoundingClientRect: () =>
        selector === "[data-store-header]"
          ? { bottom: header }
          : { top: 844 - bottom, height: bottom }
    })
  });
  const section = Object.assign(new EventTarget(), {
    ownerDocument: page,
    contains: (element) => element === target
  });
  const { useTabVisibility } = createLoader({
    react: { ...runner.react, useRef: () => ({ current: section }) }
  })(resolve(src, "hooks/useTabVisibility.ts"));
  runner.render(useTabVisibility);
  t.after(runner.unmount);
  const frame = () => {
    const callbacks = [...frames.values()];
    frames.clear();
    for (const fn of callbacks) fn();
  };
  return {
    page,
    section,
    target,
    frame,
    scrolls,
    unmount: runner.unmount,
    position: (top) => {
      y = top;
    },
    tab(shiftKey = false) {
      const event = Object.assign(new Event("keydown", { cancelable: true }), {
        key: "Tab",
        shiftKey
      });
      page.dispatchEvent(event);
      assert.equal(event.defaultPrevented, false);
      return event;
    },
    focus() {
      page.activeElement = target;
      section.dispatchEvent(new Event("focusin"));
    }
  };
}

for (const reverse of [false, true]) {
  test(`${reverse ? "Shift+Tab" : "Tab"} reveals a field covered only after native scrolling`, (t) => {
    const screen = mount(t, { header: 105, bottom: 77 });
    screen.tab(reverse);
    screen.focus();
    screen.frame();
    assert.deepEqual(screen.scrolls, []);
    const position = reverse ? 31 : 790;
    screen.position(position);
    screen.frame();
    screen.frame();
    assert.equal(screen.scrolls.length, 1);
    const [{ top, behavior }] = screen.scrolls;
    assert.equal(behavior, "instant");
    assert.ok(position - top >= 105);
    assert.ok(position + 44 - top <= 844 - 77);
  });
}

for (const reason of [
  "visible",
  "desktop",
  "pointerdown",
  "touchstart",
  "wheel",
  "validation",
  "dialog",
  "outside",
  "moved",
  "cancelled",
  "unmounted",
  "notice"
]) {
  test(`account and checkout skip keyboard scrolling when ${reason}`, (t) => {
    const screen = mount(t, { bottom: reason === "desktop" ? 0 : 57 });
    if (reason !== "visible") screen.position(795);
    if (reason === "dialog") screen.target.closest = () => ({});
    if (reason === "notice") screen.target.tabIndex = -1;
    if (reason !== "validation") {
      const event = screen.tab();
      if (reason === "cancelled") event.preventDefault();
    }
    if (reason !== "outside") screen.focus();
    screen.frame();
    if (reason === "moved") screen.page.activeElement = {};
    if (reason === "unmounted") screen.unmount();
    if (["pointerdown", "wheel", "touchstart"].includes(reason))
      screen.page.dispatchEvent(new Event(reason));
    screen.frame();
    assert.deepEqual(screen.scrolls, []);
  });
}
