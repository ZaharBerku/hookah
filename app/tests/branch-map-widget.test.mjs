import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, mock, test } from "node:test";

import { createHookRunner, flush } from "./support/hook-runner.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const LVIV = { key: "lviv-ref", name: "Львів", fromMap: false };
const KYIV = { key: "kyiv-ref", name: "Київ", fromMap: false };

afterEach(() => {
  mock.timers.reset();
  delete globalThis.document;
  delete globalThis.window;
});

const mountMap = (failFirst) => {
  const scripts = [];
  const widgets = [];
  class FakeWidget {
    constructor(config) {
      this.config = config;
      this.calls = [];
      widgets.push(this);
      if (failFirst === "constructor" && widgets.length === 1) config.onError();
    }
    show() {
      this.calls.push("show");
      if (failFirst === "show" && widgets.length === 1) this.config.onError();
    }
    hide() {
      this.calls.push("hide");
    }
    destroy() {
      this.calls.push("destroy");
    }
    updateParams(params) {
      this.calls.push(["update", params.city]);
    }
  }
  globalThis.window = {};
  globalThis.document = {
    createElement: (tag) => ({ tag, remove() {} }),
    head: { appendChild: (script) => scripts.push(script) }
  };
  const runner = createHookRunner();
  const { useBranchMap, BRANCH_MAP_READY_TIMEOUT } = createLoader({
    react: runner.react
  })(resolve(src, "componets/organisms/ContactForm/useBranchMap.ts"));
  const events = [];
  const options = {
    enabled: true,
    city: null,
    onSelect: (division) => events.push(["select", division]),
    onClear: () => events.push(["clear"]),
    onClose: () => events.push(["close"])
  };
  const render = (changes = {}) => {
    Object.assign(options, changes);
    return runner.render(() => useBranchMap({ ...options }));
  };
  const sdkArrives = async () => {
    globalThis.window.NovaPostWidget = { NovaPostWidget: FakeWidget };
    scripts.at(-1).onload();
    await flush();
  };
  return {
    render,
    sdkArrives,
    widgets,
    events,
    scripts,
    unmount: runner.unmount,
    timeout: BRANCH_MAP_READY_TIMEOUT
  };
};

test("the widget opens in its supported language on both storefronts", async () => {
  for (const locale of ["uk", "ru"]) {
    const map = mountMap();
    map.render({ locale }).open();
    await map.sdkArrives();
    map.unmount();
    assert.equal(map.widgets[0].config.locale, "uk");
  }
});

for (const phase of ["show", "constructor"]) {
  test(
    "a synchronous widget error during " + phase + " allows a fresh retry",
    async (t) => {
      const map = mountMap(phase);
      t.after(map.unmount);
      map.render().open();
      await map.sdkArrives();
      assert.equal(map.render().status, "error");
      assert.equal(map.widgets[0].calls.at(-1), "destroy");
      await map.render().open();
      assert.equal(map.render().status, "ready");
      assert.deepEqual(map.widgets[1].calls, ["show"]);
      map.widgets[0].config.onError();
      map.widgets[1].config.onSelect({ name: "Branch 1" });
      assert.deepEqual(map.events, [
        ["close"],
        ["select", { name: "Branch 1" }]
      ]);
    }
  );
}

test("the map opens on the form's city and hands over the picked branch", async () => {
  const map = mountMap();
  map.render({ city: LVIV }).open();
  assert.equal(map.render().status, "loading");
  await map.sdkArrives();
  assert.equal(map.render().status, "ready");
  const [widget] = map.widgets;
  assert.equal(widget.config.city, "Львів");
  assert.equal(widget.config.viewMode, "popup");
  assert.deepEqual(widget.calls, ["show"]);
  widget.config.onSelect({ name: "Branch 1" });
  widget.config.onClose("selected");
  assert.deepEqual(map.events, [["select", { name: "Branch 1" }], ["close"]]);
});

test("a map that never gets ready is closed and can be opened again", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const map = mountMap();
  map.render().open();
  await map.sdkArrives();
  mock.timers.tick(map.timeout - 1);
  assert.equal(map.render().status, "ready");
  mock.timers.tick(1);
  assert.equal(map.render().status, "error");
  assert.deepEqual(map.widgets[0].calls, ["show", "hide", "destroy"]);
  assert.deepEqual(map.events, [["close"]]);
  map.render().open();
  await flush();
  assert.equal(map.widgets.length, 2);
  assert.deepEqual(map.widgets[1].calls, ["show"]);
  assert.equal(map.render().status, "ready");
  map.unmount();
});

test("a map that got ready or was closed by the buyer is left alone", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const map = mountMap();
  map.render().open();
  await map.sdkArrives();
  map.widgets[0].config.onReady();
  mock.timers.tick(map.timeout * 2);
  assert.equal(map.render().status, "ready");
  assert.deepEqual(map.widgets[0].calls, ["show"]);

  const slow = mountMap();
  slow.render().open();
  await slow.sdkArrives();
  slow.widgets[0].config.onClose("manual_close");
  mock.timers.tick(slow.timeout * 2);
  assert.equal(slow.render().status, "ready");
  assert.deepEqual(slow.events, [["close"]]);
});

