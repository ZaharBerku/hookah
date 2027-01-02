import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { priceData, priceServer } from "./support/category-prices.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { createTranslator } = appRequire("next-intl");
const { ApolloError } = appRequire("@apollo/client/errors");
const { print } = appRequire("graphql");

const BASE = "https://hookahstore.com.ua";
const LOCALES = ["uk", "ru"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const NOT_FOUND = new Error("NEXT_NOT_FOUND");

const Head = () => null;
const Breadcrumb = () => null;
const SectionFAQ = () => null;
const SectionArticles = () => null;
const ProductsPage = () => null;
const BrandPage = () => null;

const rejection = () =>
  new ApolloError({
    graphQLErrors: [
      {
        message: 'Field "bong" is not defined',
        extensions: { code: "BAD_USER_INPUT" }
      }
    ]
  });

const STORM = {
  id: "1",
  attributes: { name: "Storm", slug: "storm-hookah", logo: { data: null } }
};

const connection = (total) => ({
  data: [],
  meta: {
    pagination: {
      page: 1,
      pageSize: 24,
      pageCount: Math.ceil(total / 24),
      total
    }
  }
});

const strapi =
  ({
    total = 0,
    brands = [],
    totals = {},
    filter = null,
    logo = null,
    types = null
  } = {}) =>
  ({ query, variables }) => {
    const operation = query.definitions.find(
      ({ kind }) => kind === "OperationDefinition"
    ).name.value;
    const answers = {
      GetProductsQuery: () => ({ products: connection(total) }),
      GetProductsRange: () => ({
        products: connection(0),
        counted: connection(total)
      }),
      GetCategoryMinPrice: () => priceData(),
      GetBrandsBySlugType: () => ({ brands: { data: brands } }),
      GetBrandBySlug: () => ({
        brands: {
          data: brands.filter(
            ({ attributes }) => attributes.slug === variables.slug
          )
        }
      }),
      GetTypes: () => ({
        types: {
          data: types
            ? types.map((slugType) => ({
                id: slugType,
                attributes: { slugType, name: slugType }
              }))
            : logo
              ? [
                  {
                    attributes: {
                      logo: { data: { attributes: { url: logo } } }
                    }
                  }
                ]
              : []
        }
      }),
      GetFilterQuery: () => ({
        filters: { data: filter ? [{ attributes: { filter } }] : [] },
        brands: { data: [] }
      }),
      BongTotals: () =>
        Object.fromEntries(
          Object.keys(variables)
            .filter((key) => key !== "locale")
            .map((key) => [key, connection(totals[key] ?? 0)])
        )
    };
    assert.ok(answers[operation], `unexpected query ${operation}`);
    return { data: answers[operation]() };
  };

const oldSchema = (options) => (request) => {
  if (JSON.stringify(request.variables).includes("currentProduct")) {
    throw rejection();
  }
  return strapi(options)(request);
};

const loadRoute = (route, answer = strapi(), calls = []) => {
  const cachedQuery = async (request) => {
    calls.push(request);
    return answer(request);
  };
  const load = createLoader({
    "@/componets/molecules/Head": { Head },
    "@/componets/molecules/Breadcrumb": { Breadcrumb },
    "@/componets/organisms/SectionFAQ": { SectionFAQ },
    "@/componets/organisms/SectionArticles": { SectionArticles },
    "@/componets/pages/ProductsPage": { ProductsPage },
    "@/componets/pages/BrandPage": { BrandPage },
    "next-intl/server": {
      getMessages: async ({ locale }) => messages[locale],
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({ locale, namespace, messages: messages[locale] })
    },
    "next/navigation": {
      notFound: () => {
        throw NOT_FOUND;
      },
      redirect: (url) => {
        throw Object.assign(new Error("NEXT_REDIRECT"), { url });
      }
    },
    "@/lib/server": {
      ...priceServer(async (request) => (await cachedQuery(request)).data),
      cachedQuery,
      getCachedQuery: ({ params, query, variables }) =>
        cachedQuery({
          query,
          variables: { locale: params.locale, ...variables }
        })
    }
  });
  return load(resolve(src, `app/[locale]/${route}/page.tsx`));
};

const BRAND_HEADINGS = {
  uk: {
    bonhy: "Бонги",
    hryndery: "Гриндери",
    trubky: "Трубки для куріння",
    shlify: "Шліфи та чаші",
    sitky: "Сітки",
    "papir-ta-konusy": "Папір і конуси",
    vaporaizery: "Вапорайзери"
  },
  ru: {
    bonhy: "Бонги",
    hryndery: "Гриндеры",
    trubky: "Трубки для курения",
    shlify: "Шлифы и чаши",
    sitky: "Сеточки",
    "papir-ta-konusy": "Бумага и конусы",
    vaporaizery: "Вапорайзеры"
  }
};
const BRAND_TITLE_END = {
  uk: " — купити | Hookah Store",
  ru: " — купить | Hookah Store"
};

const HUB = "bong";
const TYPE = "bong/[type]";
const BRAND = "bong/[type]/[brand]";

const withBase = (t) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
};

