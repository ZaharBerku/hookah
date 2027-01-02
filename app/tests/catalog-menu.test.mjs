import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { renderMenu } from "./support/menu-open.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { NextIntlClientProvider } = appRequire("next-intl");
const { parse } = appRequire("next/dist/compiled/node-html-parser");

const nav = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../messages/uk.json", import.meta.url)),
    "utf8"
  )
).Nav.menu;
const allLinks = (menu) =>
  menu.flatMap(({ link, list }) => [link, ...allLinks(list ?? [])]);

const MENU_CHILD_LIMIT = 4;
const COLLECTION_LINKS = [
  "/new-products",
  "/top-products",
  "/discount-products"
];
const QUICK_LINKS = [
  "/accessory/chasha",
  "/accessory/kalaudi",
  "/accessory/kolbi",
  "/accessory/shlangi"
];
const TEXT_ONLY = ["/tobacco", "/pod"];
const menuLinks = new Set([
  ...COLLECTION_LINKS,
  "/accessory/chasha/elektronni",
  "/accessory/chasha/hlyniani",
  "/accessory/chasha/sylikonovi",
  "/accessory/kalaudi/hornet",
  "/accessory/kalaudi/kaloud",
  "/accessory/kalaudi/ocean-hookah",
  "/accessory/kolbi/pid-rizbu-ta-klik",
  "/accessory/kolbi/pid-ushchilnyuvach",
  "/accessory/koshyky-dlia-vuhillia/mya",
  "/accessory/mundshtuki/hornet",
  "/accessory/mundshtuki/karma",
  "/accessory/mundshtuki/z-oholodzhuvachem",
  "/accessory/personalni-mundshtuki/embery",
  "/accessory/shhipczi/gorilla",
  "/accessory/shlangi/yahya",
  "/accessory/shlangi/z-oholodzhuvachem",
  "/accessory/shyla-dlia-kalianu/gramm",
  "/accessory/tarilki/yahya",
  "/accessory/ushhilnyuvachi/kaya",
  "/accessory/ushhilnyuvachi/yahya",
  "/bong/trubky/derevyani",
  "/bong/trubky/sklyani",
  "/coal/gorihove/mind",
  "/coal/kokosove/coaleco",
  "/coal/kokosove/yahya"
]);
for (const category of nav) {
  menuLinks.add(category.link);
  for (const type of category.list ?? []) {
    menuLinks.add(type.link);
  }
}

const passThrough = (tag, omit = []) =>
  function Element({ children, ...props }) {
    for (const key of omit) delete props[key];
    return React.createElement(tag, props, children);
  };
const List = passThrough("ul");
List.Item = passThrough("li");
const stubs = {
  "@/componets/atoms": {
    List,
    Icon: () => null,
    Button: passThrough("button", ["onClick", "color"])
  },
  "next-intl": {
    useLocale: () => "uk",
    useTranslations: () =>
      Object.assign((key) => (key === "Nav.menuAll" ? "Усі товари" : key), {
        raw: () => nav
      })
  },
  "@/utils/navigation": {
    Link: passThrough("a", ["prefetch"]),
    usePathname: () => "/uk"
  },
  "@/hooks": { useMediaQuery: () => false }
};
const load = createLoader(stubs);
const {
  Menu,
  panelLayout,
  panelRoom,
  panelTypes,
  firstTapOpens,
  childClassName,
  popularFor
} = load(resolve(src, "componets/molecules/Menu/index.tsx"));
stubs["@/componets/molecules"] = { Menu };

const hrefs = (html) =>
  [...html.matchAll(/<a [^>]*?href="([^"]+)"/g)].map((m) => m[1]);

const sorted = (links) => [...new Set(links)].sort();

const { Link } = createLoader({})(resolve(src, "utils/navigation/index.ts"));
const { Menu: LocalizedMenu } = createLoader({
  "@/componets/atoms": stubs["@/componets/atoms"],
  "@/utils/navigation": { Link, usePathname: () => "/" }
})(resolve(src, "componets/molecules/Menu/index.tsx"));

