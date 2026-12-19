import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");

const LOCALES = ["uk", "ru"];
const TEXT_ONLY = /\/(tobacco|pod)(\/|$)/;
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const passThrough =
  (tag) =>
  ({ children, ...props }) =>
    React.createElement(tag, props, children);
const List = passThrough("ul");
List.Item = passThrough("li");

const loadFor = (locale, captured = []) =>
  createLoader({
    "@/componets/atoms": {
      List,
      Icon: () => null,
      Wrapper: passThrough("div")
    },
    "@/componets/atoms/Icon": { Icon: () => null },
    "@/componets/molecules": { SwitchLanguage: () => null },
    "@/hooks": { useStores: () => ({ banner: { isCloseBanner: true } }) },
    "@/hooks/useDialogFocus": { useDialogFocus: () => {} },
    "@/hooks/useSwipeMenu": { useSwipeMenu: () => {} },
    "@/lib/posthog": {
      capturePostHog: (event, properties) => captured.push([event, properties])
    },
    "@/utils/navigation": {
      Link: ({ children, onClick, ...props }) =>
        React.createElement("a", props, children)
    },
    "mobx-react": { observer: (component) => component },
    "next-intl": {
      useLocale: () => locale,
      useTranslations: (namespace) =>
        createTranslator({ locale, messages: messages[locale], namespace })
    }
  });

const molecule = (load, name) =>
  load(resolve(src, `componets/molecules/${name}/index.tsx`))[name];

const anchors = (html) =>
  [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(
    ([, attributes, inner]) => ({
      href: attributes.match(/href="([^"]*)"/)?.[1],
      current: /aria-current="page"/.test(attributes),
      image: /<img/.test(inner),
      text: inner.replace(/<[^>]+>/g, "").trim()
    })
  );

const images = (html) =>
  [...html.matchAll(/<img\b[^>]*>/g)].map(([tag]) => tag);

for (const locale of LOCALES) {
  const menu = messages[locale].Nav.menu;
  const nameOf = (link) =>
    menu
      .flatMap((section) => [section, ...(section.list ?? [])])
      .find((item) => item.link === link).name;

  test(`${locale}: the home tiles link seven sections with plain anchors`, () => {
    const CategoryTiles = molecule(loadFor(locale), "CategoryTiles");
    const html = renderToStaticMarkup(React.createElement(CategoryTiles));
    const tiles = anchors(html);
    assert.deepEqual(
      tiles.map(({ href }) => href),
      [
        "/hookah",
        "/coal",
        "/accessory/chasha",
        "/accessory/kalaudi",
        "/accessory",
        "/new-products",
        "/bong"
      ]
    );
    assert.deepEqual(
      tiles.map(({ text }) => text),
      [
        nameOf("/hookah"),
        nameOf("/coal"),
        nameOf("/accessory/chasha"),
        nameOf("/accessory/kalaudi"),
        nameOf("/accessory"),
        messages[locale].Nav.catalog.new,
        nameOf("/bong")
      ]
    );
    assert.equal(new Set(tiles.map(({ text }) => text)).size, tiles.length);
    assert.ok(tiles.every(({ image }) => image));
    for (const tag of images(html)) {
      assert.match(tag, /alt=""/);
      assert.match(tag, /loading="lazy"/);
      assert.match(tag, /width="\d+" height="\d+"/);
    }
    assert.match(html, /<h2[^>]*>Каталог<\/h2>/);
    assert.match(
      html,
      new RegExp(
        `<button type="button"[^>]*>${messages[locale].Nav.catalog.all}`
      )
    );
    assert.ok(!tiles.some(({ href }) => TEXT_ONLY.test(href)));
  });

  test(`${locale}: the mobile menu renders its sections and subsections as anchors while closed`, () => {
    const Sidebar = molecule(loadFor(locale), "Sidebar");
    const html = renderToStaticMarkup(React.createElement(Sidebar, {}));
    assert.match(html, /<div id="[^"]+" tabindex="-1" inert=""/);
    const links = anchors(html);
    const hrefs = links.map(({ href }) => href);
    for (const section of menu) {
      assert.ok(hrefs.includes(section.link), section.link);
      for (const item of section.list ?? []) {
        assert.ok(hrefs.includes(item.link), item.link);
      }
    }
    for (const link of [
      "/new-products",
      "/top-products",
      "/discount-products"
    ]) {
      assert.ok(hrefs.includes(link), link);
    }
    assert.deepEqual(
      links.filter(({ image }) => image).map(({ href }) => href),
      [
        "/accessory/chasha",
        "/accessory/kalaudi",
        "/accessory/kolbi",
        "/accessory/shlangi",
        "/hookah",
        "/coal",
        "/accessory",
        "/bong"
      ]
    );
    assert.ok(hrefs.every((href) => !/kyiv|lviv|\?/.test(href)));
    assert.match(
      html,
      new RegExp(`placeholder="${messages[locale].Nav.catalog.search}"`)
    );
    for (const group of Object.values(messages[locale].Nav.catalog.groups)) {
      assert.ok(html.includes(`>${group}</p>`), group);
    }
    assert.doesNotMatch(html, new RegExp(messages[locale].Nav.catalog.all));
  });

  test(`${locale}: the sibling row links the parent and every sibling and marks the current one`, () => {
    const SiblingNav = molecule(loadFor(locale), "SiblingNav");
    const html = renderToStaticMarkup(
      React.createElement(SiblingNav, {
        category: "accessory",
        current: "kolbi"
      })
    );
    const accessories = menu.find(({ link }) => link === "/accessory");
    const chips = anchors(html);
    assert.deepEqual(
      chips.map(({ href }) => href),
      ["/accessory", ...accessories.list.map(({ link }) => link)]
    );
    assert.equal(
      chips[0].text,
      messages[locale].Nav.catalog.siblingAll.accessory
    );
    assert.deepEqual(
      chips.filter(({ current }) => current).map(({ href }) => href),
      ["/accessory/kolbi"]
    );
    assert.equal(images(html).length, 0);

    for (const [category, current] of [
      ["coal", "kokosove"],
      ["bong", "bonhy"],
      ["pod", "kartrydzhi"],
      ["hookah", "karma"]
    ]) {
      const row = anchors(
        renderToStaticMarkup(
          React.createElement(SiblingNav, { category, current })
        )
      );
      assert.equal(row[0].href, `/${category}`, category);
      assert.equal(
        row[0].text,
        messages[locale].Nav.catalog.siblingAll[category]
      );
      assert.equal(row.filter(({ current: on }) => on).length, 1, category);
    }
    assert.equal(
      renderToStaticMarkup(
        React.createElement(SiblingNav, { category: "hookah", current: "kyiv" })
      ),
      ""
    );
  });
}

