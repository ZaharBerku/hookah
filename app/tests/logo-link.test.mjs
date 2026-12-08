import assert from "node:assert/strict";
import { join } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { NextIntlClientProvider } = appRequire("next-intl");

const asset = { src: "/logo.svg", width: 10, height: 10 };
const { Logo } = createLoader({
  "@/assets/logo-with-name.svg?url": asset,
  "@/assets/logo-with-name-black.svg?url": asset,
  "@/assets/logo.svg?url": asset
})(join(src, "componets/molecules/Logo/index.tsx"));

const renderLogoHref = (locale, props) => {
  const html = renderToStaticMarkup(
    React.createElement(
      NextIntlClientProvider,
      { locale, messages: {} },
      React.createElement(Logo, props)
    )
  );
  return html.match(/<a\b[^>]*\bhref="([^"]*)"/)[1];
};

for (const locale of ["uk", "ru"]) {
  test(`logo links to the ${locale} home page on ${locale} pages`, () => {
    for (const props of [
      {},
      { type: "LogoWithNameBlackIcon" },
      { type: "LogoIcon", media: "(min-width: 768px)" }
    ]) {
      assert.equal(renderLogoHref(locale, props), `/${locale}`);
    }
  });
}
