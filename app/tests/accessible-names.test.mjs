import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { renderMenu } from "./support/menu-open.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");

const LOCALES = ["uk", "ru"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(
        new URL(`../messages/${locale}.json`, import.meta.url),
        "utf8"
      )
    )
  ])
);
const translator = (locale) => (namespace) =>
  createTranslator({ locale, messages: messages[locale], namespace });

const Icon = ({ className }) =>
  React.createElement("svg", { "aria-hidden": "true", className });
const Link = ({ children, scroll, ...props }) =>
  React.createElement(
    "a",
    { ...props, "data-scroll": scroll === false ? "false" : undefined },
    children
  );
const NextImage = ({ fill, unoptimized, priority, ...props }) =>
  React.createElement("img", props);

const { createComponent } = createLoader({})(
  resolve(src, "utils/helpers/createComponent.helper.tsx")
);
const helpers = {
  createComponent,
  getLocale: ({ locale }) => locale,
  getSelectObject: () => null,
  isInStock: () => true,
  MAX_ITEM_QUANTITY: 10
};
const atomsLoader = createLoader({
  "@/utils/navigation": { Link },
  "@/utils/helpers": helpers,
  "@/componets/atoms/Icon": { Icon }
});
const atom = (name) =>
  atomsLoader(resolve(src, `componets/atoms/${name}/index.tsx`))[name];
const atoms = {
  Button: atom("Button"),
  Field: atom("Field"),
  List: atom("List"),
  Wrapper: atom("Wrapper"),
  Footer: atom("Footer"),
  Icon
};

const intlStubs = (locale) => ({
  "next-intl": {
    useTranslations: translator(locale),
    useLocale: () => locale
  },
  "next-intl/server": {
    getTranslations: async ({ namespace }) => translator(locale)(namespace)
  }
});

const loadFor = (locale, extra = {}) =>
  createLoader({
    "@/componets/atoms": atoms,
    "@/componets/atoms/Button": { Button: atoms.Button },
    "@/componets/atoms/Footer": { Footer: atoms.Footer },
    "@/componets/atoms/Icon": { Icon },
    "@/componets/atoms/List": { List: atoms.List },
    "@/componets/atoms/Wrapper": { Wrapper: atoms.Wrapper },
    "@/componets/molecules/Logo": {
      Logo: () =>
        React.createElement(
          "a",
          { href: "/" },
          React.createElement("img", { alt: "Hookah Store" })
        )
    },
    "@/utils/navigation": {
      Link,
      locales: LOCALES,
      usePathname: () => "/hookah/karma",
      useRouter: () => ({ push() {}, replace() {} })
    },
    "@/utils/helpers": helpers,
    "@/hooks/useDialogFocus": { useDialogFocus: () => {} },
    "mobx-react": { observer: (component) => component },
    "mobx-react-lite": { observer: (component) => component },
    "next/image": { __esModule: true, default: NextImage },
    ...intlStubs(locale),
    ...extra
  });

const attribute = (attributes, name) =>
  attributes.match(new RegExp(`\\b${name}="([^"]*)"`))?.[1];

const accessibleName = (attributes, inner) =>
  attribute(attributes, "aria-label") ||
  inner
    .replace(/<svg[^>]*aria-hidden="true"[^>]*>[\s\S]*?<\/svg>/g, "")
    .replace(/<img[^>]*alt="([^"]*)"[^>]*>/g, " $1 ")
    .replace(/<[^>]+>/g, "")
    .trim();

const controls = (html) =>
  [...html.matchAll(/<(a|button)\b([^>]*)>([\s\S]*?)<\/\1>/g)].map(
    ([, tag, attributes, inner]) => ({
      tag,
      href: attribute(attributes, "href"),
      scroll: attribute(attributes, "data-scroll"),
      name: accessibleName(attributes, inner)
    })
  );

const assertAllNamed = (html) => {
  const found = controls(html);
  assert.ok(found.length > 0, "no links or buttons rendered");
  for (const control of found) {
    assert.ok(control.name, `unnamed ${control.tag} ${control.href ?? ""}`);
  }
  return found;
};