test("the text-only sections never get an icon, also when the CMS has a logo", () => {
  const { categoryIconSrc } = loadFor("uk")(
    resolve(src, "componets/molecules/CategoryIcon/index.tsx")
  );
  const logos = {
    hookah: "https://cdn.example/hookah.svg",
    tobacco: "https://cdn.example/tobacco.svg",
    pod: "https://cdn.example/pod.svg"
  };
  assert.equal(categoryIconSrc("/hookah", logos), logos.hookah);
  assert.equal(categoryIconSrc("/hookah"), "/icons/categories/hookah.svg");
  assert.equal(categoryIconSrc("/coal", logos), "/icons/categories/coal.svg");
  assert.equal(categoryIconSrc("/new-products"), "/icons/categories/new.svg");
  for (const link of [
    "/tobacco",
    "/tobacco/swipe",
    "/pod",
    "/pod/pod-systemy"
  ]) {
    assert.equal(categoryIconSrc(link, logos), undefined, link);
  }
  assert.equal(categoryIconSrc("/hookah/karma", logos), undefined);
});

test("navigation events carry the block, target and position and never the search text", () => {
  const captured = [];
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  try {
    const {
      trackCatalogMenuOpen,
      trackCatalogMenuSearch,
      trackCategoryNavClick
    } = loadFor("uk", captured)(resolve(src, "lib/storefrontAnalytics.ts"));
    trackCatalogMenuOpen("home_all_catalog");
    trackCategoryNavClick("menu_sub", "/accessory/kolbi", 2, "uk");
    trackCategoryNavClick("home_tiles", "/hookah", 1, "ru");
    trackCatalogMenuSearch(4, 3);
  } finally {
    delete globalThis.window;
  }
  assert.deepEqual(captured, [
    ["catalog_menu_open", { source: "home_all_catalog", device: "mobile" }],
    [
      "category_nav_click",
      {
        block: "menu_sub",
        category: "accessory",
        subcategory: "kolbi",
        position: 2,
        locale: "uk"
      }
    ],
    [
      "category_nav_click",
      {
        block: "home_tiles",
        category: "hookah",
        subcategory: null,
        position: 1,
        locale: "ru"
      }
    ],
    ["catalog_menu_search", { query_length: 4, results_count: 3 }]
  ]);
});

test("the category logo field mirrors the type logo and stays optional", () => {
  const schema = (name) =>
    JSON.parse(
      readFileSync(
        new URL(
          `../../admin/src/api/${name}/content-types/${name}/schema.json`,
          import.meta.url
        )
      )
    ).attributes.logo;
  const { pluginOptions, ...typeLogo } = schema("type");
  assert.deepEqual(schema("category"), typeLogo);
  assert.equal(schema("category").required, false);
});
