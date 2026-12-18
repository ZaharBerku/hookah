import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { runInThisContext } from "node:vm";
import ts from "typescript";

import { createLoader } from "./support/load-tsx.mjs";
import { isNotFound } from "./support/next-store.mjs";
import { reviewsStub } from "./support/reviews-stub.mjs";

const src = fileURLToPath(new URL("../src/", import.meta.url));
const require = createRequire(import.meta.url);
const { NextRequest } = require("next/server");
const { renderToStaticMarkup } = require("react-dom/server");
const { Breadcrumb } = createLoader({
  "@/componets/atoms/Icon": { Icon: () => null }
})(resolve(src, "componets/molecules/Breadcrumb/index.tsx"));
const { createTranslator } = require("next-intl");

const relation = (attributes) => ({ data: { attributes } });
const fixture = (category, type) => ({
  attributes: {
    category: relation({ name: category }),
    type: type ? relation({ slugType: type }) : null,
    brand: relation({ name: "Test Brand", slug: "test-brand" }),
    compositeId: "123-test-product",
    name: "Test Product",
    price: 700,
    previewImage: relation({ url: "https://images.example/product.png" })
  }
});

const load = (file, mocks = {}) => {
  const filename = resolve(src, file);
  const module = { exports: {} };
  const localRequire = (specifier) => {
    if (Object.hasOwn(mocks, specifier)) return mocks[specifier];
    const layer = specifier.match(/^(@\/componets\/[^/]+)\//)?.[1];
    if (layer && Object.hasOwn(mocks, layer)) return mocks[layer];
    if (specifier.startsWith("@/")) {
      return load(`${specifier.slice(2)}.ts`, mocks);
    }
    if (specifier.startsWith(".") && specifier.endsWith(".json")) {
      return require(resolve(dirname(filename), specifier));
    }
    if (specifier.startsWith(".")) {
      return load(resolve(dirname(filename), `${specifier}.ts`), mocks);
    }
    return require(specifier);
  };
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    fileName: filename,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true
    }
  });
  runInThisContext(`(function(require,module,exports){${outputText}\n})`, {
    filename
  })(localRequire, module, module.exports);
  return module.exports;
};

const requests = (products) => ({
  productReadSettings: () => ({}),
  getCachedQuery: async ({ variables }) => ({
    data: {
      products: {
        data: products.filter(
          ({ attributes }) => attributes.compositeId === variables.compositeId
        )
      }
    }
  })
});

const storeMessages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(resolve(src, "../messages", `${locale}.json`), "utf8")
    )
  ])
);
const fillText = (template, values) =>
  template.replace(/\{(\w+)\}/g, (match, key) => values[key] ?? match);
const productTypePhrase = (locale, category, type) => {
  const entry = storeMessages[locale].ProductSeo.types[category];
  return typeof entry === "string" ? entry : entry[type];
};

const loadProduct = (category, products) =>
  load(
    `app/[locale]/${category}/${["accessory", "coal", "bong", "pod"].includes(category) ? "[type]/" : ""}[brand]/[${category}Id]/page.tsx`,
    {
      "@/lib/server": requests(products),
      "@/lib/reviews": reviewsStub(),
      "@/componets/organisms/CompatibleParts": { CompatibleParts: () => null },
      "@/componets/organisms/CompanionProducts": {
        CompanionProducts: () => null
      },
      "@/componets/organisms/JointFit": {
        JointFit: () => null,
        JointFitNote: () => null
      },
      "@/lib/jointFit": { loadJointSource: async () => null },
      "@/lib/compatibleParts": {
        loadCompatibleParts: async () => [{ compositeId: "9-ring" }]
      },
      "@/lib/catalogProducts": { loadTobaccoBrandProducts: async () => [] },
      "@/componets/pages": {
        HookahProductPage: () => null,
        AccessoryProductPage: () => null,
        TobaccoProductPage: () => null
      },
      "@/componets/molecules": { Head: () => null, Breadcrumb },
      "@/utils/helpers": {
        checkImageFormat: load("utils/helpers/checkImageFormat.ts")
          .checkImageFormat,
        getLocale: ({ locale }) => locale,
        isInStock: load("utils/helpers/stock.ts").isInStock
      },
      "next-intl/server": {
        getTranslations: async ({ locale, namespace }) =>
          ["Nav", "Breadcrumb", "A11y"].includes(namespace)
            ? createTranslator({
                locale,
                namespace,
                messages: JSON.parse(
                  readFileSync(
                    resolve(src, "../messages", `${locale}.json`),
                    "utf8"
                  )
                )
              })
            : (key, values) =>
                key === "title" && values?.name
                  ? `${values.name} | Store SEO title`
                  : key,
        getMessages: async ({ locale }) => storeMessages[locale],
        unstable_setRequestLocale: () => {}
      }
    }
  );

