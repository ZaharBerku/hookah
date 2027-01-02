import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { reviewsStub } from "./support/reviews-stub.mjs";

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

  test(`${locale}: the store's own brand reads as no brand in the trail`, async () => {
    const { getBreadcrumbProps } = load(
      resolve(src, "utils/seo/breadcrumbs.ts")
    );
    const { items } = await getBreadcrumbProps(locale, [
      { slug: "bong" },
      { slug: "shlify" },
      { slug: "hookah-store", name: "Hookah Store" }
    ]);
    assert.deepEqual(items.at(-1), {
      name: messages.Unbranded.name,
      path: `/${locale}/bong/shlify/hookah-store`
    });
  });

  test(`${locale}: a pod product trail keeps four catalog segments`, async () => {
    const { getBreadcrumbProps } = load(
      resolve(src, "utils/seo/breadcrumbs.ts")
    );
    const { items } = await getBreadcrumbProps(locale, [
      { slug: "pod", name: "Pod" },
      { slug: "kartrydzhi", name: "Cartridges" },
      { slug: "elf-bar", name: "Elf Bar" }
    ]);
    assert.deepEqual(
      items.slice(1).map(({ path }) => path),
      [
        `/${locale}/pod`,
        `/${locale}/pod/kartrydzhi`,
        `/${locale}/pod/kartrydzhi/elf-bar`
      ]
    );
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

  test(`${locale}: a product trail still resolves a brand listed only on its parent page`, async () => {
    const { getBreadcrumbProps } = load(
      resolve(src, "utils/seo/breadcrumbs.ts")
    );
    const { items } = await getBreadcrumbProps(locale, [
      { slug: "accessory" },
      { slug: "shchitky-ta-ochyshchuvachi" },
      { slug: "schmand-weg" },
      { slug: "1246-poroshok-schmand-weg", name: "Schmand Weg 1246" }
    ]);
    const brand = `/${locale}/accessory/shchitky-ta-ochyshchuvachi/schmand-weg`;
    assert.deepEqual(items.at(-2), { name: "Schmand Weg", path: brand });
    assert.equal(items.at(-1).path, `${brand}/1246-poroshok-schmand-weg`);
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

const relation = (attributes) => ({ data: { attributes } });
const bowl = (subtype) => ({
  data: {
    products: {
      data: [
        {
          id: "1",
          attributes: {
            name: "Gusto Bowl",
            compositeId: "7-gusto-bowl",
            category: relation({ name: "accessory" }),
            type: relation({ slugType: "chasha" }),
            brand: relation({ name: "Gusto Bowls", slug: "gusto-bowls" }),
            ...(subtype ? { subtype: relation({ slug: subtype }) } : {})
          }
        }
      ]
    }
  }
});

const renderProductTrail = async (locale, subtype) => {
  const messages = JSON.parse(
    readFileSync(resolve(src, "../messages", `${locale}.json`), "utf8")
  );
  const stubs = {
    "next-intl/server": {
      getMessages: async () => messages,
      getTranslations: async ({ namespace }) =>
        createTranslator({ locale, messages, namespace }),
      unstable_setRequestLocale: () => {}
    },
    "@/componets/atoms/Icon": { Icon: () => null },
    "@/componets/molecules/Head": { Head: () => null },
    "@/componets/organisms/CompanionProducts": {
      CompanionProducts: () => null
    },
    "@/componets/organisms/CompatibleParts": { CompatibleParts: () => null },
    "@/componets/pages/AccessoryProductPage": {
      AccessoryProductPage: () => null
    },
    "@/componets/organisms/JointFit": {
      JointFit: () => null,
      JointFitNote: () => null
    },
    "@/lib/jointFit": { loadJointSource: async () => null },
    "@/lib/compatibleParts": { loadCompatibleParts: async () => [] },
    "@/lib/reviews": reviewsStub(),
    "@/lib/server": {
      getCachedQuery: async () => bowl(subtype),
      productReadSettings: () => ({})
    }
  };
  const load = createLoader(stubs);
  const { Breadcrumb } = load(
    resolve(src, "componets/molecules/Breadcrumb/index.tsx")
  );
  stubs["@/componets/molecules/Breadcrumb"] = { Breadcrumb };
  const page = createLoader(stubs)(
    resolve(src, "app/[locale]/accessory/[type]/[brand]/[accessoryId]/page.tsx")
  );
  const tree = await page.default({
    params: {
      locale,
      type: "chasha",
      brand: "gusto-bowls",
      accessoryId: "7-gusto-bowl"
    }
  });
  const crumb = [tree.props.children]
    .flat()
    .find((child) => child?.props?.items);
  const html = renderToStaticMarkup(
    React.createElement(Breadcrumb, crumb.props)
  );
  const schema = JSON.parse(
    html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]
  );
  return { messages, items: crumb.props.items, schema };
};

for (const locale of ["uk", "ru"]) {
  test(`${locale}: bowl product trails show the material before the brand`, async () => {
    const { messages, items, schema } = await renderProductTrail(
      locale,
      "hlyniani"
    );
    const chasha = messages.Accessory.Types.chasha;
    assert.deepEqual(
      items.slice(1).map(({ name, path }) => [name, path]),
      [
        [messages.Breadcrumb.accessory, `/${locale}/accessory`],
        [messages.Breadcrumb.chasha, `/${locale}/accessory/chasha`],
        [chasha.Subtypes.hlyniani.name, `/${locale}/accessory/chasha/hlyniani`],
        ["Gusto Bowls", `/${locale}/accessory/chasha/hlyniani/gusto-bowls`],
        ["Gusto Bowl", `/${locale}/accessory/chasha/gusto-bowls/7-gusto-bowl`]
      ]
    );
    assert.deepEqual(
      schema.itemListElement.map(({ name, item }) => [
        name,
        new URL(item).pathname
      ]),
      items.map(({ name, path }) => [name, path])
    );
  });

  test(`${locale}: bowl products without a material keep the brand trail`, async () => {
    const { messages, items, schema } = await renderProductTrail(locale);
    assert.deepEqual(
      items.slice(1).map(({ name, path }) => [name, path]),
      [
        [messages.Breadcrumb.accessory, `/${locale}/accessory`],
        [messages.Breadcrumb.chasha, `/${locale}/accessory/chasha`],
        ["Gusto Bowls", `/${locale}/accessory/chasha/gusto-bowls`],
        ["Gusto Bowl", `/${locale}/accessory/chasha/gusto-bowls/7-gusto-bowl`]
      ]
    );
    assert.equal(schema.itemListElement.length, 5);
  });
}
