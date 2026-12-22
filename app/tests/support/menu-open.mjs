import { resolve } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { src } from "./load-tsx.mjs";

export const renderMenu = (load, Component) => {
  const { MenuOpenProvider } = load(resolve(src, "hooks/useMenuOpen.ts"));
  return renderToStaticMarkup(
    createElement(MenuOpenProvider, null, createElement(Component))
  );
};
