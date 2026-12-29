import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { reviewsStub } from "./support/reviews-stub.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");
const { print } = appRequire("graphql");

const BASE = "https://hookahstore.com.ua";
const messagesOf = (locale) =>
  JSON.parse(
    readFileSync(resolve(src, "../messages", `${locale}.json`), "utf8")
  );
const relation = (attributes) => ({ data: { attributes } });
const notFound = () => Object.assign(new Error("not found"), { digest: "NF" });

const podProduct = (overrides = {}) => ({
  attributes: {
    category: relation({ name: "pod" }),
    type: relation({ slugType: "pod-systemy" }),
    brand: relation({ name: "Elf Bar", slug: "elf-bar" }),
    compositeId: "301-elfx",
    name: "Elf Bar ELFX",
    price: 1200,
    discount: 0,
    numberOf: 5,
    details: [{ key: "Колір", value: "Чорний" }],
    previewImage: relation({ url: "https://images.example/elfx.png" }),
    currentProduct: {
      pod: relation({
        batteryMah: 1000,
        powerW: 30,
        cartridgeMl: 3,
        screen: false
      })
    },
    ...overrides
  }
});

const translations = ({ locale, namespace }) =>
  createTranslator({ locale, namespace, messages: messagesOf(locale) });

const loadPage = (products, extra = {}) =>
  createLoader({
    "@/lib/reviews": reviewsStub(),
    "@/lib/server": {
      productReadSettings: () => ({}),
      getCachedQuery: async ({ variables }) => ({
        data: {
          products: {
            data: products.filter(
              ({ attributes }) =>
                attributes.compositeId === variables.compositeId
            )
          }
        }
      })
    },
    "@/lib/catalogRead": {
      catalogNotFound: () => {
        throw notFound();
      },
      confirmCatalogRender: async () => {}
    },
    "@/componets/molecules": { Head: () => null, Breadcrumb: () => null },
    "@/componets/pages": { AccessoryProductPage: () => null },
    "@/componets/organisms": {
      CompatibleParts: () => null,
      CompanionProducts: () => null
    },
    "@/utils/helpers": {
      getLocale: ({ locale }) => locale,
      checkImageFormat: () => "image/png"
    },
    "next-intl/server": {
      getTranslations: async (options) => translations(options),
      unstable_setRequestLocale: () => {}
    },
    ...extra
  })(resolve(src, "app/[locale]/pod/[type]/[brand]/[podId]/page.tsx"));

const request = (locale, podId = "301-elfx") => ({
  params: { locale, podId, type: "x", brand: "x" }
});

const withBase = (t) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
};

const walk = (node, visit) => {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) return node.forEach((child) => walk(child, visit));
  visit(node);
  walk(node.props, visit);
  walk(node.props?.children, visit);
};
const elementsOf = (tree) => {
  const found = [];
  walk(tree, (node) => found.push(node));
  return found;
};

for (const locale of ["uk", "ru"]) {
  test(`pod product keeps one canonical, brand, price and the battery row in ${locale}`, async (t) => {
    withBase(t);
    const products = [podProduct()];
    const page = loadPage(products);
    const sitemap = createLoader({})(
      resolve(src, "app/sitemapProducts.ts")
    ).default(products);
    const url = `${BASE}/${locale}/pod/pod-systemy/elf-bar/301-elfx`;
    assert.ok(sitemap.some((entry) => entry.url === url));

    const metadata = await page.generateMetadata(request(locale));
    assert.equal(metadata.alternates.canonical, url);
    assert.equal(metadata.openGraph.url, url);

    const layout = await page.default(request(locale));
    const [head] = layout.props.children;
    const jsonLd = head.props.structuredData;
    const { Pod } = messagesOf(locale);
    assert.equal(jsonLd.brand.name, "Elf Bar");
    assert.equal(jsonLd.offers.price, 1200);
    assert.equal(jsonLd.offers.url, url);
    const battery = jsonLd.additionalProperty.find(
      ({ name }) => name === Pod.Specs.labels.battery
    );
    assert.equal(battery.value, locale === "uk" ? "1000 мАг" : "1000 мАч");
    assert.ok(jsonLd.additionalProperty.some(({ name }) => name === "Колір"));
  });

  test(`pod product metadata stays neutral and off the shop product template in ${locale}`, async (t) => {
    withBase(t);
    const page = loadPage([podProduct()]);
    const metadata = await page.generateMetadata(request(locale));
    const { Pod, ProductSeo } = messagesOf(locale);
    const name = podProduct().attributes.name;
    assert.equal(
      metadata.title,
      Pod.Product.Metadata.title.replace("{name}", name)
    );
    const layout = await page.default(request(locale));
    const [head] = layout.props.children;
    for (const text of [
      metadata.title,
      metadata.description,
      metadata.openGraph.description,
      head.props.structuredData.description
    ])
      assert.doesNotMatch(text, /купит|купить|знижк|скидк/i, text);
    assert.equal(ProductSeo.types.pod, undefined);
  });
}