const renderLocalizedMenu = (locale, messages, compact = false) =>
  renderToStaticMarkup(
    React.createElement(
      NextIntlClientProvider,
      { locale, messages, timeZone: "Europe/Kyiv" },
      React.createElement(LocalizedMenu, { compact })
    )
  );

async function renderLayout() {
  const empty = () => null;
  const pass = ({ children }) => children;
  const layoutStubs = {
    ...stubs,
    "@/hooks": {
      ...stubs["@/hooks"],
      useStores: () => ({ banner: { isCloseBanner: true } })
    },
    "@/componets/atoms": {
      ...stubs["@/componets/atoms"],
      Header: passThrough("header"),
      Main: passThrough("main"),
      Wrapper: pass
    },
    "@/componets/molecules": new Proxy(
      { Menu },
      { get: (target, key) => target[key] ?? empty }
    ),
    "@/componets/organisms": {
      AgeGate: empty,
      AnalyticSetup: empty,
      SnowEffect: empty
    },
    "@/componets/templates/RootFooter": { RootFooter: empty },
    "@vercel/speed-insights/next": { SpeedInsights: empty },
    "next-intl": { ...stubs["next-intl"], NextIntlClientProvider: pass },
    "next-intl/server": {
      getMessages: async () => ({}),
      unstable_setRequestLocale: empty
    },
    "nextjs-toploader": empty,
    "react-hot-toast": { Toaster: empty },
    "@/lib/client": { ApolloWrapper: pass },
    "@/lib/categoryLogos": { categoryLogos: async () => ({}) },
    "@/lib/clientMessages": { pickClientMessages: () => ({}) },
    "@/utils/helpers": { getLocale: ({ locale }) => locale }
  };
  const loadLayout = createLoader(layoutStubs);
  const catalog = loadLayout(
    resolve(src, "componets/molecules/Catalog/index.tsx")
  );
  layoutStubs["@/componets/molecules/Catalog"] = catalog;
  const sidebar = loadLayout(
    resolve(src, "componets/molecules/Sidebar/index.tsx")
  );
  layoutStubs["@/componets/molecules/Sidebar"] = sidebar;
  layoutStubs["@/componets/molecules/AccountLink"] = loadLayout(
    resolve(src, "componets/molecules/AccountLink/index.tsx")
  );
  const { default: Layout } = loadLayout(
    resolve(src, "app/[locale]/layout.tsx")
  );
  const html = renderToStaticMarkup(
    await Layout({ params: { locale: "uk" }, children: "Listing" })
  );
  const header = html.match(/<header[^>]*>(.*?)<\/header>/s)[1];
  return { catalog, header, html, loadLayout, sidebar };
}

test("the header controls both menus and their links render once after main", async () => {
  const { catalog, header, html, loadLayout, sidebar } = await renderLayout();
  const controls = [
    ...header.matchAll(
      /<button[^>]*aria-expanded="false"[^>]*aria-controls="([^"]+)"/g
    )
  ].map(([, id]) => id);
  assert.match(html, /<div id="desktop-catalog"[^>]* hidden=""/);
  assert.match(html, /<div id="mobile-menu"[^>]* inert=""/);
  assert.equal(controls.length, 2);
  assert.equal(new Set(controls).size, 2);
  assert.match(html, /<header.*<\/header>.*<main[^>]*>Listing<\/main>/s);
  for (const id of controls) {
    assert.equal(html.split(`id="${id}"`).length, 2);
    assert.ok(html.indexOf(`id="${id}"`) > html.indexOf("</main>"));
  }
  assert.deepEqual(
    hrefs(html.split("</main>")[1]),
    [catalog.CatalogPanel, sidebar.SidebarPanel].flatMap((Panel) =>
      hrefs(renderMenu(loadLayout, Panel))
    )
  );
  assert.deepEqual(hrefs(header), []);
  assert.equal(html.includes('href="/account"'), false);
});

