import assert from "node:assert/strict";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

import { createLoader, src } from "./support/load-tsx.mjs";

const {
  LIST_VIEW_SCRIPT,
  LIST_VIEW_KEY,
  LIST_VIEW_EVENT,
  applyListView,
  currentListView,
  isListView
} = createLoader({})(`${src}lib/listView.ts`);

const fakeDom = (stored, { blocked = false } = {}) => {
  const attributes = new Map();
  const data = new Map(stored ? [[LIST_VIEW_KEY, stored]] : []);
  const events = [];
  const fail = () => {
    throw new Error("blocked");
  };
  const localStorage = blocked
    ? { getItem: fail, setItem: fail, removeItem: fail }
    : {
        getItem: (key) => (data.has(key) ? data.get(key) : null),
        setItem: (key, value) => data.set(key, value),
        removeItem: (key) => data.delete(key)
      };
  const documentElement = {
    setAttribute: (name, value) => attributes.set(name, value),
    removeAttribute: (name) => attributes.delete(name),
    getAttribute: (name) => attributes.get(name) ?? null
  };
  return {
    attributes,
    data,
    events,
    window: { localStorage, dispatchEvent: (event) => events.push(event.type) },
    document: { documentElement }
  };
};

const withDom = (dom, run) => {
  const previous = { window: globalThis.window, document: globalThis.document };
  globalThis.window = dom.window;
  globalThis.document = dom.document;
  try {
    return run();
  } finally {
    globalThis.window = previous.window;
    globalThis.document = previous.document;
  }
};

test("the inline script applies a saved large or list view before paint", () => {
  for (const [stored, expected] of [
    ["large", "large"],
    ["list", "list"],
    ["grid", undefined],
    ["<script>", undefined],
    [null, undefined]
  ]) {
    const dom = fakeDom(stored);
    runInNewContext(LIST_VIEW_SCRIPT, {
      localStorage: dom.window.localStorage,
      document: dom.document
    });
    assert.equal(
      dom.attributes.get("data-list-view"),
      expected,
      String(stored)
    );
  }
  const blocked = fakeDom(null, { blocked: true });
  assert.doesNotThrow(() =>
    runInNewContext(LIST_VIEW_SCRIPT, {
      localStorage: blocked.window.localStorage,
      document: blocked.document
    })
  );
});

test("choosing a view updates the page, saves it and notifies listeners", () => {
  const dom = fakeDom(null);
  withDom(dom, () => {
    applyListView("list");
    assert.equal(currentListView(), "list");
    assert.equal(dom.data.get(LIST_VIEW_KEY), "list");
    applyListView("grid");
    assert.equal(currentListView(), "grid");
    assert.equal(dom.data.has(LIST_VIEW_KEY), false);
  });
  assert.deepEqual(dom.events, [LIST_VIEW_EVENT, LIST_VIEW_EVENT]);
});

test("a blocked storage still applies the view for this visit", () => {
  const dom = fakeDom(null, { blocked: true });
  withDom(dom, () => {
    assert.doesNotThrow(() => applyListView("large"));
    assert.equal(currentListView(), "large");
  });
});

test("only known views are accepted", () => {
  assert.equal(isListView("grid"), true);
  assert.equal(isListView("large"), true);
  assert.equal(isListView("list"), true);
  assert.equal(isListView("table"), false);
});