const args = (category, locale, id = "123-test-product") => ({
  params: {
    locale,
    type: "wrong-type",
    brand: "wrong-brand",
    [`${category}Id`]: id
  }
});

test("robots allows noindex routes and their queries while blocking other queries", () => {
  const {
    rules: [rules]
  } = load("app/robots.ts").default();
  const canCrawl = (path) => {
    const matches = (pattern) =>
      new RegExp(
        `^${pattern.replace(/[.?]/g, "\\$&").replaceAll("*", ".*")}`
      ).test(path);
    const longest = (patterns = []) =>
      Math.max(
        -1,
        ...patterns.filter(matches).map((pattern) => pattern.length)
      );
    return longest(rules.allow) >= longest(rules.disallow);
  };

  for (const locale of ["uk", "ru"]) {
    for (const route of ["cart", "cart/checkout", "search", "favorites"]) {
      const path = `/${locale}/${route}`;
      assert.equal(canCrawl(path), true, path);
      for (const query of ["?seach=test&sort=price", "/?seach=test"]) {
        assert.equal(canCrawl(path + query), true, path + query);
      }
    }
    assert.equal(canCrawl(`/${locale}/search-other?sort=price`), false);
    assert.equal(canCrawl(`/${locale}/coal?sort=price`), false);
    assert.equal(canCrawl(`/${locale}/coal`), true);
  }
  for (const route of ["cart", "cart/checkout", "search", "favorites"]) {
    const page = load(`app/[locale]/${route}/page.tsx`, {
      "@/componets/pages": {},
      "@/componets/molecules": { Breadcrumb },
      "next-intl/server": {}
    });
    assert.deepEqual(page.metadata.robots, { index: false, follow: true });
  }
  assert.equal(canCrawl("/404"), false);
  assert.equal(canCrawl("/500"), false);
});

test("a part with a reserved character in its type has the same canonical URL as its storefront link", async () => {
  const products = [fixture("accessory", "tray-series#2?finish=50%")];
  const page = loadProduct("accessory", products);
  const sitemap = load("app/sitemapProducts.ts").default(products);
  const { getProductPath, getProductHref } = load("utils/seo/productPath.ts");
  const { productUrl } = load("utils/seo/productRoute.ts");
  const path = getProductPath(products[0].attributes);
  const { baseUrl } = load("utils/seo/alternates.ts");
  for (const locale of ["uk", "ru"]) {
    const expected = productUrl(locale, path);
    const absolute = baseUrl() + expected;
    const metadata = await page.generateMetadata(args("accessory", locale));
    assert.equal(metadata.alternates.canonical, absolute);
    assert.equal(metadata.alternates.languages[locale], absolute);
    assert.equal(metadata.openGraph.url, absolute);
    assert.ok(sitemap.some((entry) => entry.url === absolute));
    assert.equal(
      "/" + locale + getProductHref(products[0].attributes),
      expected
    );
    const layout = await page.default(args("accessory", locale));
    assert.equal(
      layout.props.children[0].props.structuredData.offers.url,
      absolute
    );
    assert.equal(layout.props.children[1].props.items.at(-1).path, expected);
  }
});