test("the account opens from the header and the mobile menu only while accounts are enabled", async (t) => {
  const environment = { ...process.env };
  t.after(() => {
    process.env = environment;
  });
  process.env = {
    ...environment,
    CUSTOMER_ACCOUNT_ENABLED: "true",
    CUSTOMER_ACCOUNT_API_TOKEN: "dedicated",
    ORDER_PORTAL_ENABLED: "true",
    ORDER_PORTAL_API_TOKEN: "portal"
  };
  const { header, html } = await renderLayout();
  assert.deepEqual(hrefs(header), ["/orders", "/account"]);
  assert.match(header, /<a href="\/account"[^>]*aria-label="account"/);
  const menu = html.slice(html.indexOf('id="mobile-menu"'));
  assert.equal(hrefs(menu).filter((link) => link === "/account").length, 1);
  assert.equal(html.includes("dedicated"), false);
  process.env.CUSTOMER_ACCOUNT_ENABLED = "false";
  const { html: closed } = await renderLayout();
  assert.equal(closed.includes('href="/account"'), false);
  assert.equal(closed.includes('href="/orders"'), true);
  process.env.CUSTOMER_ACCOUNT_ENABLED = "true";
  delete process.env.ORDER_PORTAL_API_TOKEN;
  const { html: incomplete } = await renderLayout();
  assert.equal(incomplete.includes('href="/account"'), false);
  assert.equal(incomplete.includes('href="/orders"'), false);
});

for (const locale of ["uk", "ru"]) {
  test(`${locale}: both menus keep all sections, types, hookah brands, subtypes and protected brand links`, () => {
    const messages = appRequire(`./messages/${locale}.json`);
    const original = structuredClone(messages.Nav.menu);
    assert.equal(new Set(allLinks(original)).size, 210);
    assert.equal(menuLinks.size, 83);
    for (const compact of [false, true]) {
      const html = renderLocalizedMenu(locale, messages, compact);
      const expected = [...menuLinks]
        .filter((link) => !compact || !COLLECTION_LINKS.includes(link))
        .map((link) => `/${locale}${link}`);
      assert.deepEqual(sorted(hrefs(html)), sorted(expected));
    }
    assert.deepEqual(messages.Nav.menu, original);
  });
}

test("subtypes come first, so a short viewport never hides them", () => {
  const { isSubtypeOf } = load(resolve(src, "utils/catalog/subtypes.ts"));
  const isSubtype = (child) => {
    const [, category, typeSlug, slug] = child.link.split("/");
    return (
      Boolean(child.list) ||
      (category === "accessory" && isSubtypeOf(typeSlug, slug)) ||
      category === "bong"
    );
  };
  for (const locale of ["uk", "ru"]) {
    const menu = JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    ).Nav.menu;
    for (const category of menu) {
      for (const type of category.list ?? []) {
        const children = type.list ?? [];
        const last = children.findLastIndex(isSubtype);
        assert.ok(last < MENU_CHILD_LIMIT - 1, `${locale} ${type.link}`);
      }
    }
  }
});

for (const locale of ["uk", "ru"]) {
  test(`${locale}: only groups with visible children add a second link to the parent`, () => {
    const messages = appRequire(`./messages/${locale}.json`);
    const types = messages.Nav.menu.flatMap((item) => item.list ?? []);
    for (const compact of [false, true]) {
      const menu = parse(renderLocalizedMenu(locale, messages, compact));
      const empty = [];
      for (const type of types) {
        if (!type.list?.length) continue;
        const visible = type.list
          .slice(0, MENU_CHILD_LIMIT)
          .some((child) => menuLinks.has(child.link));
        const links = menu.querySelectorAll(`a[href="/${locale}${type.link}"]`);
        assert.equal(links.length, visible ? 2 : 1, type.link);
        assert.equal(links[0].text.trim(), type.name);
        if (visible) {
          assert.equal(
            links[1].text.trim(),
            `${messages.Nav.menuAll}: ${type.name}`
          );
          assert.equal(
            links[1].querySelector(".sr-only").text,
            `: ${type.name}`
          );
        } else {
          empty.push(type);
        }
      }
      assert.equal(empty.length, 7);
      assert.equal(panelLayout({ list: empty }, null).columns, 2);
    }
  });
}

