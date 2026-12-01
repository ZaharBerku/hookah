import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);
const translator = (locale, namespace) => (key) => {
  const value = messages[locale][namespace]?.[key];
  assert.equal(typeof value, "string", `${locale} ${namespace}.${key}`);
  return value;
};
const ErrorPage = (props) => props;
const CYRILLIC = /[Ѐ-ӿ]/;

const loadPage = (file, intl) =>
  createLoader({
    "@/componets/pages/ErrorPage": { ErrorPage },
    ...intl
  })(join(src, file)).default;

for (const locale of ["uk", "ru"]) {
  test(`the ${locale} not-found page is in ${locale}`, async () => {
    const NotFound = loadPage("app/[locale]/not-found.tsx", {
      "next-intl/server": {
        getLocale: async () => locale,
        getTranslations: async ({ locale: requested, namespace }) =>
          translator(requested, namespace)
      }
    });
    const { props } = await NotFound();
    assert.deepEqual(props, {
      title: messages[locale].ErrorPage.notFound,
      homeLabel: messages[locale].ErrorPage.home,
      homeHref: `/${locale}`
    });
  });

  test(`the ${locale} error page is in ${locale}`, () => {
    const Error = loadPage("app/[locale]/error.tsx", {
      "next-intl": {
        useLocale: () => locale,
        useTranslations: (namespace) => translator(locale, namespace)
      }
    });
    const { props } = Error();
    assert.equal(props.title, messages[locale].ErrorPage.error);
    assert.equal(props.homeHref, `/${locale}`);
  });
}

test("error and not-found texts differ and are not hardcoded", () => {
  for (const locale of ["uk", "ru"]) {
    const { notFound, error } = messages[locale].ErrorPage;
    assert.notEqual(notFound, error);
  }
  assert.notEqual(
    messages.uk.ErrorPage.notFound,
    messages.ru.ErrorPage.notFound
  );
  for (const file of [
    "componets/pages/ErrorPage.tsx",
    "app/[locale]/not-found.tsx",
    "app/[locale]/error.tsx",
    "componets/molecules/Modals/ModalCompletionOrder/index.tsx"
  ]) {
    assert.doesNotMatch(readFileSync(join(src, file), "utf8"), CYRILLIC, file);
  }
});

test("the order success message is translated and spelled right", () => {
  assert.equal(
    messages.uk.CheckOut.managerContact,
    "Наш менеджер зв'яжеться з Вами."
  );
  assert.equal(
    messages.ru.CheckOut.managerContact,
    "Наш менеджер свяжется с Вами."
  );
  for (const locale of ["uk", "ru"]) {
    for (const key of ["accepted", "managerContact", "backToShopping"]) {
      assert.doesNotMatch(messages[locale].CheckOut[key], /[A-Za-z]/, key);
    }
  }
});
