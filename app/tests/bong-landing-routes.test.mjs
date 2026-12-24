import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { redirectOf } from "./support/next-store.mjs";

const { createTranslator } = appRequire("next-intl");
const { ApolloError } = appRequire("@apollo/client/errors");
const { createElement } = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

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

const { LANDINGS } = createLoader({})(resolve(src, "utils/catalog/bong.ts"));
const SLUGS = [...new Set(LANDINGS.map(({ slug }) => slug))];
const TYPE_DIR = resolve(src, "app/[locale]/bong/[type]");

// Carries the digest of what `notFound()` throws.
const NOT_FOUND = Object.assign(new Error("NEXT_NOT_FOUND"), {
  digest: "NEXT_HTTP_ERROR_FALLBACK;404"
});
const isNotFound = (error) => error === NOT_FOUND;

const Head = () => null;
const Breadcrumb = () => null;
const SectionFAQ = () => null;
const SectionText = () => null;
const ProductsPage = () => null;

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
  ({ total = 0, filter = null, logo = null } = {}) =>
  ({ query }) => {
    const operation = query.definitions.find(
      ({ kind }) => kind === "OperationDefinition"
    ).name.value;
    const answers = {
      GetProductsQuery: () => ({ products: connection(total) }),
      GetProductsRange: () => ({
        products: connection(0),
        counted: connection(total)
      }),
      GetTypes: () => ({
        types: {
          data: logo
            ? [
                {
                  attributes: { logo: { data: { attributes: { url: logo } } } }
                }
              ]
            : []
        }
      }),
      GetFilterQuery: () => ({
        filters: { data: filter ? [{ attributes: { filter } }] : [] },
        brands: { data: [] }
      })
    };
    assert.ok(answers[operation], `unexpected query ${operation}`);
    return { data: answers[operation]() };
  };

const oldSchema = (request) => {
  if (JSON.stringify(request.variables).includes("currentProduct")) {
    throw new ApolloError({
      graphQLErrors: [
        {
          message: 'Field "bong" is not defined',
          extensions: { code: "BAD_USER_INPUT" }
        }
      ]
    });
  }
  return strapi()(request);
};

const loadModule = (file, answer = strapi(), calls = []) => {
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
    "next-intl/server": {
      getMessages: async ({ locale }) => messages[locale],
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({ locale, namespace, messages: messages[locale] })
    },
    "next/navigation": {
      notFound: () => {
        throw NOT_FOUND;
      },
      permanentRedirect: appRequire("next/navigation").permanentRedirect
    },
    "@/lib/server": { cachedQuery }
  })(resolve(TYPE_DIR, file));
};

const loadRoute = (slug, answer, calls) =>
  loadModule(`${slug}/page.tsx`, answer, calls);

const withBase = (t) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
};

const request = (locale, searchParams = {}, type = "bonhy") => ({
  params: { locale, type },
  searchParams
});

const find = (tree, type) =>
  [tree.props.children]
    .flat(Infinity)
    .filter(Boolean)
    .find((element) => element.type === type);

const listFilters = (calls) =>
  calls.flatMap(({ variables }) =>
    variables.filters ? [variables.filters.and?.[0] ?? variables.filters] : []
  );

const NOINDEX = { index: false, follow: true };

const alternates = (locale, slug, suffix = "", type = "bonhy") => {
  const path = `bong/${type}/${slug}${suffix}`;
  return {
    canonical: `${BASE}/${locale}/${path}`,
    languages: {
      uk: `${BASE}/uk/${path}`,
      ru: `${BASE}/ru/${path}`,
      "x-default": `${BASE}/uk/${path}`
    }
  };
};

const breadcrumbJsonLd = (props) => {
  const load = createLoader({
    "@/componets/atoms/Icon": { Icon: () => null },
    "next/link": ({ children }) => children
  });
  const real = load(resolve(src, "componets/molecules/Breadcrumb/index.tsx"));
  const markup = renderToStaticMarkup(createElement(real.Breadcrumb, props));
  const [, json] = markup.match(
    /<script type="application\/ld\+json">(.*?)<\/script>/
  );
  return JSON.parse(json);
};