test("every panel starts hidden and belongs to its category link", () => {
  const html = renderToStaticMarkup(React.createElement(Menu, {}));
  const controls = [...html.matchAll(/aria-controls="([^"]+)"/g)].map(
    (m) => m[1]
  );
  assert.equal(controls.length, nav.filter((item) => item.list).length);
  for (const id of controls) {
    assert.match(html, new RegExp(`<div id="${id}" hidden=""`));
  }
  assert.doesNotMatch(html, /aria-expanded="true"/);
});

test("excluding the first child never promotes the fifth, and new paths keep their slot", () => {
  const messages = structuredClone(appRequire("./messages/uk.json"));
  const parent = "/accessory/kalaudi";
  const { findNavItem } = load(resolve(src, "lib/catalogNav.ts"));
  const type = findNavItem(messages.Nav.menu, parent);
  const children = (html) =>
    hrefs(html).filter((link) => link.startsWith(`/uk${parent}/`));
  assert.deepEqual(children(renderLocalizedMenu("uk", messages)), [
    "/uk/accessory/kalaudi/hornet",
    "/uk/accessory/kalaudi/ocean-hookah",
    "/uk/accessory/kalaudi/kaloud"
  ]);
  type.list[0] = { name: "New brand", link: `${parent}/yahya-new` };
  const html = renderLocalizedMenu("uk", messages);
  assert.deepEqual(children(html), [
    "/uk/accessory/kalaudi/yahya-new",
    "/uk/accessory/kalaudi/hornet",
    "/uk/accessory/kalaudi/ocean-hookah",
    "/uk/accessory/kalaudi/kaloud"
  ]);
  assert.match(
    html,
    new RegExp(
      `<li class="\\[@media\\(max-height:760px\\)\\]:hidden"><a [^>]*href="/uk${parent}/kaloud"`
    )
  );
});

test("the catalog is rendered on mobile too, hidden by its CSS class", () => {
  stubs["@/hooks"].useMediaQuery = () => true;
  const loadMobile = createLoader(stubs);
  const { CatalogPanel: MobileCatalog } = loadMobile(
    resolve(src, "componets/molecules/Catalog/index.tsx")
  );
  const html = renderMenu(loadMobile, MobileCatalog);
  assert.match(html, /class="[^"]*max-md:hidden/);
  assert.deepEqual(sorted(hrefs(html)), sorted(menuLinks));
  stubs["@/hooks"].useMediaQuery = () => false;
});

const loadCatalogWith = (
  { open, mobile = false, Menu: MenuStub },
  component = "CatalogPanel"
) =>
  createLoader({
    ...stubs,
    "@/hooks": { useMediaQuery: () => mobile },
    "@/hooks/useMenuOpen": { useCatalogOpen: () => [open, () => {}] },
    "@/componets/molecules": { Menu: MenuStub }
  })(resolve(src, "componets/molecules/Catalog/index.tsx"))[component];

test("the backdrop of the open catalog is desktop-only like the catalog", () => {
  const OpenCatalog = loadCatalogWith(
    { open: true, Menu: () => null },
    "Catalog"
  );
  const html = renderToStaticMarkup(React.createElement(OpenCatalog));
  assert.match(html, /<div class="fixed inset-0 z-10 hidden md:block">/);
});

