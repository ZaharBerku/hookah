import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { mock, test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { renderMenu } from "./support/menu-open.mjs";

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

const loadFor = (locale, captured = [], clicks = []) =>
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
      Link: ({ children, onClick, ...props }) => {
        clicks.push({ href: props.href, onClick });
        return React.createElement("a", props, children);
      },
      usePathname: () => "/"
    },
    "mobx-react": { observer: (component) => component },
    "next-intl": {
      useLocale: () => locale,
      useTranslations: (namespace) =>
        createTranslator({ locale, messages: messages[locale], namespace })
    }
  });

const molecule = (load, name, component = name) =>
  load(resolve(src, `componets/molecules/${name}/index.tsx`))[component];

const anchors = (html) =>
  [...html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/g)].map(
    ([, attributes, inner]) => ({
      href: attributes.match(/href="([^"]*)"/)?.[1],
      current: /aria-current="page"/.test(attributes),
      image: inner.match(/<img\b[^>]*\bsrc="([^"]+)"/)?.[1],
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

  test(`${locale}: catalog search finds personal mouthpieces by name`, () => {
    const { searchNav } = loadFor(locale)(resolve(src, "lib/catalogNav.ts"));
    const query =
      locale === "uk" ? "персональні мундштуки" : "персональные мундштуки";
    assert.deepEqual(
      searchNav(menu, query).map(({ item }) => item.link),
      ["/accessory/personalni-mundshtuki"]
    );
  });

  test(`${locale}: menu clicks use visible positions and search retains the full parent list`, () => {
    const captured = [];
    const clicks = [];
    const load = loadFor(locale, captured, clicks);
    const { findNavItem, searchNav } = load(resolve(src, "lib/catalogNav.ts"));
    const Menu = molecule(load, "Menu");
    renderToStaticMarkup(React.createElement(Menu));
    const parent = "/accessory/kalaudi";
    const matches = searchNav(menu, nameOf(parent));
    const type = matches.find(({ item }) => item.link === parent).item;
    assert.equal(findNavItem([type], `${parent}/yahya`).name, "Yahya");
    assert.equal(findNavItem([type], `${parent}/mig`).name, "MIG");

    clicks.find(({ href }) => href === `${parent}/hornet`).onClick();
    assert.equal(captured[0][1].position, 1);
  });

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
    const load = loadFor(locale);
    const SidebarPanel = molecule(load, "Sidebar", "SidebarPanel");
    const html = renderMenu(load, SidebarPanel);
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
        "/bong",
        "/tobacco",
        "/pod"
      ]
    );
    for (const [href, file] of [
      ["/tobacco", "mixtures"],
      ["/pod", "pod"]
    ]) {
      const row = links.find((item) => item.href === href);
      assert.equal(row.image, `/icons/categories/${file}.svg`);
      assert.equal(row.text, nameOf(href));
      assert.match(
        readFileSync(new URL(`../public${row.image}`, import.meta.url), "utf8"),
        /<svg\b/
      );
    }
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
      ["pod", "pod-systemy"],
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
      if (category === "pod") {
        assert.match(row[0].text, /под-систем[иы].*картридж[іи]/iu);
      }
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