test("each landing has its own route folder wired to the shared module", () => {
  const folders = readdirSync(TYPE_DIR, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name);
  assert.deepEqual(folders.sort(), [...SLUGS, "[brand]", "_landing"].sort());
  for (const slug of SLUGS) {
    const source = readFileSync(resolve(TYPE_DIR, slug, "page.tsx"), "utf8");
    assert.ok(source.includes(`const SLUG = "${slug}";`), slug);
    assert.match(source, /from "\.\.\/_landing\/listing";/, slug);
    const route = loadRoute(slug);
    assert.equal(route.dynamic, "force-dynamic", slug);
    assert.equal(route.maxDuration, 45, slug);
  }
});

test("no known brand slug is taken by a landing", () => {
  const { isSubtypeOf } = createLoader({})(
    resolve(src, "utils/catalog/subtypes.ts")
  );
  const brands = new Set();
  const collect = (node) => {
    if (node === null || typeof node !== "object") return;
    if (/^\/(hookah|coal|accessory|tobacco)\//.test(node.link ?? "")) {
      const [, category, type, last, ...rest] = node.link.split("/");
      const isSubtypePage =
        category === "accessory" && !rest.length && isSubtypeOf(type, last);
      if (!isSubtypePage) brands.add(node.link.split("/").at(-1));
    }
    for (const [key, value] of Object.entries(node)) {
      if (key === "Brands") {
        Object.keys(value).forEach((slug) => brands.add(slug));
      }
      collect(value);
    }
  };
  for (const locale of LOCALES) collect(messages[locale]);
  assert.ok(brands.has("karma") && brands.size > 20, `${brands.size} brands`);
  assert.deepEqual(
    SLUGS.filter((slug) => brands.has(slug)),
    []
  );
});

test("landing messages exist only for a registered landing of the type", () => {
  const { getLandingMessages } = createLoader({})(
    resolve(src, "utils/catalog/listingType.ts")
  );
  assert.equal(
    getLandingMessages(messages.uk, "bonhy", "sklyani"),
    messages.uk.Bong.Types.bonhy.Landings.sklyani
  );
  assert.equal(
    getLandingMessages(messages.uk, "hryndery", "sklyani"),
    undefined
  );
  for (const slug of ["unknown", "toString", "__proto__"]) {
    assert.equal(getLandingMessages(messages.uk, "bonhy", slug), undefined);
  }
  const untitled = {
    Bong: {
      Types: {
        bonhy: { title: "Bongs", Landings: { sklyani: { name: "Glass" } } }
      }
    }
  };
  assert.equal(getLandingMessages(untitled, "bonhy", "sklyani"), undefined);
  assert.equal(getLandingMessages({}, "bonhy", "sklyani"), undefined);
});