for (const [category, type] of [
  ["accessory", "chasha"],
  ["coal", "kokosove"],
  ["bong", "bonhy"]
]) {
  test(`${category} metadata uses the product path emitted by the sitemap`, async (t) => {
    const base = "https://seo.example";
    const previousBase = process.env.NEXT_PUBLIC_BASE_URL;
    process.env.NEXT_PUBLIC_BASE_URL = base;
    t.after(() => {
      if (previousBase === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
      else process.env.NEXT_PUBLIC_BASE_URL = previousBase;
    });
    const products = [fixture(category, type)];
    const sitemap = load("app/sitemapProducts.ts").default([
      ...products,
      fixture(category, null)
    ]);
    assert.equal(sitemap.length, 2);
    const page = loadProduct(category, products);
    const path = `/${category}/${type}/test-brand/123-test-product`;
    for (const locale of ["uk", "ru"]) {
      const url = `${base}/${locale}${path}`;
      const metadata = await page.generateMetadata(args(category, locale));
      assert.equal(metadata.alternates.canonical, url);
      assert.deepEqual(metadata.alternates.languages, {
        uk: `${base}/uk${path}`,
        ru: `${base}/ru${path}`,
        "x-default": `${base}/uk${path}`
      });
      assert.equal(metadata.openGraph.url, url);
      assert.ok(sitemap.some((entry) => entry.url === url));

      const layout = await page.default(args(category, locale));
      const { structuredData } = layout.props.children[0].props;
      assert.equal(layout.props.children[0].props.breadcrumbsJsonLd, undefined);
      const html = renderToStaticMarkup(layout.props.children[1]);
      const breadcrumbsJsonLd = JSON.parse(
        html.match(
          /<script type="application\/ld\+json">([\s\S]*?)<\/script>/
        )[1]
      );
      assert.equal(structuredData["@type"], "Product");
      assert.equal(structuredData.offers.url, url);
      assert.equal(breadcrumbsJsonLd["@type"], "BreadcrumbList");
      assert.equal(
        breadcrumbsJsonLd.itemListElement[2].item,
        `${base}/${locale}/${category}/${type}`
      );
      assert.equal(
        breadcrumbsJsonLd.itemListElement[3].item,
        `${base}/${locale}/${category}/${type}/test-brand`
      );
      assert.equal(breadcrumbsJsonLd.itemListElement[4].item, url);
    }
  });

  test(`${category} rejects unavailable IDs and incomplete product paths`, async () => {
    const product = fixture(category, type);
    const cases = [
      [[product], "unknown"],
      [[fixture("tobacco", null)], "123-test-product"],
      [
        [fixture(category === "accessory" ? "coal" : "accessory", type)],
        "123-test-product"
      ],
      [[fixture(category, null)], "123-test-product"],
      [
        [{ attributes: { ...product.attributes, brand: null } }],
        "123-test-product"
      ]
    ];
    for (const [products, id] of cases) {
      const page = loadProduct(category, products);
      await assert.rejects(
        page.generateMetadata(args(category, "uk", id)),
        isNotFound
      );
      await assert.rejects(page.default(args(category, "uk", id)), isNotFound);
    }
  });
}

test("middleware handles locale routing without emitting hreflang Link headers", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ path: null });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const middleware = load("middleware.ts", {
    "@/utils/navigation": load("utils/navigation/index.ts")
  }).default;
  for (const path of [
    "/ru/search?seach=test",
    "/uk/coal/wrong-type/wrong-brand/123-test-product"
  ]) {
    const url = `https://store.example${path}`;
    const response = await middleware(new NextRequest(url));
    assert.equal(response.headers.get("Link"), null);
    assert.equal(response.headers.get("x-middleware-rewrite"), url);
  }
});

for (const category of ["hookah", "tobacco"]) {
  test(`${category} only serves products from its own category`, async () => {
    const input = args(category, "uk");
    const valid = loadProduct(category, [fixture(category, null)]);
    const metadata = await valid.generateMetadata(input);
    assert.equal(
      new URL(metadata.alternates.canonical).pathname,
      `/uk/${category}/test-brand/123-test-product`
    );
    await valid.default(input);

    for (const products of [[], [fixture("coal", "kokosove")]]) {
      const page = loadProduct(category, products);
      for (const render of [page.default, page.generateMetadata]) {
        await assert.rejects(render(input), isNotFound);
      }
    }
  });
}

