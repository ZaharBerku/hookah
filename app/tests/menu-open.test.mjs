import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";

import { createLoader, src } from "./support/load-tsx.mjs";

const { MenuOpenProvider, useCatalogOpen, useSidebarOpen } = createLoader({})(
  resolve(src, "hooks/useMenuOpen.ts")
);

test("menu buttons and panels share state only within a locale layout", async (t) => {
  globalThis.window = { HTMLIFrameElement: class {} };
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const root = createRoot({
    nodeType: 1,
    tagName: "DIV",
    addEventListener() {},
    ownerDocument: { addEventListener() {} }
  });
  t.after(async () => {
    await act(() => root.unmount());
    delete globalThis.window;
    delete globalThis.IS_REACT_ACT_ENVIRONMENT;
  });

  const buttons = {};
  const panels = {};
  const state = (target) => [target.catalog[0], target.sidebar[0]];
  const Consumer = ({ target }) => {
    target.catalog = useCatalogOpen();
    target.sidebar = useSidebarOpen();
    target.first ??= state(target);
    return null;
  };
  let catalogRenders = 0;
  let sidebarRenders = 0;
  const CatalogConsumer = () => {
    useCatalogOpen();
    catalogRenders++;
    return null;
  };
  const SidebarConsumer = () => {
    useSidebarOpen();
    sidebarRenders++;
    return null;
  };
  const mount = (locale, buttons, panels) =>
    act(() =>
      root.render(
        createElement(
          MenuOpenProvider,
          { key: locale },
          createElement(CatalogConsumer),
          createElement(SidebarConsumer),
          createElement(Consumer, { target: buttons }),
          createElement(Consumer, { target: panels })
        )
      )
    );

  await mount("uk", buttons, panels);
  const initialSidebarRenders = sidebarRenders;
  await act(() => buttons.catalog[1](true));
  assert.equal(sidebarRenders, initialSidebarRenders);
  assert.deepEqual(state(panels), [true, false]);
  await act(() => panels.catalog[1](false));
  const previousCatalogRenders = catalogRenders;
  await act(() => buttons.sidebar[1](true));
  assert.equal(catalogRenders, previousCatalogRenders);
  assert.deepEqual(state(panels), [false, true]);
  await act(() => panels.sidebar[1](false));
  assert.deepEqual(state(buttons), [false, false]);

  await act(() => {
    buttons.catalog[1](true);
    buttons.sidebar[1](true);
  });
  assert.deepEqual(state(panels), [true, true]);
  const nextButtons = {};
  const nextPanels = {};
  await mount("ru", nextButtons, nextPanels);
  assert.deepEqual(nextButtons.first, [false, false]);
  assert.deepEqual(nextPanels.first, [false, false]);
});
