import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");

for (const locale of ["uk", "ru"]) {
  test(`${locale}: a sold-out card names its state on the overlay`, () => {
    const messages = JSON.parse(
      readFileSync(resolve(src, `../messages/${locale}.json`), "utf8")
    );
    const { DisabledCape } = createLoader({
      "next-intl": {
        useTranslations: (namespace) =>
          createTranslator({ locale, messages, namespace })
      }
    })(resolve(src, "componets/organisms/Card/DisabledCape.tsx"));

    assert.ok(
      renderToStaticMarkup(React.createElement(DisabledCape)).includes(
        messages.Availability.isNotHave
      )
    );
  });
}