test("product pages render without a preview image or gallery", async () => {
  for (const [category, type] of [
    ["hookah", null],
    ["tobacco", null],
    ["coal", "kokosove"],
    ["accessory", "chasha"],
    ["bong", "bonhy"]
  ]) {
    const product = fixture(category, type);
    product.attributes.previewImage = null;
    product.attributes.gallery = { data: [] };
    const page = loadProduct(category, [product]);
    for (const locale of ["uk", "ru"]) {
      const metadata = await page.generateMetadata(args(category, locale));
      assert.deepEqual(metadata.openGraph.images, [], category);
      const layout = await page.default(args(category, locale));
      const { structuredData } = layout.props.children[0].props;
      const slot = layout.props.children[2].props.compatibleParts;
      const ids = { compositeId: product.attributes.compositeId, locale };
      if (category === "tobacco") {
        assert.deepEqual(slot.props, ids);
      } else {
        const children = [...slot.props.children];
        if (category === "bong") {
          const { source, ...joint } = children.shift().props;
          assert.deepEqual(joint, ids);
          assert.equal(await source, null);
        }
        const [parts, companions] = children;
        assert.deepEqual(parts.props, ids);
        const { exclude, ...rest } = companions.props;
        assert.deepEqual(rest, ids);
        assert.deepEqual(await exclude, ["9-ring"]);
      }
      assert.equal(structuredData.image, undefined);
      assert.doesNotMatch(JSON.stringify(structuredData), /"image"/);
    }
  }
});

test("product pages mark stock at or below zero as out of stock", async () => {
  for (const [category, type] of [
    ["hookah", null],
    ["tobacco", null],
    ["coal", "kokosove"],
    ["accessory", "chasha"],
    ["bong", "bonhy"]
  ]) {
    for (const [numberOf, availability] of [
      [3, "https://schema.org/InStock"],
      [0, "https://schema.org/OutOfStock"],
      [-2, "https://schema.org/OutOfStock"]
    ]) {
      const product = fixture(category, type);
      product.attributes.numberOf = numberOf;
      product.attributes.price = 100;
      const page = loadProduct(category, [product]);
      const layout = await page.default(args(category, "uk"));
      const { offers } = layout.props.children[0].props.structuredData;
      assert.equal(
        offers.availability,
        availability,
        `${category} ${numberOf}`
      );
      assert.equal("eligibleQuantity" in offers, false);
    }
  }
});

for (const [category, type] of [
  ["hookah"],
  ["tobacco"],
  ["coal", "kokosove"],
  ["accessory", "chasha"],
  ["bong", "bonhy"]
]) {
  test(`${category} metadata describes the product with its price and own text`, async () => {
    const product = fixture(category, type);
    product.attributes.numberOf = 3;
    product.attributes.descriptionMarkdown =
      "## Test Product — heading\n\n**Test Product** — a shaft made of steel.\n\n- **Height:** 50 cm";
    const texts = storeMessages.uk.ProductSeo;
    const lead = [
      fillText(texts.price, { name: "Test Product", price: "700" }),
      ...(["tobacco", "bong"].includes(category) ? [texts.adult] : [])
    ].join(" ");
    const described = loadProduct(category, [product]);
    const metadata = await described.generateMetadata(args(category, "uk"));
    assert.equal(metadata.description, `${lead} A shaft made of steel.`);
    assert.equal(metadata.openGraph.description, metadata.description);
    const layout = await described.default(args(category, "uk"));
    assert.equal(
      layout.props.children[0].props.structuredData.description,
      "Test Product — a shaft made of steel."
    );

    delete product.attributes.descriptionMarkdown;
    delete product.attributes.descriptions;
    const plain = loadProduct(category, [product]);
    const fallback = await plain.generateMetadata(args(category, "uk"));
    assert.equal(fallback.description, `${lead} ${texts.details}`);
    const plainLayout = await plain.default(args(category, "uk"));
    assert.equal(
      plainLayout.props.children[0].props.structuredData.description,
      "Test Product"
    );
  });
}

test("product schema uses the plain product name and effective price on every route", async () => {
  for (const [category, type] of [
    ["hookah"],
    ["tobacco"],
    ["coal", "kokosove"],
    ["accessory", "chasha"],
    ["bong", "bonhy"]
  ]) {
    const product = fixture(category, type);
    product.attributes.discount = "9";
    const page = loadProduct(category, [product]);
    for (const locale of ["uk", "ru"]) {
      const input = args(category, locale);
      const metadata = await page.generateMetadata(input);
      assert.equal(
        metadata.title,
        fillText(storeMessages[locale].ProductSeo.titleWithType, {
          name: "Test Product",
          type: productTypePhrase(locale, category, type)
        })
      );
      assert.equal(metadata.openGraph.title, metadata.title);
      const layout = await page.default(input);
      const { structuredData } = layout.props.children[0].props;
      assert.equal(structuredData.name, product.attributes.name, category);
      assert.equal(structuredData.offers.price, 637, category);
    }
  }
});