const request = (locale, params = {}, searchParams = {}) => ({
  params: { locale, ...params },
  searchParams
});

const elements = (tree) => [tree.props.children].flat(Infinity).filter(Boolean);

const find = (tree, type) =>
  elements(tree).find((element) => element.type === type);

const NOINDEX = { index: false, follow: true };

const alternates = (locale, path, suffix = "") => ({
  canonical: `${BASE}/${locale}/${path}${suffix}`,
  languages: {
    uk: `${BASE}/uk/${path}${suffix}`,
    ru: `${BASE}/ru/${path}${suffix}`,
    "x-default": `${BASE}/uk/${path}${suffix}`
  }
});

for (const locale of LOCALES) {
  const { Bong } = messages[locale];

  test(`hub metadata is its own canonical and noindex only when empty in ${locale}`, async (t) => {
    withBase(t);
    const empty = await loadRoute(HUB).generateMetadata(request(locale));
    assert.equal(empty.title, Bong.Metadata.title);
    assert.equal(empty.description, Bong.Metadata.description);
    assert.deepEqual(empty.alternates, alternates(locale, "bong"));
    assert.deepEqual(empty.robots, NOINDEX);
    assert.equal(empty.openGraph.url, `${BASE}/${locale}/bong`);
    assert.equal(empty.openGraph.title, empty.title);

    const filled = await loadRoute(HUB, strapi({ total: 3 })).generateMetadata(
      request(locale)
    );
    assert.equal(filled.robots, undefined);
  });

  test(`hub later and filtered pages get the right canonical in ${locale}`, async (t) => {
    withBase(t);
    const route = loadRoute(HUB, strapi({ total: 30 }));
    const second = await route.generateMetadata(
      request(locale, {}, { page: "2" })
    );
    assert.deepEqual(second.alternates, alternates(locale, "bong", "?page=2"));
    const suffix = messages[locale].Pagination.pageSuffix.replace("{page}", 2);
    assert.ok(second.title.endsWith(` ${suffix} | Hookah Store`), second.title);

    const filtered = await route.generateMetadata(
      request(locale, {}, { "currentProduct.bong.material.in": "glass" })
    );
    assert.deepEqual(filtered.alternates, alternates(locale, "bong"));
    assert.equal(filtered.title, Bong.Metadata.title);
  });

  test(`hub renders its FAQ data and type tiles, without brands or articles, in ${locale}`, async () => {
    const calls = [];
    const route = loadRoute(
      HUB,
      strapi({ types: ["trubky", "chasha", "bonhy"] }),
      calls
    );
    const tree = await route.default(request(locale));

    const { structuredData } = find(tree, Head).props;
    assert.equal(structuredData["@type"], "FAQPage");
    assert.equal(structuredData.mainEntity.length, Bong.Main.faq.length);
    assert.deepEqual(
      find(tree, Breadcrumb).props.items.map(({ path }) => path),
      [`/${locale}`, `/${locale}/bong`]
    );

    const { props } = find(tree, ProductsPage);
    assert.equal(props.label, Bong.title);
    assert.deepEqual(
      props.list.map(({ attributes }) => attributes.slugType),
      ["bonhy", "trubky"]
    );
    assert.equal(props.category, "bong");
    assert.equal(props.type, undefined);
    assert.equal(props.initialList.pagination.total, 0);
    const typesRequest = calls.find(
      ({ query }) =>
        query.definitions[0].name?.value === "GetTypes" &&
        /products/.test(print(query))
    );
    assert.deepEqual(typesRequest.variables, { locale, category: "bong" });

    assert.equal(find(tree, SectionFAQ).props.nameTranslations, "Bong.Main");
    assert.equal(find(tree, SectionArticles), undefined);
  });

  test(`a later hub page numbers its heading in ${locale}`, async () => {
    const tree = await loadRoute(HUB, strapi({ total: 30 })).default(
      request(locale, {}, { page: "2" })
    );
    const suffix = messages[locale].Pagination.pageSuffix.replace("{page}", 2);
    assert.equal(
      find(tree, ProductsPage).props.label,
      `${Bong.title} ${suffix}`
    );
  });

  test(`type metadata uses the type texts and is noindex when empty in ${locale}`, async (t) => {
    withBase(t);
    const params = { type: "bonhy" };
    const calls = [];
    const empty = await loadRoute(TYPE, strapi(), calls).generateMetadata(
      request(locale, params)
    );
    assert.equal(empty.title, Bong.Types.bonhy.Metadata.title);
    assert.equal(empty.description, Bong.Types.bonhy.Metadata.description);
    assert.deepEqual(empty.alternates, alternates(locale, "bong/bonhy"));
    assert.deepEqual(empty.robots, NOINDEX);
    assert.equal(empty.openGraph.url, `${BASE}/${locale}/bong/bonhy`);
    const listing = calls.find(({ variables }) => variables.filters?.type);
    assert.deepEqual(listing.variables.filters.type, {
      slugType: { eq: "bonhy" }
    });

    const filled = await loadRoute(
      TYPE,
      strapi({ total: 30 })
    ).generateMetadata(request(locale, params, { page: "2" }));
    assert.equal(filled.robots, undefined);
    assert.deepEqual(
      filled.alternates,
      alternates(locale, "bong/bonhy", "?page=2")
    );
  });

  test(`type metadata always has an image in ${locale}`, async (t) => {
    withBase(t);
    const params = { type: "hryndery" };
    const { SITE_OPEN_GRAPH_IMAGES } = createLoader({})(
      resolve(src, "utils/seo/openGraph.ts")
    );
    const plain = await loadRoute(TYPE).generateMetadata(
      request(locale, params)
    );
    assert.deepEqual(plain.openGraph.images, SITE_OPEN_GRAPH_IMAGES);
    for (const image of plain.openGraph.images) assert.ok(image.url);

    const logo = "https://cdn.example/grinder.webp";
    const own = await loadRoute(TYPE, strapi({ logo })).generateMetadata(
      request(locale, params)
    );
    assert.equal(own.openGraph.images.length, 1);
    assert.equal(own.openGraph.images[0].url, logo);
  });

  test(`the bongs type page links brands and reads no landing totals in ${locale}`, async () => {
    const calls = [];
    const route = loadRoute(TYPE, strapi({ brands: [STORM] }), calls);
    const tree = await route.default(request(locale, { type: "bonhy" }));

    const { structuredData } = find(tree, Head).props;
    assert.equal(structuredData["@type"], "FAQPage");
    assert.equal(structuredData.mainEntity.length, Bong.Types.bonhy.faq.length);
    assert.deepEqual(
      find(tree, Breadcrumb).props.items.map(({ path }) => path),
      [`/${locale}`, `/${locale}/bong`, `/${locale}/bong/bonhy`]
    );

    const { props } = find(tree, ProductsPage);
    assert.equal(props.label, Bong.Types.bonhy.title);
    assert.equal(props.category, "bong");
    assert.equal(props.type, "bonhy");
    assert.deepEqual(props.list, [STORM]);
    assert.equal(props.defaultPageFilter, "bong:bonhy");
    assert.equal(
      calls.some(({ variables }) => "t0" in variables),
      false
    );
    assert.equal(
      find(tree, SectionFAQ).props.nameTranslations,
      "Bong.Types.bonhy"
    );

    const brands = calls.find(({ variables }) => variables.slugType);
    assert.deepEqual(brands.variables, {
      locale,
      slugType: "bonhy",
      category: "bong"
    });
  });

  test(`an empty bongs type page shows no brands in ${locale}`, async () => {
    const tree = await loadRoute(TYPE).default(
      request(locale, { type: "bonhy" })
    );
    assert.equal(find(tree, ProductsPage).props.list, null);
  });

  test(`unknown types are not found in ${locale}`, async () => {
    for (const type of ["foo", "toString"]) {
      for (const [path, params] of [
        [TYPE, { type }],
        [BRAND, { type, brand: "storm-hookah" }]
      ]) {
        const calls = [];
        const route = loadRoute(path, strapi({ brands: [STORM] }), calls);
        const notFound = (error) => error === NOT_FOUND;
        await assert.rejects(route.default(request(locale, params)), notFound);
        await assert.rejects(
          route.generateMetadata(request(locale, params)),
          notFound
        );
        // Filter record answers are kept even without a record, so only known pages may ask.
        assert.deepEqual(calls, [], `${path} ${type}`);
      }
    }
  });

  test(`an unknown brand is not found in ${locale}`, async () => {
    const route = loadRoute(BRAND, strapi({ brands: [STORM] }));
    const params = { type: "bonhy", brand: "nobody" };
    const notFound = (error) => error === NOT_FOUND;
    await assert.rejects(route.default(request(locale, params)), notFound);
    await assert.rejects(
      route.generateMetadata(request(locale, params)),
      notFound
    );
  });

  const emptyDescription = (heading) =>
    locale === "uk"
      ? `${heading}. У цьому розділі Hookah Store зараз немає товарів. Інші бренди можна переглянути в каталозі. Продаж лише особам від 18 років.`
      : `${heading}. В этом разделе Hookah Store сейчас нет товаров. Другие марки представлены в каталоге магазина. Продажа только лицам от 18 лет.`;

  test(`a filtered bong brand skips counts and keeps the age notice in ${locale}`, async (t) => {
    withBase(t);
    const route = loadRoute(BRAND, strapi({ brands: [STORM], total: 7 }));
    const metadata = await route.generateMetadata(
      request(
        locale,
        { type: "bonhy", brand: "storm-hookah" },
        { "currentProduct.bong.material.in": "glass" }
      )
    );
    assert.equal(
      metadata.description,
      locale === "uk"
        ? "Бонги бренду Storm. Ціну й наявність вказано в картці кожного товару. Доставка Новою поштою з Києва. Продаж лише особам від 18 років."
        : "Бонги Storm. Цена и наличие указаны в карточке каждого товара. Доставка Новой почтой из Киева. Продажа только лицам от 18 лет."
    );
    assert.deepEqual(metadata.robots, NOINDEX);
  });

  test(`a bong brand page gets fallback texts in ${locale}`, async (t) => {
    withBase(t);
    const params = { type: "bonhy", brand: "storm-hookah" };
    const route = loadRoute(BRAND, strapi({ brands: [STORM] }));

    const metadata = await route.generateMetadata(request(locale, params));
    assert.equal(
      metadata.title,
      `${BRAND_HEADINGS[locale].bonhy} Storm${BRAND_TITLE_END[locale]}`
    );
    assert.equal(
      metadata.description,
      emptyDescription(locale === "uk" ? "Бонги бренду Storm" : "Бонги Storm")
    );
    assert.deepEqual(
      metadata.alternates,
      alternates(locale, "bong/bonhy/storm-hookah")
    );
    assert.deepEqual(metadata.robots, NOINDEX);

    const tree = await route.default(request(locale, params));
    const { props } = find(tree, BrandPage);
    assert.equal(
      props.label,
      locale === "uk" ? "Бонги бренду Storm" : "Бонги Storm"
    );
    assert.equal(props.slugBrand, "storm-hookah");
    assert.equal(props.category, "bong");
    assert.equal(props.type, "bonhy");
    assert.equal(props.defaultPageFilter, "bong:bonhy");
    assert.deepEqual(
      find(tree, Breadcrumb).props.items.map(({ path }) => path),
      [
        `/${locale}`,
        `/${locale}/bong`,
        `/${locale}/bong/bonhy`,
        `/${locale}/bong/bonhy/storm-hookah`
      ]
    );
    assert.deepEqual(
      elements(tree)
        .filter(({ type }) => type === Head)
        .map(({ props }) => props.structuredData?.["@type"])
        .filter((type) => type !== undefined && type !== "ItemList"),
      []
    );
    assert.equal(find(tree, SectionFAQ), undefined);
  });

  test(`the store's own brand page reads as items without a brand in ${locale}`, async (t) => {
    withBase(t);
    const params = { type: "shlify", brand: "hookah-store" };
    const route = loadRoute(
      BRAND,
      strapi({
        brands: [
          {
            id: "2",
            attributes: {
              name: "Hookah Store",
              slug: "hookah-store",
              logo: { data: null }
            }
          }
        ]
      })
    );
    const unbranded = messages[locale].Unbranded;
    const heading = `${BRAND_HEADINGS[locale].shlify} ${unbranded.inline}`;

    const metadata = await route.generateMetadata(request(locale, params));
    assert.equal(metadata.title, `${heading}${BRAND_TITLE_END[locale]}`);
    assert.equal(metadata.description, emptyDescription(heading));
    assert.doesNotMatch(metadata.description, /Hookah Store[^:]*Hookah Store/);

    const tree = await route.default(request(locale, params));
    assert.equal(find(tree, BrandPage).props.label, heading);
    assert.equal(
      find(tree, Breadcrumb).props.items.at(-1).name,
      unbranded.name
    );
  });

  test(`bong brand pages of different types get their own title and heading in ${locale}`, async (t) => {
    withBase(t);
    const seen = { titles: new Set(), headings: new Set() };
    for (const type of Object.keys(BRAND_HEADINGS[locale])) {
      const params = { type, brand: "storm-hookah" };
      const route = loadRoute(BRAND, strapi({ brands: [STORM] }));
      const titleBase = `${BRAND_HEADINGS[locale][type]} Storm`;
      const heading =
        locale === "uk" && type === "bonhy" ? "Бонги бренду Storm" : titleBase;
      const { title, openGraph } = await route.generateMetadata(
        request(locale, params)
      );
      assert.equal(title, `${titleBase}${BRAND_TITLE_END[locale]}`, type);
      assert.equal(openGraph.title, title, type);
      const tree = await route.default(request(locale, params));
      assert.equal(find(tree, BrandPage).props.label, heading, type);
      assert.notEqual(title, heading, type);
      seen.titles.add(title);
      seen.headings.add(heading);
    }
    assert.equal(seen.titles.size, 7);
    assert.equal(seen.headings.size, 7);
  });

  test(`a later bong brand page numbers its title and heading in ${locale}`, async (t) => {
    withBase(t);
    const params = { type: "hryndery", brand: "storm-hookah" };
    const route = loadRoute(BRAND, strapi({ brands: [STORM], total: 30 }));
    const suffix = messages[locale].Pagination.pageSuffix.replace("{page}", 2);
    const first = await route.default(request(locale, params, {}));
    const heading = find(first, BrandPage).props.label;
    assert.doesNotMatch(heading, /купи|купу|грн/iu);
    const second = request(locale, params, { page: "2" });
    const tree = await route.default(second);
    assert.equal(find(tree, BrandPage).props.label, `${heading} ${suffix}`);
    const { title } = await route.generateMetadata(second);
    assert.equal(title, `${heading} ${suffix} | Hookah Store`);
  });

  test(`bong listings know on the server whether they have a filter in ${locale}`, async (t) => {
    const error = t.mock.method(console, "error", () => {});
    const { brandFiltersForPage } = createLoader({})(
      resolve(src, "utils/catalog/filterBrands.ts")
    );
    const cases = [
      [HUB, {}, ProductsPage, "/bong", undefined],
      [TYPE, { type: "bonhy" }, ProductsPage, "/bong/bonhy", "bonhy"],
      [TYPE, { type: "hryndery" }, ProductsPage, "/bong/hryndery", "hryndery"],
      [
        BRAND,
        { type: "bonhy", brand: "storm-hookah" },
        BrandPage,
        "/bong/bonhy",
        "bonhy"
      ]
    ];
    for (const [path, params, Page, page, type] of cases) {
      for (const [options, missing] of [
        [{}, true],
        [{ filter: [{ generalName: "price.between" }] }, false]
      ]) {
        const calls = [];
        const route = loadRoute(
          path,
          strapi({ brands: [STORM], ...options }),
          calls
        );
        const tree = await route.default(request(locale, params));
        assert.equal(find(tree, Page).props.filterMissing, missing, path);
        const reads = calls.filter(
          ({ query }) =>
            query.definitions.find(({ kind }) => kind === "OperationDefinition")
              .name.value === "GetFilterQuery"
        );
        assert.equal(reads.length, 1, path);
        assert.equal(
          JSON.stringify(reads[0].variables),
          JSON.stringify({
            locale,
            page,
            brandFilters: brandFiltersForPage(page, type, undefined)
          }),
          path
        );
      }
      const failing = (request) => {
        if ("brandFilters" in request.variables) {
          throw new Error("fetch failed");
        }
        return strapi({ brands: [STORM] })(request);
      };
      const tree = await loadRoute(path, failing).default(
        request(locale, params)
      );
      assert.equal(find(tree, Page).props.filterMissing, false, path);
    }
    assert.equal(error.mock.callCount(), cases.length);
  });

  test(`pages work against a Strapi without the bong fields in ${locale}`, async (t) => {
    withBase(t);
    const warn = t.mock.method(console, "warn", () => {});
    const error = t.mock.method(console, "error", () => {});
    const filter = { "currentProduct.bong.material.in": "glass,acrylic" };
    for (const [path, params, searchParams] of [
      [HUB, {}, {}],
      [HUB, {}, filter],
      [TYPE, { type: "bonhy" }, {}],
      [TYPE, { type: "bonhy" }, filter],
      [TYPE, { type: "hryndery" }, {}],
      [BRAND, { type: "bonhy", brand: "storm-hookah" }, {}]
    ]) {
      const brands = path === BRAND ? [STORM] : [];
      const route = loadRoute(path, oldSchema({ brands }));
      await route.default(request(locale, params, { ...searchParams }));
      const metadata = await route.generateMetadata(
        request(locale, params, { ...searchParams })
      );
      assert.deepEqual(metadata.robots, NOINDEX, path);
    }
    await assert.rejects(
      loadRoute(BRAND, oldSchema()).default(
        request(locale, { type: "bonhy", brand: "storm-hookah" })
      ),
      (thrown) => thrown === NOT_FOUND
    );

    // Only the bongs price table reads lists by bong fields: two per bongs page render.
    assert.equal(warn.mock.callCount(), 4);
    for (const { arguments: args } of warn.mock.calls)
      assert.match(
        args.join(" "),
        /rejected the landing filter currentProduct\.bong\.(percolator|iceNotches)=true/
      );
    assert.equal(error.mock.callCount(), 0);
  });
}