test("choosing a catalog link restores button focus while the backdrop only closes", (t) => {
  const actions = [];
  let chooseLink;
  let clickBackdrop;
  const menuStubs = {
    ...stubs,
    "@/hooks/useMenuOpen": {
      useCatalogOpen: () => [true, (open) => actions.push(open)]
    },
    "@/lib/storefrontAnalytics": { trackCategoryNavClick() {} },
    "@/utils/navigation": {
      ...stubs["@/utils/navigation"],
      Link: ({ href, onClick }) => {
        if (href === "/new-products") chooseLink = onClick;
        return null;
      }
    }
  };
  const load = createLoader(menuStubs);
  menuStubs["@/componets/molecules"] = load(
    resolve(src, "componets/molecules/Menu/index.tsx")
  );
  const { Catalog, CatalogPanel } = load(
    resolve(src, "componets/molecules/Catalog/index.tsx")
  );
  const Header = () => {
    const [backdrop] = Catalog().props.children;
    clickBackdrop = backdrop.props.onClick;
    return null;
  };
  renderToStaticMarkup(React.createElement(Header));
  renderToStaticMarkup(React.createElement(CatalogPanel));
  globalThis.document = {
    getElementById: (id) => ({ focus: () => actions.push(id) })
  };
  t.after(() => delete globalThis.document);
  chooseLink();
  assert.deepEqual(actions.splice(0), [false, "desktop-catalog-button"]);
  clickBackdrop();
  assert.deepEqual(actions, [false]);
});

test("the catalog tells its menu when it is closed", () => {
  for (const open of [false, true]) {
    const seen = [];
    const Probe = (props) => {
      seen.push(props.closed);
      return null;
    };
    renderToStaticMarkup(
      React.createElement(loadCatalogWith({ open, Menu: Probe }))
    );
    assert.deepEqual(seen, [!open]);
  }
});

test("below the desktop breakpoint the menu counts as closed", () => {
  const seen = [];
  const Probe = (props) => {
    seen.push(props.closed);
    return null;
  };
  renderToStaticMarkup(
    React.createElement(
      loadCatalogWith({ open: true, mobile: true, Menu: Probe })
    )
  );
  assert.deepEqual(seen, [true]);
});

test("the static catalog menu lists both mouthpiece types in both locales", () => {
  for (const locale of ["uk", "ru"]) {
    const catalog = JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    );
    const accessories = catalog.Nav.menu.find(
      ({ link }) => link === "/accessory"
    );
    for (const link of [
      "/accessory/mundshtuki",
      "/accessory/personalni-mundshtuki"
    ]) {
      assert.ok(
        accessories.list.some((item) => item.link === link),
        `${locale} ${link}`
      );
    }
  }
});

const accessoryBrandMenus = {
  "inshi-aksesuary-dlia-kalianu": [
    "al-fakher",
    "amotion",
    "embery",
    "fumari",
    "gorilla",
    "gramm",
    "hornet",
    "lavart",
    "storm",
    "unltd"
  ],
  "shyla-dlia-kalianu": ["gramm", "hornet", "yahya"],
  "kovpaky-dlia-kalianu": [
    "2x2-hookah",
    "embery",
    "hornet",
    "storm",
    "tenarat"
  ],
  "vydelky-dlia-tiutiunu": ["aroma", "embery", "gramm", "hornet", "yahya"],
  "pidsvitky-dlia-kalianu": ["hornet", "yahya"],
  "sumky-dlia-kalianu": ["embery", "hornet", "karma", "yahya"],
  "shchitky-ta-ochyshchuvachi": [
    "aroma",
    "hornet",
    "schmand-weg",
    "storm",
    "unltd",
    "yahya"
  ],
  "koshyky-dlia-vuhillia": ["hornet", "moze", "mya", "storm", "yahya"],
  "rozpaliuvachi-dlia-vuhillia": [
    "boko",
    "embery",
    "hornet",
    "storm",
    "torch",
    "vida",
    "yahya"
  ]
};

for (const [type, brands] of Object.entries(accessoryBrandMenus)) {
  test(`the ${type} menu matches the localized category and brands`, () => {
    for (const locale of ["uk", "ru"]) {
      const messages = JSON.parse(
        readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
      );
      const accessories = messages.Nav.menu.find(
        ({ link }) => link === "/accessory"
      );
      const group = accessories.list.find(
        ({ link }) => link === `/accessory/${type}`
      );
      assert.equal(group.name, messages.Breadcrumb[type]);
      assert.equal(group.name, messages.Accessory.Types[type].title);
      assert.deepEqual(
        group.list.map(({ link }) => link).sort(),
        brands.map((brand) => `/accessory/${type}/${brand}`)
      );
    }
  });
}