test("a widget error closes the map and tells the buyer", async () => {
  const map = mountMap();
  map.render().open();
  await map.sdkArrives();
  map.widgets[0].config.onError(new Error("boom"));
  assert.equal(map.render().status, "error");
  assert.deepEqual(map.widgets[0].calls, ["show", "hide", "destroy"]);
});

test("a map still loading when the buyer switches to courier never opens", async () => {
  const map = mountMap();
  map.render().open();
  map.render({ enabled: false });
  await map.sdkArrives();
  assert.equal(map.widgets.length, 0);
  assert.equal(map.render().status, "idle");
  map.render().open();
  await flush();
  assert.equal(map.widgets.length, 0);
});

test("a cancelled map load never opens, and an open map ignores a cancel", async () => {
  const map = mountMap();
  map.render().open();
  assert.equal(map.render().status, "loading");
  map.render().cancel();
  assert.equal(map.render().status, "idle");
  await map.sdkArrives();
  assert.equal(map.widgets.length, 0);
  assert.equal(map.render().status, "idle");

  map.render().open();
  await flush();
  assert.equal(map.widgets.length, 1);
  map.render().cancel();
  assert.equal(map.render().status, "ready");
  assert.deepEqual(map.widgets[0].calls, ["show"]);
  map.unmount();
});

test("a map load the buyer left for courier does not open on its own later", async () => {
  const map = mountMap();
  map.render().open();
  map.render({ enabled: false });
  assert.equal(map.render({ enabled: true }).status, "idle");
  await map.sdkArrives();
  assert.equal(map.widgets.length, 0);
  assert.equal(map.render().status, "idle");
  map.render().open();
  await flush();
  assert.equal(map.widgets.length, 1);
  assert.deepEqual(map.widgets[0].calls, ["show"]);
  map.unmount();
});

test("a map script that never arrives ends in the error, not in endless loading", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const map = mountMap();
  map.render().open();
  assert.equal(map.render().status, "loading");
  mock.timers.tick(map.timeout);
  await flush();
  assert.equal(map.render().status, "error");
  map.render().open();
  assert.equal(map.scripts.length, 2);
  await map.sdkArrives();
  assert.equal(map.render().status, "ready");
  map.unmount();
});

test("switching to courier closes the map and mutes it", async () => {
  const map = mountMap();
  map.render().open();
  await map.sdkArrives();
  const [widget] = map.widgets;
  widget.config.onReady();
  map.render({ enabled: false });
  assert.deepEqual(widget.calls, ["show", "hide"]);
  widget.config.onSelect({ name: "Branch 1" });
  widget.config.onClear();
  assert.deepEqual(map.events, []);
  map.render({ enabled: true }).open();
  assert.deepEqual(widget.calls, ["show", "hide", "show"]);
});

test("the map follows the form to another city and back", async () => {
  const map = mountMap();
  map.render({ city: LVIV }).open();
  await map.sdkArrives();
  const [widget] = map.widgets;
  widget.config.onReady();
  map.render({ city: KYIV });
  map.render({ city: LVIV });
  assert.deepEqual(widget.calls, [
    "show",
    ["update", "Київ"],
    ["update", "Львів"]
  ]);
});

test("a city the map picked itself is not sent back to it", async () => {
  const map = mountMap();
  map.render({ city: KYIV }).open();
  await map.sdkArrives();
  const [widget] = map.widgets;
  widget.config.onReady();
  widget.config.onSelect({ name: "Branch 1" });
  map.render({ city: { ...LVIV, fromMap: true } });
  assert.deepEqual(widget.calls, ["show"]);
  map.render({ city: KYIV });
  map.render({ city: LVIV });
  assert.deepEqual(widget.calls, [
    "show",
    ["update", "Київ"],
    ["update", "Львів"]
  ]);
});

test("leaving the checkout removes the map", async () => {
  const map = mountMap();
  map.render().open();
  await map.sdkArrives();
  map.unmount();
  assert.deepEqual(map.widgets[0].calls, ["show", "hide", "destroy"]);
});

test("a blocked map script shows the error and a retry loads it again", async () => {
  const map = mountMap();
  map.render().open();
  map.scripts[0].onerror();
  await flush();
  assert.equal(map.render().status, "error");
  map.render().open();
  assert.equal(map.scripts.length, 2);
  await map.sdkArrives();
  assert.equal(map.render().status, "ready");
  map.unmount();
});

test("the map window never grows past the visible part of the screen", () => {
  const css = readFileSync(resolve(src, "app/globals.css"), "utf8");
  const [, rule] =
    css.match(/\[data-nova-post-widget-popup\]\s*{([^}]*)}/) ?? [];
  assert.ok(rule, "no rule for the carrier's map window");
  assert.match(rule, /max-height:\s*100%;/);
});

test("a destroyed map cannot edit the next buyer's form", async () => {
  const map = mountMap();
  map.render().open();
  await map.sdkArrives();
  map.unmount();
  map.widgets[0].config.onSelect({ name: "Branch 24" });
  map.widgets[0].config.onClear();
  assert.deepEqual(map.events, []);
});
