import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { NextIntlClientProvider } = appRequire("next-intl");

const load = createLoader({});
const { OrderLimitNotice } = load(
  resolve(src, "componets/molecules/OrderLimitNotice/index.tsx")
);
const { formatRetryTime } = load(resolve(src, "lib/retryTime.ts"));

for (const [locale, month] of [
  ["uk", "грудня"],
  ["ru", "декабря"]
]) {
  test(`the ${locale} notice names the time and links to the shop`, () => {
    const messages = JSON.parse(
      readFileSync(resolve(src, `../messages/${locale}.json`), "utf8")
    );
    const now = new Date(2026, 11, 28, 14, 10, 20).getTime();
    const time = formatRetryTime(1500, locale, now);
    assert.match(time, new RegExp(`^28 ${month} .*14:36$`));
    const html = renderToStaticMarkup(
      React.createElement(
        NextIntlClientProvider,
        { locale, messages, timeZone: "Europe/Kyiv" },
        React.createElement(OrderLimitNotice, { time })
      )
    );
    assert.ok(html.includes(time));
    assert.match(
      html,
      /href="https:\/\/www\.instagram\.com\/hookahstore\.ua\/"/
    );
    assert.match(html, /href="tel:\+380636165809"/);
  });
}