test("cleaning brands have distinct translated descriptions in both locales", () => {
  const { createTranslator } = appRequire("next-intl");
  const type = "shchitky-ta-ochyshchuvachi";
  const examples = {
    aroma: "50",
    hornet: "48",
    "schmand-weg": "89184",
    storm: "100",
    unltd: "500",
    yahya: "47013"
  };
  for (const locale of ["uk", "ru"]) {
    const messages = JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    );
    const t = createTranslator({
      locale,
      messages,
      namespace: `Accessory.Types.${type}.Brands`,
      onError(error) {
        throw error;
      }
    });
    for (const [slug, detail] of Object.entries(examples)) {
      const description = t("description", {
        name: slug,
        slug: slug.replace(/-/g, "_")
      });
      assert.ok(description.includes(detail), `${locale} ${slug}`);
    }
  }
});

const accessoryMenu = nav.find(({ link }) => link === "/accessory");
const roomOf = (width, height = 600) => ({ width, height, offset: 0 });

test("the panel takes as many 164px columns as the room allows, at most five", () => {
  const columns = (width) => panelLayout(accessoryMenu, roomOf(width)).columns;
  assert.equal(columns(956), 5);
  assert.equal(columns(955), 4);
  assert.equal(columns(768), 4);
  assert.equal(columns(767), 3);
  assert.equal(columns(200), 1);
  assert.equal(panelLayout(accessoryMenu, null).columns, 5);
  const layout = panelLayout(accessoryMenu, roomOf(1200, 500));
  assert.equal(layout.panel.width, 956);
  assert.equal(layout.panel.maxHeight, 500);
  assert.equal(layout.list.columnCount, 5);
});

test("small categories get only the columns they fill", () => {
  const byLink = (link) => nav.find((item) => item.link === link);
  assert.equal(panelLayout(byLink("/tobacco"), roomOf(1200)).columns, 1);
  assert.equal(panelLayout(byLink("/coal"), roomOf(1200)).columns, 2);
  assert.equal(panelLayout(byLink("/bong"), roomOf(1200)).columns, 3);
  assert.equal(panelLayout(byLink("/hookah"), roomOf(1200)).columns, 5);
});

test("the panel never starts above the sticky header and its height follows", () => {
  const base = { navRight: 333, viewportWidth: 1280, viewportHeight: 720 };
  assert.deepEqual(panelRoom({ ...base, navTop: 72, headerBottom: 0 }), {
    width: 931,
    height: 632,
    offset: 0
  });
  assert.deepEqual(panelRoom({ ...base, navTop: -20, headerBottom: 88 }), {
    width: 931,
    height: 616,
    offset: 108
  });
  assert.deepEqual(panelRoom({ ...base, navTop: 140, headerBottom: 88 }), {
    width: 931,
    height: 564,
    offset: 0
  });
  const scrolled = panelLayout(
    accessoryMenu,
    panelRoom({ ...base, navTop: -20, headerBottom: 88 })
  );
  assert.equal(scrolled.panel.top, 107);
  assert.equal(scrolled.panel.minHeight, "calc(100% + 2px - 108px)");
});

test("only the fourth child hides on screens under 760px tall", () => {
  assert.equal(childClassName(0), undefined);
  assert.equal(childClassName(2), undefined);
  assert.equal(childClassName(3), "[@media(max-height:760px)]:hidden");
});

test("without hover the first tap on a category opens its panel", () => {
  const tap = {
    canHover: false,
    hasPanel: true,
    wasOpen: false,
    fromPointer: true
  };
  assert.equal(firstTapOpens(tap), true);
  assert.equal(firstTapOpens({ ...tap, wasOpen: true }), false);
  assert.equal(firstTapOpens({ ...tap, canHover: true }), false);
  assert.equal(firstTapOpens({ ...tap, hasPanel: false }), false);
  assert.equal(firstTapOpens({ ...tap, fromPointer: false }), false);
});

