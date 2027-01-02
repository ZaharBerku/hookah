import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { priceData, priceServer } from "./support/category-prices.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { createTranslator } = appRequire("next-intl");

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
const SectionText = () => null;
const ProductsPage = () => null;
const BrandPage = () => null;

const ELF_BAR = {
  id: "1",
  attributes: { name: "Elf Bar", slug: "elf-bar", logo: { data: null } }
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
  ({ total = 0, brands = [], types = null, prices = {} } = {}) =>
  ({ query, variables }) => {
    const operation = query.definitions.find(
      ({ kind }) => kind === "OperationDefinition"
    ).name.value;
    const answers = {
      GetProductsQuery: () => ({ products: connection(total) }),
      GetCategoryMinPrice: () =>
        priceData(
          ...(prices[
            variables.undiscountedFilters.type?.slugType?.eq ?? "hub"
          ] ?? [])
        ),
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
          data: (types ?? []).map((slugType) => ({
            id: slugType,
            attributes: { slugType, name: slugType }
          }))
        }
      }),
      GetFilterQuery: () => ({
        filters: { data: [] },
        brands: { data: [] }
      })
    };
    assert.ok(answers[operation], `unexpected query ${operation}`);
    return { data: answers[operation]() };
  };

const loadRoute = (route, answer = strapi(), calls = []) => {
  const cachedQuery = async (request) => {
    calls.push(request);
    return answer(request);
  };
  return createLoader({
    "@/componets/molecules/Head": { Head },
    "@/componets/molecules/Breadcrumb": { Breadcrumb },
    "@/componets/organisms/SectionFAQ": { SectionFAQ },
    "@/componets/organisms/SectionText": { SectionText },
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
  })(resolve(src, `app/[locale]/${route}/page.tsx`));
};

