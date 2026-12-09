import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const nav = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../messages/uk.json", import.meta.url)),
    "utf8"
  )
).Nav.menu;
const allLinks = [];
const walk = (list) =>
  list.forEach((item) => {
    allLinks.push(item.link);
    if (item.list) walk(item.list);
  });
walk(nav);

const passThrough =
  (tag) =>
  ({ children, ...props }) =>
    React.createElement(tag, props, children);
const List = passThrough("ul");
List.Item = passThrough("li");
const stubs = {
  "@/componets/atoms": {
    List,
    Icon: () => null,
    Button: ({ children, onClick, color, ...props }) =>
      React.createElement("button", props, children)
  },
  "next-intl": { useTranslations: () => ({ raw: () => nav }) },
  "@/utils/navigation": {
    Link: ({ href, children, className }) =>
      React.createElement("a", { href, className }, children)
  },
  "@/hooks": { useMediaQuery: () => false }
};
const load = createLoader(stubs);
const { Menu } = load(resolve(src, "componets/molecules/Menu/index.tsx"));
stubs["@/componets/molecules"] = { Menu };
const { Catalog } = load(resolve(src, "componets/molecules/Catalog/index.tsx"));

const hrefs = (html) =>
  [...html.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]);

test("the menu holds every catalog link and shows only the top level", () => {
  const html = renderToStaticMarkup(React.createElement(Menu, {}));
  assert.equal(allLinks.length, 192);
  assert.ok(allLinks.includes("/accessory/chasha/hlyniani/gorilla"));
  assert.ok(allLinks.includes("/accessory/kolbi/pid-rizbu-ta-klik/hornet"));
  assert.ok(allLinks.includes("/accessory/shlangi/z-oholodzhuvachem"));
  for (const brand of ["storm", "hookah", "replica"]) {
    assert.ok(allLinks.includes(`/hookah/${brand}`));
  }
  assert.deepEqual([...hrefs(html)].sort(), [...allLinks].sort());
  const visibleLists = html.match(/<ul(?![^>]*\bhidden)[^>]*>/g) ?? [];
  assert.equal(visibleLists.length, 1);
});

test("the closed catalog keeps its menu in the HTML but hidden", () => {
  const html = renderToStaticMarkup(React.createElement(Catalog));
  assert.deepEqual([...hrefs(html)].sort(), [...allLinks].sort());
  assert.match(html, /<div hidden=""[^>]*><nav/);
});

test("the catalog is rendered on mobile too, hidden by its CSS class", () => {
  stubs["@/hooks"].useMediaQuery = () => true;
  const { Catalog: MobileCatalog } = createLoader(stubs)(
    resolve(src, "componets/molecules/Catalog/index.tsx")
  );
  const html = renderToStaticMarkup(React.createElement(MobileCatalog));
  assert.match(html, /class="[^"]*\bhidden md:block/);
  assert.equal(hrefs(html).length, 192);
  stubs["@/hooks"].useMediaQuery = () => false;
});

const loadCatalogWith = ({ open, mobile = false, Menu: MenuStub }) =>
  createLoader({
    ...stubs,
    "@/hooks": { useMediaQuery: () => mobile },
    react: { ...React, useState: () => [open, () => {}] },
    "@/componets/molecules": { Menu: MenuStub }
  })(resolve(src, "componets/molecules/Catalog/index.tsx")).Catalog;

test("the backdrop of the open catalog is desktop-only like the catalog", () => {
  const OpenCatalog = loadCatalogWith({ open: true, Menu: () => null });
  const html = renderToStaticMarkup(React.createElement(OpenCatalog));
  assert.match(html, /<div class="fixed inset-0 z-10 hidden md:block">/);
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
    "embery",
    "gramm",
    "hornet",
    "lavart",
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