for (const locale of LOCALES) {
  const { Bong, Breadcrumb: names, Pagination } = messages[locale];
  const entry = Bong.Types.bonhy.Landings.sklyani;
  const pageSuffix = Pagination.pageSuffix.replace("{page}", 3);

  test(`every landing lists its own filter under its own texts in ${locale}`, async (t) => {
    withBase(t);
    for (const { type, slug, filter } of LANDINGS) {
      const texts = Bong.Types[type].Landings[slug];
      const calls = [];
      const route = loadRoute(slug, strapi(), calls);

      const metadata = await route.generateMetadata(request(locale, {}, type));
      assert.equal(metadata.title, texts.Metadata.title);
      assert.equal(metadata.description, texts.Metadata.description);
      assert.deepEqual(metadata.alternates, alternates(locale, slug, "", type));
      assert.deepEqual(metadata.robots, NOINDEX);
      assert.equal(
        metadata.openGraph.url,
        `${BASE}/${locale}/bong/${type}/${slug}`
      );
      assert.equal(metadata.openGraph.title, metadata.title);

      const tree = await route.default(request(locale, {}, type));
      const { props } = find(tree, ProductsPage);
      assert.equal(props.label, texts.title);
      assert.deepEqual(props.landing, filter);
      assert.equal(props.list, null);
      assert.equal(props.category, "bong");
      assert.equal(props.type, type);
      assert.equal(props.defaultPageFilter, `bong:${type}`);
      assert.equal(props.initialList.pagination.total, 0);
      assert.equal(
        find(tree, SectionFAQ).props.nameTranslations,
        `Bong.Types.${type}.Landings.${slug}`
      );

      const lists = listFilters(calls);
      assert.ok(lists.length >= 2, slug);
      for (const filters of lists) {
        assert.deepEqual(filters.category, { name: { eq: "bong" } });
        assert.deepEqual(filters.type, { slugType: { eq: type } });
        assert.deepEqual(
          filter.field.split(".").reduce((node, key) => node?.[key], filters),
          { [filter.operator]: filter.value }
        );
        if (filter.field.startsWith("currentProduct.bong."))
          assert.equal(Object.keys(filters.currentProduct.bong).length, 1);
      }
    }
  });

  test(`a landing shows its own text between the list and the FAQ in ${locale}`, async (t) => {
    withBase(t);
    const children = async (slug, searchParams) =>
      [
        (await loadRoute(slug).default(request(locale, searchParams))).props
          .children
      ]
        .flat(Infinity)
        .filter(Boolean);
    const types = (list) => list.map(({ type }) => type);
    const withText = await children("vodnyky");
    const text = withText.find(({ type }) => type === SectionText);
    assert.deepEqual(text.props, {
      sections: Bong.Types.bonhy.Landings.vodnyky.sections,
      locale
    });
    assert.ok(
      types(withText).indexOf(ProductsPage) <
        types(withText).indexOf(SectionText)
    );
    assert.ok(
      types(withText).indexOf(SectionText) < types(withText).indexOf(SectionFAQ)
    );
    const plain = await children("sklyani");
    assert.equal(
      plain.find(({ type }) => type === SectionText).props.sections,
      undefined
    );
  });

  test(`a pipe landing is found only under pipes and breadcrumbs through them in ${locale}`, async (t) => {
    withBase(t);
    const route = loadRoute("derevyani");
    await assert.rejects(route.default(request(locale)), isNotFound);
    await assert.rejects(route.generateMetadata(request(locale)), isNotFound);
    const tree = await route.default(request(locale, {}, "trubky"));
    const list = breadcrumbJsonLd(find(tree, Breadcrumb).props).itemListElement;
    assert.deepEqual(
      list.map(({ name }) => name),
      [
        names.home,
        names.bong,
        names.trubky,
        Bong.Types.trubky.Landings.derevyani.name
      ]
    );
    assert.equal(list.at(-1).item, `${BASE}/${locale}/bong/trubky/derevyani`);
  });

  test(`a landing with products is indexable in ${locale}`, async (t) => {
    withBase(t);
    const metadata = await loadRoute(
      "sklyani",
      strapi({ total: 5 })
    ).generateMetadata(request(locale));
    assert.equal(metadata.robots, undefined);
  });

  test(`landing metadata always has an image in ${locale}`, async (t) => {
    withBase(t);
    const { SITE_OPEN_GRAPH_IMAGES } = createLoader({})(
      resolve(src, "utils/seo/openGraph.ts")
    );
    const plain = await loadRoute("sklyani").generateMetadata(request(locale));
    assert.deepEqual(plain.openGraph.images, SITE_OPEN_GRAPH_IMAGES);
    for (const image of plain.openGraph.images) assert.ok(image.url);

    const logo = "https://cdn.example/bong.webp";
    const own = await loadRoute("sklyani", strapi({ logo })).generateMetadata(
      request(locale)
    );
    assert.equal(own.openGraph.images.length, 1);
    assert.equal(own.openGraph.images[0].url, logo);
  });

  test(`a landing reads its type's filter record on the server in ${locale}`, async () => {
    for (const [options, missing] of [
      [{}, true],
      [{ filter: [{ generalName: "price.between" }] }, false]
    ]) {
      const calls = [];
      const tree = await loadRoute("sklyani", strapi(options), calls).default(
        request(locale)
      );
      assert.equal(find(tree, ProductsPage).props.filterMissing, missing);
      const reads = calls.filter(
        ({ query }) =>
          query.definitions.find(({ kind }) => kind === "OperationDefinition")
            .name.value === "GetFilterQuery"
      );
      assert.deepEqual(
        reads.map(({ variables }) => [variables.locale, variables.page]),
        [[locale, "/bong/bonhy"]]
      );
    }
  });

  test(`a later landing page numbers its title and heading in ${locale}`, async (t) => {
    withBase(t);
    const route = loadRoute("sklyani", strapi({ total: 60 }));
    const metadata = await route.generateMetadata(
      request(locale, { page: "3" })
    );
    assert.equal(metadata.title, `${entry.title} ${pageSuffix} | Hookah Store`);
    assert.deepEqual(
      metadata.alternates,
      alternates(locale, "sklyani", "?page=3")
    );

    const tree = await route.default(request(locale, { page: "3" }));
    assert.equal(
      find(tree, ProductsPage).props.label,
      `${entry.title} ${pageSuffix}`
    );
  });

  test(`a filtered landing URL cannot replace the landing filter in ${locale}`, async (t) => {
    withBase(t);
    const calls = [];
    const route = loadRoute("sklyani", strapi({ total: 5 }), calls);
    const query = { "currentProduct.bong.material.in": "acrylic" };

    const metadata = await route.generateMetadata(
      request(locale, { ...query })
    );
    assert.deepEqual(metadata.alternates, alternates(locale, "sklyani"));
    assert.equal(metadata.title, entry.Metadata.title);
    assert.deepEqual(metadata.robots, NOINDEX);
    await route.default(request(locale, { ...query }));

    const lists = listFilters(calls);
    assert.ok(lists.length >= 1);
    for (const filters of lists) {
      assert.deepEqual(filters.currentProduct.bong.material, { eq: "glass" });
    }
  });

  test(`a landing page past the last one redirects to its last page in ${locale}`, async () => {
    const path = `/${locale}/bong/bonhy/sklyani`;
    // The fake Strapi counts pages of 24.
    for (const [total, page, last] of [
      [30, "5", `${path}?page=2`],
      [0, "2", path]
    ]) {
      const route = loadRoute("sklyani", strapi({ total }));
      await assert.rejects(
        route.default(request(locale, { page })),
        (error) => {
          assert.deepEqual(redirectOf(error), { url: last, status: 308 });
          return true;
        }
      );
      await route.generateMetadata(request(locale, { page }));
    }
  });

  test(`a landing page carries FAQ and breadcrumb data in ${locale}`, async (t) => {
    withBase(t);
    const tree = await loadRoute("sklyani").default(request(locale));

    const { structuredData } = find(tree, Head).props;
    assert.equal(structuredData["@type"], "FAQPage");
    assert.equal(structuredData.mainEntity.length, entry.faq.length);

    const list = breadcrumbJsonLd(find(tree, Breadcrumb).props).itemListElement;
    assert.deepEqual(
      list.map(({ name }) => name),
      [names.home, names.bong, names.bonhy, entry.name]
    );
    assert.equal(list.at(-1).item, `${BASE}/${locale}/bong/bonhy/sklyani`);
    assert.deepEqual(find(tree, ProductsPage).props.landing, {
      field: "currentProduct.bong.material",
      operator: "eq",
      value: "glass"
    });
  });

  test(`landings stay empty and noindex on a Strapi without the bong fields in ${locale}`, async (t) => {
    withBase(t);
    const warn = t.mock.method(console, "warn", () => {});
    const error = t.mock.method(console, "error", () => {});
    const route = loadRoute("sklyani", oldSchema);
    for (const searchParams of [
      {},
      { "currentProduct.bong.height.in": "to20" }
    ]) {
      const tree = await route.default(request(locale, { ...searchParams }));
      const { props } = find(tree, ProductsPage);
      assert.deepEqual(props.initialList.products, []);
      assert.equal(props.initialList.pagination.total, 0);
      const metadata = await route.generateMetadata(
        request(locale, { ...searchParams })
      );
      assert.deepEqual(metadata.robots, NOINDEX);
    }

    assert.equal(warn.mock.callCount(), 3);
    for (const { arguments: args } of warn.mock.calls) {
      assert.match(
        args.join(" "),
        /rejected the landing filter currentProduct\.bong\.material=glass .*code BAD_USER_INPUT/
      );
    }
    assert.equal(error.mock.callCount(), 0);
  });

  test(`a landing slug under another type or an unknown one is not found in ${locale}`, async () => {
    for (const type of ["hryndery", "foo", "toString"]) {
      const route = loadRoute("sklyani");
      await assert.rejects(
        route.default(request(locale, {}, type)),
        isNotFound
      );
      await assert.rejects(
        route.generateMetadata(request(locale, {}, type)),
        isNotFound
      );
    }
    const { requireLanding } = loadModule("_landing/listing.tsx");
    for (const [type, slug] of [
      ["hryndery", "sklyani"],
      ["bonhy", "unknown"],
      ["bonhy", "toString"]
    ]) {
      await assert.rejects(requireLanding(locale, type, slug), isNotFound);
    }
    const { landing, entry: texts } = await requireLanding(
      locale,
      "bonhy",
      "sklyani"
    );
    assert.equal(landing.slug, "sklyani");
    assert.equal(texts.title, entry.title);
  });
}