test("a product of another category is not found through the pod route", async () => {
  const page = loadPage([
    podProduct({ category: relation({ name: "accessory" }) })
  ]);
  await assert.rejects(page.default(request("uk")), { digest: "NF" });
  await assert.rejects(page.generateMetadata(request("uk")), {
    digest: "NF"
  });
  await assert.rejects(page.default(request("uk", "404-none")), {
    digest: "NF"
  });
});

test("the page offers compatible cartridges and no companion block", async () => {
  const CompatibleParts = () => null;
  const CompanionProducts = () => null;
  const page = loadPage([podProduct()], {
    "@/componets/organisms": { CompatibleParts, CompanionProducts }
  });
  const layout = await page.default(request("uk"));
  const body = layout.props.children[2];
  assert.equal(body.props.category, "pod");
  const types = elementsOf(body.props.compatibleParts).map((n) => n.type);
  assert.ok(types.includes(CompatibleParts));
  assert.ok(!types.includes(CompanionProducts));
  assert.equal(
    body.props.data.attributes.details[0].key,
    messagesOf("uk").Pod.Specs.labels.battery
  );
});

test("colour variants of one pod link to the same cartridge", async () => {
  const cartridge = {
    name: "Elf Bar ELFX cartridge",
    fit: "Fits ELFX",
    inStock: true,
    imageUrl: null,
    compositeId: "302-elfx-cartridge",
    href: "/uk/pod/kartrydzhi/elf-bar/302-elfx-cartridge"
  };
  const asked = [];
  const { CompatibleParts } = createLoader({
    "@/lib/compatibleParts": {
      loadCompatibleParts: async (compositeId) => {
        asked.push(compositeId);
        return [cartridge];
      }
    },
    "next-intl/server": {
      getTranslations: async (options) => translations(options)
    }
  })(resolve(src, "componets/organisms/CompatibleParts/index.tsx"));
  const render = async (compositeId) =>
    renderToStaticMarkup(await CompatibleParts({ compositeId, locale: "uk" }));
  const black = await render("301-elfx-black");
  const white = await render("303-elfx-white");
  assert.deepEqual(asked, ["301-elfx-black", "303-elfx-white"]);
  for (const html of [black, white]) {
    assert.ok(html.includes(`<a href="${cartridge.href}"`));
    assert.ok(!html.includes("<button"));
    assert.ok(!html.includes("грн"));
  }
});

