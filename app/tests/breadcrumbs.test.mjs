import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");

for (const locale of ["uk", "ru"]) {
  const messages = JSON.parse(
    readFileSync(resolve(src, "../messages", `${locale}.json`), "utf8")
  );
  const load = createLoader({
    "next-intl/server": {
      getTranslations: async ({ namespace }) =>
        createTranslator({ locale, messages, namespace })
    },
    "@/componets/atoms/Icon": {
      Icon: ({ className }) =>
        React.createElement("svg", { "aria-hidden": "true", className })
    }
  });

  test(`${locale}: catalog trail includes localized category, type and brand`, async () => {
    const { getBreadcrumbProps } = load(
      resolve(src, "utils/seo/breadcrumbs.ts")
    );
    const { Breadcrumb } = load(
      resolve(src, "componets/molecules/Breadcrumb/index.tsx")
    );
    const props = await getBreadcrumbProps(locale, [
      { slug: "accessory" },
      { slug: "kalaudi" },
      { slug: "kaloud", name: "Kaloud" }
    ]);
    const home = `/${locale}`;
    const [category, type] =
      locale === "uk" ? ["Аксесуари", "Калауди"] : ["Аксессуары", "Калауды"];
    const expected = [
      { name: messages.Breadcrumb.home, path: home },
      { name: category, path: `/${locale}/accessory` },
      { name: type, path: `/${locale}/accessory/kalaudi` },
      { name: "Kaloud", path: `/${locale}/accessory/kalaudi/kaloud` }
    ];
    assert.deepEqual(props.items, expected);
    const html = renderToStaticMarkup(React.createElement(Breadcrumb, props));
    const base = (
      process.env.NEXT_PUBLIC_BASE_URL || "https://hookahstore.com.ua"
    ).replace(/\/+$/, "");
    const scripts = [
      ...html.matchAll(
        /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g
      )
    ];
    assert.equal(scripts.length, 1);
    const schema = JSON.parse(scripts[0][1]);
    assert.equal(schema["@type"], "BreadcrumbList");
    assert.deepEqual(
      schema.itemListElement,
      expected.map(({ name, path }, i) => ({
        "@type": "ListItem",
        position: i + 1,
        name,
        item: base + path
      }))
    );
    const nav = html.split("<nav")[1];
    for (const { name, path } of expected.slice(0, -1)) {
      assert.ok(nav.includes(name));
      assert.ok(nav.includes(`href="${path}"`));
    }
    assert.match(nav, /aria-current="page"[^>]*>Kaloud<\/span>/);
    assert.doesNotMatch(nav, /href="[^"]+\/kaloud"/);
    const items = [...nav.matchAll(/<li class="([^"]+)">([\s\S]*?)<\/li>/g)];
    assert.equal(items.length, 4);
    assert.doesNotMatch(items[0][1], /hidden/);
    assert.match(items[1][1], /hidden md:flex/);
    assert.doesNotMatch(items[2][1], /hidden/);
    assert.match(items[2][2], /hidden md:block/);
    assert.match(items[3][1], /hidden md:flex min-w-0/);
    assert.match(items[3][2], /class="p-1 truncate"/);
    assert.match(items[2][1], /flex min-w-0 md:shrink-0/);
    assert.match(items[2][2], /class="p-1 text-inherit truncate/);
    assert.match(nav, /<ol class="[^"]*overflow-hidden"/);
    assert.doesNotMatch(nav, /overflow-x-auto/);
  });

  test(`${locale}: product and checkout trails preserve every ancestor`, async () => {
    const { getBreadcrumbProps } = load(
      resolve(src, "utils/seo/breadcrumbs.ts")
    );
    const { items } = await getBreadcrumbProps(locale, [
      { slug: "hookah" },
      { slug: "yahya", name: "Yahya" },
      { slug: "123-product", name: "Yahya Model 123" }
    ]);
    assert.deepEqual(items.slice(1), [
      { name: messages.Breadcrumb.hookah, path: `/${locale}/hookah` },
      { name: "Yahya", path: `/${locale}/hookah/yahya` },
      { name: "Yahya Model 123", path: `/${locale}/hookah/yahya/123-product` }
    ]);
    const checkout = await getBreadcrumbProps(locale, [
      { slug: "cart" },
      { slug: "checkout" }
    ]);
    assert.deepEqual(checkout.items.slice(1), [
      { name: messages.Breadcrumb.cart, path: `/${locale}/cart` },
      { name: messages.Breadcrumb.checkout, path: `/${locale}/cart/checkout` }
    ]);
  });
}
