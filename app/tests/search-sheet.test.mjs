import assert from "node:assert/strict";
import { test } from "node:test";

import { walk } from "./support/contact-form.mjs";
import { createHookRunner } from "./support/hook-runner.mjs";
import { createLoader, src } from "./support/load-tsx.mjs";

const element = (type, props) => ({ type, props });

const renderSheet = () => {
  const runner = createHookRunner();
  const { SearchSheet } = createLoader({
    react: runner.react,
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
    "@/utils/navigation": { Link: "Link", useRouter: () => ({ push() {} }) },
    "../MainSearch/useProductSearch": {
      useProductSearch: () => ({
        data: [],
        loading: false,
        search() {},
        cancel() {}
      })
    }
  })(`${src}componets/molecules/SearchSheet/index.tsx`);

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

test("the search field takes focus without letting the browser scroll to it", () => {
  const nodes = renderSheet();
  const input = nodes.find((node) => node.type === "input");
  assert.equal(input.props.autoFocus, undefined);

  const calls = [];
  input.props.ref({ focus: (options) => calls.push(options) });
  assert.deepEqual(calls, [{ preventScroll: true }]);
  assert.doesNotThrow(() => input.props.ref(null));
});

test("the search sheet asks to stay above the on-screen keyboard", () => {
  const modal = renderSheet().find((node) => node.type === "Modal");
  assert.equal(modal.props.avoidKeyboard, true);
  assert.match(modal.props.classes.container, /!h-\[var\(--sheet-height\)\]/);
});

const { visibleArea } = createLoader({ react: {} })(
  `${src}hooks/useKeyboardInset.ts`
);

test("the keyboard inset is the part of the layout hidden below the visible area", () => {
  const closed = { layoutHeight: 699, height: 699, offsetTop: 0, scale: 1 };
  assert.deepEqual(visibleArea(closed, true), { inset: 0, height: 699 });

  const open = { ...closed, height: 369 };
  assert.deepEqual(visibleArea(open, true), { inset: 330, height: 369 });
  assert.deepEqual(visibleArea({ ...open, offsetTop: 100 }, true), {
    inset: 230,
    height: 369
  });
  assert.deepEqual(visibleArea({ ...open, offsetTop: 400 }, true), {
    inset: 0,
    height: 369
  });
});

test("a zoomed page or a desktop layout gets no keyboard inset", () => {
  const open = { layoutHeight: 699, height: 369, offsetTop: 0, scale: 1 };
  assert.equal(visibleArea({ ...open, scale: 2 }, true), null);
  assert.equal(visibleArea(open, false), null);
});