test("outside the sidebar, mixtures and pods stay text-only even with a CMS logo", () => {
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

test("clicks report the position a link has on screen, also inside accessory groups", () => {
  globalThis.window = { matchMedia: () => ({ matches: false }) };
  try {
    for (const name of ["Sidebar", "Menu"]) {
      const captured = [];
      const clicks = [];
      const load = loadFor("uk", captured, clicks);
      const Component = molecule(
        load,
        name,
        name === "Sidebar" ? "SidebarPanel" : "Menu"
      );
      const html = renderMenu(load, Component);
      const shown = [
        ...new Set(
          anchors(html)
            .map(({ href }) => href)
            .filter((href) => /^\/accessory\/[^/]+$/.test(href))
            .slice(name === "Sidebar" ? 4 : 0)
        )
      ];
      assert.equal(shown[0], "/accessory/chasha", name);
      const seen = new Set();
      for (const { href, onClick } of clicks) {
        if (!shown.includes(href) || !onClick) continue;
        captured.length = 0;
        try {
          onClick({ preventDefault() {} });
        } catch {
          continue;
        }
        const [, event] =
          captured.find(
            ([type, { block }]) =>
              type === "category_nav_click" &&
              (block === "menu_sub" || block === "mega_menu")
          ) ?? [];
        if (!event || seen.has(href)) continue;
        seen.add(href);
        assert.equal(
          event.position,
          shown.indexOf(href) + 1,
          `${name} ${href}`
        );
      }
      assert.equal(seen.size, shown.length, name);
    }
  } finally {
    delete globalThis.window;
  }
});

test("the page wrapper keeps one component, so its children survive a rerender", () => {
  const { Wrapper } = createLoader({})(
    resolve(src, "componets/atoms/Wrapper/index.tsx")
  );
  assert.equal(Wrapper({}).type, Wrapper({}).type);
});

test("the last of an odd number of tiles is full width below the desktop breakpoint", () => {
  const CategoryTiles = molecule(loadFor("uk"), "CategoryTiles");
  const html = renderToStaticMarkup(React.createElement(CategoryTiles));
  const items = [...html.matchAll(/<li class="([^"]*)"/g)].map(
    ([, name]) => name
  );
  assert.equal(items.length, 7);
  assert.deepEqual(
    items.map((name) => name.includes("max-md:col-span-2")),
    [false, false, false, false, false, false, true]
  );
  assert.match(
    html,
    /<ul class="grid grid-cols-2 [^"]*md:grid-cols-4[^"]*xl:grid-cols-7"/
  );
});

test("category logos keep the last good answer and only the first read waits", async () => {
  const row = (name, url) => ({
    attributes: { name, logo: { data: { attributes: { url } } } }
  });
  let answer = async () => ({
    categories: {
      data: [
        row("hookah", "https://cdn.example/h.svg"),
        row("pod", "https://cdn.example/p.svg")
      ]
    }
  });
  let calls = 0;
  const { categoryLogos } = createLoader({
    "@/query/category": { GET_CATEGORY_LOGOS_QUERY: {} },
    "@/lib/server": {
      fetchCatalogData: () => {
        calls++;
        return answer();
      }
    }
  })(resolve(src, "lib/categoryLogos.ts"));
  const minute = 60_000;
  assert.deepEqual(await categoryLogos(minute), {
    hookah: "https://cdn.example/h.svg"
  });
  await categoryLogos(5 * minute);
  assert.equal(calls, 1);
  answer = async () => {
    throw new Error("down");
  };
  assert.deepEqual(await categoryLogos(12 * minute), {
    hookah: "https://cdn.example/h.svg"
  });
  await new Promise((done) => setTimeout(done, 0));
  assert.equal(calls, 2);
  assert.deepEqual(await categoryLogos(13 * minute), {
    hookah: "https://cdn.example/h.svg"
  });
  assert.equal(calls, 2);
});

test("a search picked before the delay is reported once", () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const captured = [];
    const { scheduleSearchReport } = loadFor(
      "uk",
      captured
    )(resolve(src, "componets/molecules/CatalogSearch/index.tsx"));
    const searches = () =>
      captured.filter(([event]) => event === "catalog_menu_search");
    const picked = scheduleSearchReport(4, 3);
    mock.timers.tick(799);
    assert.equal(searches().length, 0);
    picked.flush();
    assert.equal(searches().length, 1);
    picked.flush();
    mock.timers.tick(10);
    assert.equal(searches().length, 1);
    assert.equal(JSON.stringify(searches()).includes('query"'), false);

    scheduleSearchReport(2, 0).cancel();
    mock.timers.tick(1000);
    assert.equal(searches().length, 1);

    scheduleSearchReport(1, 22);
    mock.timers.tick(799);
    assert.equal(searches().length, 1);
    mock.timers.tick(1);
    assert.equal(searches().length, 2);
  } finally {
    mock.timers.reset();
  }
});

test("a hung logo refresh neither blocks the page nor outlives its timeout", async () => {
  let answer = async () => ({ categories: { data: [] } });
  const signals = [];
  const { categoryLogos } = createLoader({
    "@/query/category": { GET_CATEGORY_LOGOS_QUERY: {} },
    "@/lib/server": {
      fetchCatalogData: (_query, _variables, signal) => {
        signals.push(signal);
        return answer();
      }
    }
  })(resolve(src, "lib/categoryLogos.ts"));
  await categoryLogos(0);
  answer = () => new Promise(() => {});
  const timers = [];
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (...args) => {
    const timer = realSetTimeout(...args);
    timers.push(timer);
    return timer;
  };
  try {
    const started = Date.now();
    assert.deepEqual(await categoryLogos(11 * 60_000), {});
    assert.ok(Date.now() - started < 500);
    assert.equal(signals.length, 2);
    assert.equal(timers.length, 1);
    assert.equal(timers[0].hasRef(), false);
  } finally {
    globalThis.setTimeout = realSetTimeout;
    timers.forEach(clearTimeout);
  }
});