for (const locale of LOCALES) {
  const a11y = messages[locale].A11y;

  test(`${locale}: footer links, including Instagram, have names`, async () => {
    const { RootFooter } = loadFor(locale, {
      "@/lib/articles": { listArticleSitemapSafe: async () => [] }
    })(resolve(src, "componets/templates/RootFooter/index.tsx"));
    const html = renderToStaticMarkup(await RootFooter({ params: { locale } }));
    for (const title of [
      messages[locale].Nav.footerCatalog.title,
      messages[locale].Nav.footerInfo.title
    ]) {
      assert.ok(
        html.includes(`<h2 class="font-bold text-lg text-white">${title}</h2>`)
      );
    }
    const found = assertAllNamed(html);
    const instagram = found.find(({ href }) => href?.includes("instagram"));
    assert.equal(instagram.name, a11y.instagram);
    const email = found.find(({ href }) => href?.startsWith("mailto:"));
    assert.equal(email.href, "mailto:hookahstore.com.ua@gmail.com");
    assert.equal(email.name, "hookahstore.com.ua@gmail.com");
    for (const { name, link } of messages[locale].Nav.footerInfo.links) {
      const control = found.find(
        (control) => control.href === link && control.name === name
      );
      assert.ok(control, link);
      assert.notEqual(control.scroll, "false", link);
    }
  });

  test(`${locale}: the footer shows the blog link only when the locale has articles`, async () => {
    const footer = async (listArticleSitemapSafe) => {
      const { RootFooter } = loadFor(locale, {
        "@/lib/articles": { listArticleSitemapSafe }
      })(resolve(src, "componets/templates/RootFooter/index.tsx"));
      return assertAllNamed(
        renderToStaticMarkup(await RootFooter({ params: { locale } }))
      ).find(({ href }) => href === "/blog");
    };
    const requests = [];
    const link = await footer(async (...args) => {
      requests.push(args);
      return [{ slug: "fixture" }];
    });
    assert.equal(link.name, messages[locale].Nav.footerInfo.blog.name);
    assert.deepEqual(requests, [[locale]]);
    assert.equal(await footer(async () => []), undefined);
  });

  test(`${locale}: the cart link is named with and without items`, () => {
    for (const quantity of [0, 3]) {
      const { ShoppingCart } = loadFor(locale, {
        "@/hooks": {
          useStores: () => ({ cart: { totalProductsQuantity: quantity } })
        },
        // Starts the client-only flag as true so the link renders on the server.
        react: { ...React, useState: () => React.useState(true) }
      })(resolve(src, "componets/molecules/ShoppingCart/index.tsx"));
      const html = renderToStaticMarkup(React.createElement(ShoppingCart));
      const [cart] = assertAllNamed(html);
      assert.equal(
        cart.name,
        quantity
          ? createTranslator({
              locale,
              messages: messages[locale],
              namespace: "A11y"
            })("cartWithCount", { count: quantity })
          : a11y.cart
      );
    }
  });

  test(`${locale}: the favorites link is named with and without likes`, () => {
    for (const count of [0, 3]) {
      const { FavoritesLink } = loadFor(locale, {
        "@/hooks": { useStores: () => ({ favorites: { count } }) },
        react: { ...React, useState: () => React.useState(true) }
      })(resolve(src, "componets/molecules/FavoritesLink/index.tsx"));
      const html = renderToStaticMarkup(React.createElement(FavoritesLink));
      const [favorites] = assertAllNamed(html);
      assert.equal(favorites.href, "/favorites");
      assert.equal(
        favorites.name,
        count
          ? createTranslator({
              locale,
              messages: messages[locale],
              namespace: "A11y"
            })("favoritesWithCount", { count })
          : a11y.favorites
      );
    }
  });

  test(`${locale}: the mobile menu button is named and reports its state`, () => {
    const load = loadFor(locale, {
      "@/componets/molecules": { SwitchLanguage: () => null, Logo: () => null },
      "@/hooks": { useStores: () => ({ banner: { isCloseBanner: true } }) }
    });
    const { Sidebar } = load(
      resolve(src, "componets/molecules/Sidebar/index.tsx")
    );
    const html = renderMenu(load, Sidebar);
    const [toggle] = assertAllNamed(html);
    assert.equal(toggle.name, a11y.openMenu);
    assert.match(html, /aria-expanded="false"/);
  });

  test(`${locale}: the breadcrumb home icon link is named`, async () => {
    const load = loadFor(locale);
    const { getBreadcrumbProps } = load(
      resolve(src, "utils/seo/breadcrumbs.ts")
    );
    const { Breadcrumb } = load(
      resolve(src, "componets/molecules/Breadcrumb/index.tsx")
    );
    const props = await getBreadcrumbProps(locale, [
      { slug: "hookah" },
      { slug: "karma", name: "Karma" }
    ]);
    const html = renderToStaticMarkup(React.createElement(Breadcrumb, props));
    const [home] = assertAllNamed(html);
    assert.equal(home.name, messages[locale].Breadcrumb.home);
    assert.match(html, new RegExp(`<nav aria-label="${a11y.breadcrumb}"`));
  });

  test(`${locale}: quantity, like, colour and gallery controls are named`, () => {
    const load = loadFor(locale, {
      "@/hooks": {
        useStores: () => ({ cart: {} }),
        useImageDimensions: () => ({ width: 0, height: 0 })
      },
      "@apollo/client": { useMutation: () => [() => {}] },
      "@/query/schema": { CHANGE_LIKES_MUTATION: {} },
      "@/lib/likes": {
        getLikeStorage: () => null,
        isLiked: () => false,
        toggleLike: async () => null,
        toLikesCount: Number
      }
    });
    const molecule = (name) =>
      load(resolve(src, `componets/molecules/${name}/index.tsx`))[name];
    const PaginationButton = molecule("PaginationButton");
    const { Gallery } = loadFor(locale, {
      "@/componets/molecules": { PaginationButton },
      "@/hooks": { useImageDimensions: () => ({ width: 0, height: 0 }) },
      "embla-carousel-react": {
        __esModule: true,
        default: () => [() => {}, undefined]
      },
      "@/utils/helpers/replaceS3WithCDN": { replaceS3WithCDN: (url) => url }
    })(resolve(src, "componets/organisms/Gallery/index.tsx"));

    const html = [
      React.createElement(molecule("Counter"), {
        initialValue: 1,
        availabilityQuantity: 5
      }),
      React.createElement(molecule("Liker"), { likes: 4, odId: 1, id: "1" }),
      React.createElement(molecule("Color"), {
        href: "/hookah/yahya/1",
        color: "#ff0000",
        name: "Red",
        isSelected: true
      }),
      React.createElement(Gallery, {
        name: "Hookah",
        images: [1, 2].map((index) => ({
          attributes: { url: `/image-${index}.webp` }
        }))
      })
    ]
      .map((element) => renderToStaticMarkup(element))
      .join("");
    const names = assertAllNamed(html).map(({ name }) => name);
    for (const key of ["decrease", "increase", "previousImage", "nextImage"]) {
      assert.ok(names.includes(a11y[key]), key);
    }
    assert.ok(names.includes("Red"));
    assert.match(html, new RegExp(`aria-label="${a11y.quantity}"`));
    assert.match(html, /aria-pressed="false"/);
    assert.match(
      html,
      new RegExp(
        `alt="${a11y.productImage.replace("{name}", "Hookah").replace("{index}", "1")}"`
      )
    );
  });
}

test("the Russian accessibility messages contain no Ukrainian letters", () => {
  assert.doesNotMatch(JSON.stringify(messages.ru.A11y), /[іїєґІЇЄҐ]/);
  assert.deepEqual(
    Object.keys(messages.ru.A11y).sort(),
    Object.keys(messages.uk.A11y).sort()
  );
});