test("short types come before the long blocks and keep their order", () => {
  const names = (link) =>
    panelTypes(nav.find((item) => item.link === link)).map(({ link }) =>
      link.split("/").pop()
    );
  assert.deepEqual(names("/bong"), [
    "bonhy",
    "hryndery",
    "shlify",
    "sitky",
    "papir-ta-konusy",
    "vaporaizery",
    "trubky"
  ]);
  assert.deepEqual(
    names("/accessory"),
    accessoryMenu.list.map(({ link }) => link.split("/").pop())
  );
  assert.deepEqual(
    names("/hookah"),
    nav[0].list.map(({ link }) => link.split("/").pop())
  );
});

test("the menu lists hookahs, coal, accessories and bongs first and the text-only sections last", () => {
  for (const locale of ["uk", "ru"]) {
    const menu = JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    ).Nav.menu;
    assert.deepEqual(
      menu.map(({ link }) => link),
      ["/hookah", "/coal", "/accessory", "/bong", ...TEXT_ONLY]
    );
  }
});

test("only the first four sections carry an icon and the popular row", () => {
  const html = renderToStaticMarkup(React.createElement(Menu, {}));
  const triggers = [
    ...html.matchAll(/<a id="[^"]+-trigger" href="([^"]+)"[^>]*>(.*?)<\/a>/g)
  ];
  assert.equal(triggers.length, nav.length);
  for (const [, link, content] of triggers) {
    assert.equal(content.includes("<img"), !TEXT_ONLY.includes(link), link);
  }
  assert.doesNotMatch(html, /<ul aria-label="quick"/);
  const popular = QUICK_LINKS.map((link) => ({ link, name: link }));
  for (const category of nav) {
    assert.deepEqual(
      popularFor(category, popular),
      TEXT_ONLY.includes(category.link) ? [] : popular
    );
  }
});

test("the search field and the collections stay out of the compact menu", () => {
  const full = renderToStaticMarkup(React.createElement(Menu, {}));
  const compact = renderToStaticMarkup(
    React.createElement(Menu, { compact: true })
  );
  assert.match(full, /<input type="search"/);
  assert.doesNotMatch(compact, /<input type="search"/);
  for (const link of COLLECTION_LINKS) {
    assert.ok(hrefs(full).includes(link), link);
    assert.ok(!hrefs(compact).includes(link), link);
  }
});

test("accessories are grouped by use and every type keeps one group", () => {
  const { navGroups, searchNav, siblingRow } = load(
    resolve(src, "lib/catalogNav.ts")
  );
  const groups = navGroups(accessoryMenu);
  assert.deepEqual(
    groups.map(({ key }) => key),
    ["hookah", "coal", "care"]
  );
  assert.deepEqual(
    groups[0].items.map(({ link }) => link.split("/").pop()),
    [
      "chasha",
      "kolbi",
      "kalaudi",
      "shlangi",
      "mundshtuki",
      "personalni-mundshtuki",
      "ushhilnyuvachi",
      "tarilki"
    ]
  );
  assert.deepEqual(
    groups[1].items.map(({ link }) => link.split("/").pop()),
    ["shhipczi", "koshyky-dlia-vuhillia", "rozpaliuvachi-dlia-vuhillia"]
  );
  assert.deepEqual(
    sorted(groups.flatMap(({ items }) => items.map(({ link }) => link))),
    sorted(accessoryMenu.list.map(({ link }) => link))
  );
  assert.deepEqual(navGroups(nav[0]), [{ key: null, items: nav[0].list }]);

  assert.deepEqual(
    searchNav(nav, " КОЛБ ").map(({ item }) => item.link),
    ["/accessory/kolbi"]
  );
  assert.deepEqual(searchNav(nav, "  "), []);
  assert.deepEqual(searchNav(nav, "qwerty"), []);

  assert.equal(siblingRow(nav, "accessory", "missing"), null);
  assert.equal(siblingRow(nav, "accessory", "kolbi").items, accessoryMenu.list);
});
