import assert from "node:assert/strict";
import { test } from "node:test";

import { walk } from "./support/contact-form.mjs";
import { createHookRunner } from "./support/hook-runner.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const element = (type, props) => ({ type, props });

const renderSheet = (push = () => {}) => {
  const runner = createHookRunner();
  const { SearchSheet } = createLoader({
    react: { ...runner.react, lazy: () => "LazyCard" },
    "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: "Fragment" },
    "next-intl": { useTranslations: () => (key) => key },
    "@/componets/atoms": { Icon: "Icon", Modal: "Modal" },
    "@/componets/molecules": { Price: "Price" },
    "@/lib/mobileUi": {
      OPEN_SEARCH_EVENT: "store:open-search",
      pushRecentSearch: (list) => list,
      readRecentSearches: () => [],
      writeRecentSearches: () => {}
    },
    "@/lib/storefrontAnalytics": { trackSearch: () => {} },
    "@/utils/navigation": { Link: "Link", useRouter: () => ({ push }) },
    "../MainSearch/useProductSearch": {
      useProductSearch: () => ({
        data: [],
        loading: false,
        search() {},
        cancel() {}
      })
    }
  })(`${src}componets/molecules/SearchSheet/index.tsx`);

  return () => {
    const previous = globalThis.window;
    globalThis.window = { addEventListener() {}, removeEventListener() {} };
    try {
      const nodes = [];
      walk(
        runner.render(() => SearchSheet()),
        (node) => nodes.push(node)
      );
      return nodes;
    } finally {
      globalThis.window = previous;
    }
  };
};

test("the search field takes focus without letting the browser scroll to it", () => {
  const render = renderSheet();
  const input = render().find((node) => node.type === "input");
  assert.equal(input.props.autoFocus, undefined);

  const calls = [];
  input.props.ref({ focus: (options) => calls.push(options) });
  assert.deepEqual(calls, [{ preventScroll: true }]);
  assert.doesNotThrow(() => input.props.ref(null));

  const again = render().find((node) => node.type === "input");
  assert.equal(again.props.ref, input.props.ref);
});

test("the search sheet asks to stay above the on-screen keyboard", () => {
  const modal = renderSheet()().find((node) => node.type === "Modal");
  assert.equal(modal.props.avoidKeyboard, true);
  assert.match(modal.props.classes.wrapper, /h-\[var\(--sheet-height\)\]/);
});

const loadModal = () => {
  const runner = createHookRunner();
  const active = [];
  const { Modal } = createLoader({
    react: runner.react,
    "react/jsx-runtime": { jsx: element, jsxs: element, Fragment: "Fragment" },
    "next-intl": { useTranslations: () => (key) => key },
    "@/componets/atoms": { Icon: "Icon" },
    "@/hooks/useDialogFocus": { useDialogFocus() {} },
    "@/hooks/useSheetDrag": { useSheetDrag() {} },
    "@/hooks/useKeyboardInset": {
      useKeyboardInset: (ref, enabled) => active.push([ref, enabled])
    }
  })(`${src}componets/atoms/Modal/index.tsx`);
  return (props) => {
    const previous = globalThis.document;
    globalThis.document = { body: { style: {} } };
    try {
      const nodes = [];
      walk(
        runner.render(() => Modal({ onClose() {}, children: null, ...props })),
        (node) => nodes.push(node)
      );
      return { nodes, call: active.at(-1) };
    } finally {
      globalThis.document = previous;
    }
  };
};