test("bong products use their own copy, category and four-step trail", async () => {
  const product = fixture("bong", "bonhy");
  product.attributes.subtype = relation({ slug: "hlyniani" });
  const page = loadProduct("bong", [product]);
  for (const locale of ["uk", "ru"]) {
    const { ProductSeo, Breadcrumb: names } = storeMessages[locale];
    const metadata = await page.generateMetadata(args("bong", locale));
    assert.equal(
      metadata.title,
      fillText(ProductSeo.titleWithType, {
        name: "Test Product",
        type: ProductSeo.types.bong.bonhy
      })
    );
    assert.equal(
      metadata.description,
      [
        fillText(ProductSeo.outOfStock, { name: "Test Product", price: "700" }),
        ProductSeo.restockDelivery,
        ProductSeo.adult,
        ProductSeo.details
      ].join(" ")
    );

    const layout = await page.default(args("bong", locale));
    const [head, breadcrumb, body] = layout.props.children;
    assert.equal(head.props.structuredData.description, "Test Product");
    assert.deepEqual(
      breadcrumb.props.items.slice(1).map(({ name }) => name),
      [names.bong, names.bonhy, "Test Brand", "Test Product"]
    );
    assert.equal(body.props.category, "bong");
  }

  const accessory = loadProduct("accessory", [fixture("accessory", "chasha")]);
  const layout = await accessory.default(args("accessory", "uk"));
  assert.equal(layout.props.children[2].props.category, undefined);
});

test("the product template picks the variants query of its category", () => {
  const section = () => null;
  const loadTsx = createLoader({
    "@/componets/organisms": {
      ProductOverviewWithGallerySection: section,
      WrapperProduct: () => null
    }
  });
  const { Accessory } = loadTsx(
    resolve(src, "componets/templates/Accessory/index.tsx")
  );
  const { GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY } = loadTsx(
    resolve(src, "query/accessory.ts")
  );
  const { GET_BONG_BY_PRODUCT_OD_ID_QUERY } = loadTsx(
    resolve(src, "query/bongProduct.ts")
  );
  const { GET_POD_BY_PRODUCT_OD_ID_QUERY } = loadTsx(
    resolve(src, "query/podProduct.ts")
  );
  const queryFor = (category) =>
    Accessory({ data: {}, category }).props.children.props.query;

  assert.equal(queryFor(undefined), GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY);
  assert.equal(queryFor("accessory"), GET_ACCESSORY_BY_PRODUCT_OD_ID_QUERY);
  assert.equal(queryFor("bong"), GET_BONG_BY_PRODUCT_OD_ID_QUERY);
  assert.equal(queryFor("pod"), GET_POD_BY_PRODUCT_OD_ID_QUERY);

  const { AccessoryProductPage } = createLoader({
    "@/componets/templates": { Accessory }
  })(resolve(src, "componets/pages/AccessoryProductPage.tsx"));
  const page = AccessoryProductPage({ data: {}, category: "bong" });
  assert.equal(page.props.children.props.category, "bong");
});

test("the bong variants query module pulls only gql into the client bundle", () => {
  const source = readFileSync(resolve(src, "query/bongProduct.ts"), "utf8");
  assert.deepEqual(
    ts.preProcessFile(source, true, true).importedFiles.map((f) => f.fileName),
    ["@apollo/client"]
  );
  assert.match(source, /^import \{ gql \} from "@apollo\/client";$/m);
});

test("social image MIME types follow the file path", () => {
  const { checkImageFormat } = load("utils/helpers/checkImageFormat.ts");
  assert.equal(
    checkImageFormat("https://cdn.example/cover.JPG?v=1"),
    "image/jpeg"
  );
  assert.equal(checkImageFormat("/fork.jpeg#photo"), "image/jpeg");
  assert.equal(checkImageFormat("/logo.svg"), "image/svg+xml");
  assert.equal(checkImageFormat("/photo.png"), "image/png");
  assert.equal(checkImageFormat("/photo.webp"), "image/webp");
  assert.equal(checkImageFormat("/cover"), undefined);
  assert.equal(checkImageFormat(null), undefined);
});