const HUB = "pod";
const TYPE = "pod/[type]";
const BRAND = "pod/[type]/[brand]";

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
  const { Pod } = messages[locale];

  test(`hub is its own canonical and noindex only when empty in ${locale}`, async (t) => {
    withBase(t);
    const empty = await loadRoute(HUB).generateMetadata(request(locale));
    assert.deepEqual(empty.alternates, alternates(locale, "pod"));
    assert.deepEqual(empty.robots, NOINDEX);
    assert.equal(empty.openGraph.url, `${BASE}/${locale}/pod`);

    const filled = await loadRoute(HUB, strapi({ total: 2 })).generateMetadata(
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
    assert.deepEqual(second.alternates, alternates(locale, "pod", "?page=2"));
    const filtered = await route.generateMetadata(
      request(locale, {}, { "currentProduct.pod.battery.in": "from1500" })
    );
    assert.deepEqual(filtered.alternates, alternates(locale, "pod"));
  });

  test(`pod catalog and types have separate titles and scoped introductions in ${locale}`, async (t) => {
    withBase(t);
    const prices = {
      hub: [125, 850],
      "pod-systemy": [365, 850],
      kartrydzhi: [125, 125]
    };
    for (const [key, [min, max]] of Object.entries(prices)) {
      const hub = key === "hub";
      const params = hub ? {} : { type: key };
      const path = hub ? HUB : TYPE;
      const calls = [];
      const route = loadRoute(path, strapi({ prices, total: 3 }), calls);
      const metadata = await route.generateMetadata(request(locale, params));
      const entry = hub ? Pod : Pod.Types[key];
      assert.equal(metadata.title, entry.Metadata.title);
      assert.doesNotMatch(metadata.title, /грн/);
      const tree = await route.default(request(locale, params));
      const { intro } = find(tree, ProductsPage).props;
      assert.ok(intro, key);
      assert.ok(intro.includes(String(min)), intro);
      if (hub) {
        assert.ok(intro.includes(String(max)), intro);
        assert.equal(
          metadata.title,
          locale === "uk"
            ? "Под-системи та картриджі — каталог | Hookah Store"
            : "Под-системы и картриджи — каталог | Hookah Store"
        );
        for (const type of ["pod-systemy", "kartrydzhi"]) {
          assert.ok(intro.includes(`(/${locale}/pod/${type})`), intro);
        }
      }
      const priceCalls = calls.filter(
        ({ query }) =>
          query.definitions[0].name?.value === "GetCategoryMinPrice"
      );
      assert.equal(priceCalls.length, 1);
      const { undiscountedFilters, discountedFilters } =
        priceCalls[0].variables;
      for (const filters of [undiscountedFilters, discountedFilters]) {
        assert.equal(filters.category.name.eq, "pod");
        assert.equal(filters.type?.slugType.eq, params.type);
        assert.deepEqual(filters.numberOf, { gt: 0 });
        assert.deepEqual(filters.price, { gte: 1 });
      }
      const empty = await loadRoute(path).default(request(locale, params));
      const fallback = find(empty, ProductsPage).props.intro;
      assert.ok(fallback && intro.includes(fallback), key);
      assert.doesNotMatch(fallback, /грн|\{min\}|\{max\}/);
    }
  });

  test(`hub renders its sections, FAQ and type tiles in ${locale}`, async () => {
    const tree = await loadRoute(
      HUB,
      strapi({ types: ["kartrydzhi", "foo", "pod-systemy"] })
    ).default(request(locale));

    const { structuredData } = find(tree, Head).props;
    assert.equal(structuredData["@type"], "FAQPage");
    assert.equal(structuredData.mainEntity.length, Pod.Main.faq.length);
    assert.deepEqual(
      find(tree, Breadcrumb).props.items.map(({ path }) => path),
      [`/${locale}`, `/${locale}/pod`]
    );

    const { props } = find(tree, ProductsPage);
    assert.equal(props.label, Pod.title);
    assert.deepEqual(
      props.list.map(({ attributes }) => attributes.slugType),
      ["pod-systemy", "kartrydzhi"]
    );
    assert.equal(props.category, "pod");
    assert.equal(props.type, undefined);

    assert.deepEqual(find(tree, SectionText).props.sections, Pod.Main.sections);
    assert.equal(find(tree, SectionFAQ).props.nameTranslations, "Pod.Main");
  });

  test(`type page is noindex when empty and filters the list by its type in ${locale}`, async (t) => {
    withBase(t);
    const params = { type: "pod-systemy" };
    const metadata = await loadRoute(TYPE).generateMetadata(
      request(locale, params)
    );
    assert.equal(metadata.title, Pod.Types["pod-systemy"].Metadata.title);
    assert.deepEqual(
      metadata.alternates,
      alternates(locale, "pod/pod-systemy")
    );
    assert.deepEqual(metadata.robots, NOINDEX);

    const tree = await loadRoute(TYPE, strapi({ brands: [ELF_BAR] })).default(
      request(locale, params)
    );
    const { props } = find(tree, ProductsPage);
    assert.equal(props.category, "pod");
    assert.equal(props.type, "pod-systemy");
    assert.equal(props.defaultPageFilter, "pod:pod-systemy");
    assert.deepEqual(props.list, [ELF_BAR]);
    assert.equal(
      find(tree, SectionFAQ).props.nameTranslations,
      "Pod.Types.pod-systemy"
    );
    assert.equal(find(tree, Head).props.structuredData.mainEntity.length, 4);
  });

  test(`unknown types are not found in ${locale}`, async () => {
    for (const type of ["foo", "toString"]) {
      for (const [path, params] of [
        [TYPE, { type }],
        [BRAND, { type, brand: "elf-bar" }]
      ]) {
        const calls = [];
        const route = loadRoute(path, strapi({ brands: [ELF_BAR] }), calls);
        const notFound = (error) => error === NOT_FOUND;
        await assert.rejects(route.default(request(locale, params)), notFound);
        await assert.rejects(
          route.generateMetadata(request(locale, params)),
          notFound
        );
        assert.deepEqual(calls, [], `${path} ${type}`);
      }
    }
  });

  test(`an unknown brand is not found and a known one is its own canonical in ${locale}`, async (t) => {
    withBase(t);
    const notFound = (error) => error === NOT_FOUND;
    const missing = { type: "pod-systemy", brand: "nobody" };
    const route = loadRoute(BRAND, strapi({ brands: [ELF_BAR] }));
    await assert.rejects(route.default(request(locale, missing)), notFound);
    await assert.rejects(
      route.generateMetadata(request(locale, missing)),
      notFound
    );

    const params = { type: "pod-systemy", brand: "elf-bar" };
    const metadata = await route.generateMetadata(request(locale, params));
    assert.deepEqual(
      metadata.alternates,
      alternates(locale, "pod/pod-systemy/elf-bar")
    );
    const tree = await route.default(request(locale, params));
    const { props } = find(tree, BrandPage);
    assert.equal(props.category, "pod");
    assert.equal(props.type, "pod-systemy");
    assert.equal(props.slugBrand, "elf-bar");
  });
}