test("a sheet follows the keyboard only when it is open and asks for it", () => {
  const opted = loadModal()({ open: true, avoidKeyboard: true });
  assert.equal(opted.call[1], true);
  const wrapper = opted.nodes.find((node) => node.props?.ref === opted.call[0]);
  assert.match(
    wrapper.props.className,
    /bottom-\[var\(--keyboard-inset,0px\)\]/
  );
  assert.match(wrapper.props.className, /md:top-\[calc\(.*--visible-height/);
  assert.doesNotMatch(wrapper.props.className, /md:top-1\/2/);

  const plain = loadModal()({ open: true });
  assert.equal(plain.call[1], false);
  const centered = plain.nodes.find(
    (node) => node.props?.ref === plain.call[0]
  );
  assert.match(centered.props.className, /md:top-1\/2/);
  assert.doesNotMatch(centered.props.className, /md:top-\[calc/);
  assert.equal(
    loadModal()({ open: false, avoidKeyboard: true }).call[1],
    false
  );
  assert.equal(
    loadModal()({ open: true, avoidKeyboard: true, sheet: false }).call[1],
    false
  );
});

const mountInset = () => {
  const runner = createHookRunner();
  const { useKeyboardInset } = createLoader({ react: runner.react })(
    `${src}hooks/useKeyboardInset.ts`
  );
  const listeners = new Map();
  const viewport = {
    height: 699,
    offsetTop: 0,
    scale: 1,
    addEventListener: (type, fn) =>
      listeners.set(type, (listeners.get(type) ?? new Set()).add(fn)),
    removeEventListener: (type, fn) => listeners.get(type)?.delete(fn)
  };
  const style = new Map();
  const ref = {
    current: {
      style: {
        setProperty: (name, value) => style.set(name, value),
        removeProperty: (name) => style.delete(name)
      }
    }
  };
  const previous = globalThis.window;
  globalThis.window = { innerHeight: 699, visualViewport: viewport };
  const render = (active) => runner.render(() => useKeyboardInset(ref, active));
  render(true);
  return {
    viewport,
    style,
    render,
    listening: () =>
      [...listeners.values()].reduce((count, set) => count + set.size, 0),
    fire: (type) => listeners.get(type).forEach((fn) => fn()),
    unmount: () => {
      runner.unmount();
      globalThis.window = previous;
    }
  };
};

test("the sheet wrapper gets the keyboard inset as the viewport changes", () => {
  const inset = mountInset();
  assert.deepEqual(Object.fromEntries(inset.style), {
    "--keyboard-inset": "0px",
    "--visible-height": "699px"
  });

  inset.viewport.height = 369;
  inset.fire("resize");
  assert.deepEqual(Object.fromEntries(inset.style), {
    "--keyboard-inset": "330px",
    "--visible-height": "369px"
  });

  inset.viewport.offsetTop = 30;
  inset.fire("scroll");
  assert.equal(inset.style.get("--keyboard-inset"), "300px");

  inset.viewport.scale = 2;
  inset.fire("resize");
  assert.equal(inset.style.size, 0);

  inset.unmount();
});

test("a closed sheet stops following the viewport and a reopened one follows it again", () => {
  const inset = mountInset();
  assert.equal(inset.listening(), 2);

  inset.render(false);
  assert.equal(inset.style.size, 0);
  assert.equal(inset.listening(), 0);

  inset.viewport.height = 369;
  inset.render(true);
  assert.equal(inset.style.get("--keyboard-inset"), "330px");
  assert.equal(inset.listening(), 2);

  inset.unmount();
  assert.equal(inset.style.size, 0);
  assert.equal(inset.listening(), 0);
});

const { visibleArea } = createLoader({ react: {} })(
  `${src}hooks/useKeyboardInset.ts`
);

test("the keyboard inset is the part of the layout hidden below the visible area", () => {
  const closed = { layoutHeight: 699, height: 699, offsetTop: 0, scale: 1 };
  assert.deepEqual(visibleArea(closed), { inset: 0, height: 699 });

  const open = { ...closed, height: 369 };
  assert.deepEqual(visibleArea(open), { inset: 330, height: 369 });
  assert.deepEqual(visibleArea({ ...open, offsetTop: 100 }), {
    inset: 230,
    height: 369
  });
  assert.deepEqual(visibleArea({ ...open, offsetTop: 400 }), {
    inset: 0,
    height: 369
  });
  assert.equal(visibleArea({ ...open, scale: 2 }), null);
});

test("only the secret query submits from the mobile keyboard", () => {
  const paths = [];
  const render = renderSheet((path) => paths.push(path));
  for (const value of ["1000", "0000", "00", "0 00", " 000 "]) {
    render()
      .find((node) => node.type === "input")
      .props.onChange({ target: { value } });
    const nodes = render();
    const card = nodes.find((node) => node.type.name === "SecretArticleLink");
    const secret = card?.type(card.props);
    assert.equal(Boolean(secret), value.trim() === "000");
    if (secret) {
      assert.ok(!nodes.some((node) => node.props.children === "nothingFound"));
      assert.equal(secret.props.href, "/game/assembly");
      assert.equal(secret.props.prefetch, false);
    }
    nodes
      .find((node) => node.type === "form")
      .props.onSubmit({ preventDefault() {} });
  }
  assert.deepEqual(paths, ["/search?search=000"]);
});