test("the pod product query selects the category and every typed spec", () => {
  const { GET_POD_PRODUCT_BY_COMPOSITE_ID_QUERY } = createLoader({})(
    resolve(src, "query/podProduct.ts")
  );
  const query = print(GET_POD_PRODUCT_BY_COMPOSITE_ID_QUERY).replace(
    /\s+/g,
    " "
  );
  assert.match(query, /category \{ data \{ id attributes \{ name \} \} \}/);
  assert.match(query, /currentProduct \{ pod \{ data \{ attributes \{/);
  assert.ok(!query.includes("ComponentProductsPod"));
  for (const field of [
    "batteryMah",
    "powerW",
    "cartridgeMl",
    "resistanceOhm",
    "supportedOhm",
    "activation",
    "screen",
    "airflow",
    "drawType",
    "charging",
    "series",
    "compatibleSeries",
    "kit"
  ]) {
    assert.ok(query.includes(field), field);
  }
});

for (const locale of ["uk", "ru"]) {
  test(`the 18+ line renders on a pod product page and not on another category in ${locale}`, async () => {
    const messages = messagesOf(locale);
    const { ProductOverview } = createLoader({
      "next-intl": {
        useTranslations: (namespace) =>
          createTranslator({ locale, messages, namespace })
      },
      "@/componets/atoms": {
        Typography: () => null,
        Icon: () => null
      },
      "@/componets/molecules/Colors": { Colors: () => null },
      "@/componets/molecules/Price": { Price: () => null },
      "@/componets/molecules/ProductAvailability": {
        ProductAvailability: () => null
      },
      "@/componets/molecules/Weights": { Weights: () => null },
      "@/componets/organisms/ProductActions": { ProductActions: () => null },
      "@/componets/organisms/RangesTaste": { RangesTaste: () => null },
      "@/componets/atoms/Icon": { Icon: () => null },
      "@/utils/navigation": {
        Link: ({ href, children }) =>
          React.createElement("a", { href }, children)
      }
    })(resolve(src, "componets/organisms/ProductOverview/index.tsx"));

    const page = loadPage([podProduct()]);
    const layout = await page.default(request(locale));
    const { data } = layout.props.children[2].props;
    const html = (attributes) =>
      renderToStaticMarkup(
        React.createElement(ProductOverview, { data: attributes, id: "1" })
      );
    assert.ok(html(data.attributes).includes(messages.Delivery.adultsOnly));
    assert.ok(
      !html({
        ...data.attributes,
        category: relation({ name: "bong" })
      }).includes(messages.Delivery.adultsOnly)
    );
  });
}

for (const locale of ["uk", "ru"]) {
  test(`the returns trust point states the real rule only on non-returnable accessory cards in ${locale}`, () => {
    const messages = messagesOf(locale);
    const { ProductOverview } = createLoader({
      "next-intl": {
        useTranslations: (namespace) =>
          createTranslator({ locale, messages, namespace })
      },
      "@/componets/atoms": {
        Typography: () => null,
        Icon: () => null
      },
      "@/componets/molecules/Colors": { Colors: () => null },
      "@/componets/molecules/Price": { Price: () => null },
      "@/componets/molecules/ProductAvailability": {
        ProductAvailability: () => null
      },
      "@/componets/molecules/Weights": { Weights: () => null },
      "@/componets/organisms/ProductActions": { ProductActions: () => null },
      "@/componets/organisms/RangesTaste": { RangesTaste: () => null },
      "@/componets/atoms/Icon": { Icon: () => null },
      "@/utils/navigation": {
        Link: ({ href, children }) =>
          React.createElement("a", { href }, children)
      }
    })(resolve(src, "componets/organisms/ProductOverview/index.tsx"));

    const card = (category, type) =>
      renderToStaticMarkup(
        React.createElement(ProductOverview, {
          id: "1",
          data: {
            name: "Product",
            numberOf: 5,
            compositeId: "7-product",
            category: relation({ name: category }),
            type: relation({ slugType: type }),
            brand: relation({ slug: "brand" })
          }
        })
      );
    const { returns, returnsDefectOnly } = messages.Delivery.trust;
    assert.equal(typeof returnsDefectOnly, "string");
    assert.notEqual(returnsDefectOnly, returns);

    const label = (text) => `href="/returns">${text}</a>`;
    const mouthpiece = card("accessory", "personalni-mundshtuki");
    assert.ok(mouthpiece.includes(label(returnsDefectOnly)));
    assert.ok(!mouthpiece.includes(returns));

    for (const html of [
      card("accessory", "chasha"),
      card("pod", "pod-systemy")
    ]) {
      assert.ok(html.includes(label(returns)));
      assert.ok(!html.includes(returnsDefectOnly));
    }
    assert.ok(
      card("pod", "personalni-mundshtuki").includes(label(returns)),
      "only the accessory category switches the label"
    );
  });
}
