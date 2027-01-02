import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import {
  createCatalogState,
  createIncrementalCache,
  withCatalogState
} from "./support/catalog-state.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { runInRender } from "./support/next-store.mjs";

const { renderToStaticMarkup } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");
const { parse } = appRequire("next/dist/compiled/node-html-parser");
const messages = (locale) => appRequire(`./messages/${locale}.json`);
const empty = () => null;
const brand = (slug, name = slug) => ({ slug, name });
const unbranded = brand("hookah-store", "Hookah Store");
const typeOnly = (filter) => !filter.currentProduct && !filter.name;
const glassCount = (filter, total, glass) => {
  if (typeOnly(filter)) return total;
  return filter.currentProduct?.bong?.material?.eq === "glass" ? glass : 0;
};

function fixture(
  t,
  {
    brands = [],
    types = [],
    total = 300,
    brandTotal = total,
    count,
    beforeReply
  }
) {
  const state = createCatalogState();
  const incrementalCache = createIncrementalCache();
  const calls = [];
  const original = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = original;
  });
  globalThis.fetch = withCatalogState(state, async (_url, init) => {
    const { variables, query } = JSON.parse(init.body);
    const { locale, ...filters } = variables;
    calls.push({ locale, filters, query });
    const data = {};
    for (const [key, filter] of Object.entries(filters)) {
      const value = count(filter, locale);
      if (value !== undefined)
        data[key] = { meta: { pagination: { total: value } } };
    }
    await beforeReply?.(init.signal, calls.length);
    return Response.json({ data });
  });
  const rows = brands.map((attributes) => ({ attributes }));
  const filters = async () => ({
    page: "/accessory/*",
    initialFilter: { filter: [], brands }
  });
  const stubs = {
    "@/componets/molecules": { Breadcrumb: empty, Head: empty },
    "@/componets/pages": { ProductsPage: empty, BrandPage: empty },
    "@/componets/organisms/SectionFAQ": { SectionFAQ: empty },
    "@/componets/organisms/SectionArticles": { SectionArticles: empty },
    "@/componets/organisms/SectionText": { SectionText: empty },
    "@/lib/categoryPrice": { getCategoryPriceRange: async () => null },
    "@/lib/categoryTypes": {
      getPopulatedCategoryTypes: async () => ({
        loading: false,
        data: {
          types: {
            data: types.map((slugType) => ({ attributes: { slugType } }))
          }
        }
      })
    },
    "@/lib/listingFilter": {
      listingFilter: filters,
      listingFilterOrShared: filters
    },
    "@/lib/subtypes": {
      subtypeChips: async () => [{ slug: "pid-ushchilnyuvach", name: "Seal" }],
      loadSubtypeBrands: async () => rows
    },
    "@/lib/productList": {
      canonicalListPage: ({ page }) => +(page ?? 1),
      listingReadBudget: () => ({ timeoutMs: 3000 }),
      getInitialProductList: async ({ brandSlug }) => {
        const size = brandSlug ? brandTotal : total;
        return {
          products: size ? [{}] : [],
          pagination: {
            page: 1,
            total: size,
            pageSize: 48,
            pageCount: Math.ceil(size / 48)
          }
        };
      }
    },
    "@/utils/helpers": { getLocale: ({ locale }) => locale },
    "next-intl/server": {
      getMessages: async ({ locale }) => messages(locale),
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({
          locale,
          messages: messages(locale),
          namespace,
          onError: (error) => {
            throw error;
          }
        })
    }
  };
  const load = createLoader(stubs);
  stubs["@/lib/server"] = {
    ...load(resolve(src, "lib/server.tsx")),
    getCachedQuery: async () => ({
      data: { brands: { data: rows } },
      loading: false
    })
  };
  const render = async (route, params = {}, searchParams = {}) => {
    const store = {
      incrementalCache,
      isStaticGeneration: true,
      revalidate: false
    };
    const page = load(resolve(src, `app/[locale]/${route}/page.tsx`)).default;
    const html = await runInRender(store, async () =>
      renderToStaticMarkup(
        await page({ params: { locale: "uk", ...params }, searchParams })
      )
    );
    const doc = parse(html);
    const links = doc.querySelectorAll("nav[aria-label] a[href]");
    for (const a of links) {
      assert.ok(a.text.trim());
      assert.ok(!a.closest("[hidden]"));
      assert.doesNotMatch(a.getAttribute("rel") ?? "", /nofollow/);
    }
    return {
      hrefs: links.map((a) => a.getAttribute("href")),
      labels: links.map((a) => a.text.trim()),
      html,
      store
    };
  };
  return { state, calls, render };
}

test("one cached read covers brands and paginated hookah filters, excluding single selections and cities", async (t) => {
  const { calls, render } = fixture(t, {
    brands: [
      brand("karma", "Karma"),
      brand("one"),
      brand("long"),
      unbranded,
      brand("absent")
    ],
    count: (f) =>
      f.currentProduct?.hookah?.connectionType?.eq === "click"
        ? 96
        : { karma: 49, one: 48, long: 97, "hookah-store": 51 }[
            f.brand?.slug?.eq
          ] ?? 0
  });
  const [result, second] = await Promise.all([
    render("hookah"),
    render("hookah")
  ]);
  const click = "kalyany-z-klik-zyednannyam";
  assert.deepEqual(result.hrefs.sort(), [
    `/uk/hookah/${click}?page=2`,
    "/uk/hookah/karma?page=2"
  ]);
  assert.deepEqual(second.hrefs.sort(), result.hrefs);
  assert.match(result.html, /Karma.*стор\. 2/);
  assert.equal(calls.length, 1);
  assert.ok(
    Object.values(calls[0].filters).every(
      (f) =>
        f.category?.name?.eq === "hookah" &&
        (f.brand || f.currentProduct || f.name || f.price)
    )
  );
  assert.ok(result.store.tags.includes("catalog:l:hookah"));
  assert.deepEqual((await render("hookah", {}, { page: "2" })).hrefs, []);
  assert.deepEqual((await render("hookah", {}, { sort: "cheap" })).hrefs, []);
  assert.equal(calls.length, 1);
});

test("only supported child types have shortcuts, using localized counts and labels", async (t) => {
  const { render } = fixture(t, {
    types: ["shhipczi", "bonhy", "missing"],
    count: (f, locale) =>
      typeOnly(f) && (locale === "ru" || f.category.name.eq === "bong")
        ? 65
        : 11
  });
  assert.deepEqual((await render("accessory")).hrefs, []);
  const ru = await render("accessory", { locale: "ru" });
  assert.deepEqual(ru.hrefs, ["/ru/accessory/shhipczi?page=2"]);
  assert.match(ru.html, /Щипцы.*стр\. 2/);
  assert.deepEqual((await render("bong")).hrefs, ["/uk/bong/bonhy?page=2"]);
});

test("the bong hub follows glass landing growth and shrink in the same localized totals read", async (t) => {
  let glass = 48;
  const { render, state, calls } = fixture(t, {
    types: ["bonhy", "missing", "shhipczi"],
    count: (filter) => glassCount(filter, 120, glass)
  });
  for (const [count, linked] of [
    [48, false],
    [49, true],
    [96, true],
    [97, false],
    [49, true],
    [48, false]
  ]) {
    glass = count;
    state.advance(5000);
    state.publish({ all: true });
    for (const locale of ["uk", "ru"]) {
      const before = calls.length;
      const result = await render("bong", { locale });
      assert.deepEqual(
        result.hrefs,
        linked ? [`/${locale}/bong/bonhy/sklyani?page=2`] : []
      );
      if (linked)
        assert.deepEqual(result.labels, [
          locale === "uk"
            ? "Скляні бонги — стор. 2"
            : "Стеклянные бонги — стр. 2"
        ]);
      assert.equal(result.store.revalidate, false);
      assert.equal(calls.length, before + 1);
      assert.ok(
        Object.values(calls.at(-1).filters).every(
          (filter) =>
            filter.type.slugType.eq === "bonhy" &&
            filter.category.name.eq === "bong"
        )
      );
    }
  }
});

test("bong landing links distinguish glass pipes, gravity bongs, height and percolator filters", async (t) => {
  const { render, calls } = fixture(t, {
    types: ["bonhy", "trubky", "bonhy"],
    count: (filter) => {
      if (typeOnly(filter)) return 120;
      const bong = filter.currentProduct?.bong;
      if (bong?.material?.eq === "glass") return 49;
      if (bong?.height?.eq === "to20") return 50;
      if (bong?.percolator?.eq === true) return 51;
      if (filter.name?.containsi === "водник") return 52;
      return 0;
    }
  });
  for (const locale of ["uk", "ru"]) {
    const result = await render("bong", { locale });
    assert.deepEqual(
      result.hrefs.toSorted(),
      [
        "bonhy/do-20-sm",
        "bonhy/sklyani",
        "bonhy/vodnyky",
        "bonhy/z-perkolyatorom",
        "trubky/sklyani"
      ].map((path) => `/${locale}/bong/${path}?page=2`)
    );
    assert.equal(
      result.labels[
        result.hrefs.indexOf(`/${locale}/bong/trubky/sklyani?page=2`)
      ],
      locale === "uk"
        ? "Скляні трубки для куріння — стор. 2"
        : "Стеклянные трубки для курения — стр. 2"
    );
    const { filters, query } = calls.at(-1);
    const unique = new Set(
      Object.values(filters).map((filter) => JSON.stringify(filter))
    );
    assert.equal(unique.size, Object.keys(filters).length);
    appRequire("graphql").parse(query, { maxTokens: 4400 });
  }
  assert.equal(calls.length, 2);
});

test("an impossible landing count cannot outlive a corrected type total", async (t) => {
  let parent = 48;
  const { render, calls } = fixture(t, {
    types: ["bonhy"],
    count: (filter) => glassCount(filter, parent, 49)
  });
  const inconsistent = await render("bong");
  assert.deepEqual(inconsistent.hrefs, []);
  assert.equal(inconsistent.store.revalidate, 60);
  parent = 100;
  assert.deepEqual((await render("bong")).hrefs, [
    "/uk/bong/bonhy/sklyani?page=2"
  ]);
  assert.equal(calls.length, 2);
});

test("covered types expose real collections and subtype brand pages link back to the wider listing", async (t) => {
  const { render, calls } = fixture(t, {
    brands: [
      brand("craft", "Craft"),
      brand("steamulation"),
      unbranded,
      brand("gone"),
      brand("2x2-hookah")
    ],
    brandTotal: 1,
    count: (f) => {
      if (!f.brand) return 0;
      assert.equal(f.brand.types.slugType.eq, "kolbi");
      return (
        { craft: 1, steamulation: 2, "hookah-store": 1, "2x2-hookah": 87 }[
          f.brand.slug.eq
        ] ?? 0
      );
    }
  });
  const type = "kolbi";
  const url = "/uk/accessory/kolbi/";
  const result = await render("accessory/[type]", { type });
  assert.deepEqual(
    result.hrefs.toSorted(),
    [
      "2x2-hookah",
      "2x2-hookah?page=2",
      "craft",
      "hookah-store",
      "steamulation"
    ].map((x) => url + x)
  );
  assert.equal(
    result.labels[result.hrefs.indexOf(url + "hookah-store")],
    "Колби без бренду"
  );
  assert.doesNotMatch(result.html, /Hookah Store/);
  assert.ok(result.store.tags.includes("catalog:l:accessory:t:kolbi"));
  const route = "accessory/[type]/pid-ushchilnyuvach/[brand]";
  const before = calls.length;
  for (const slug of ["craft", "steamulation", "hookah-store"]) {
    const broader = await render(route, { type, brand: slug });
    assert.deepEqual(broader.hrefs, [url + slug]);
    assert.doesNotMatch(broader.html, /Hookah Store/);
    assert.ok(broader.store.tags.includes("catalog:lists"));
    assert.deepEqual(
      broader.store.tags.filter((tag) => tag.startsWith("catalog:l:")),
      [`catalog:l:accessory:b:${slug}`]
    );
  }
  assert.ok(calls.length <= before + 1);
});

test("material listings count their own items and only cross to a distinct broader bowl listing", async (t) => {
  const { render } = fixture(t, {
    brands: [brand("gusto-bowls", "Gusto Bowls"), brand("lavart")],
    total: 100,
    brandTotal: 50,
    count: (f) => (f.brand?.slug.eq === "gusto-bowls" && !f.subtype ? 51 : 50)
  });
  const route = "accessory/[type]/hlyniani";
  const type = "chasha";
  const result = await render(route, { type });
  assert.deepEqual(result.hrefs.sort(), [
    "/uk/accessory/chasha/hlyniani/gusto-bowls?page=2",
    "/uk/accessory/chasha/hlyniani/lavart?page=2"
  ]);
  const distinct = await render(route + "/[brand]", {
    type,
    brand: "gusto-bowls"
  });
  assert.ok(distinct.hrefs.includes("/uk/accessory/chasha/gusto-bowls?page=2"));
  assert.deepEqual(
    (await render(route + "/[brand]", { type, brand: "lavart" })).hrefs,
    []
  );
});

test("unbranded links name the target type and preserve its subtype in both languages", async (t) => {
  const { render } = fixture(t, {
    brands: [unbranded],
    total: 1,
    count: () => 1
  });
  const cases = [
    ["kalaudi", "", "Калауди без бренду", "Калауды без бренда"],
    ["kolbi", "", "Колби без бренду", "Колбы без бренда"],
    [
      "kolbi",
      "/pid-rizbu-ta-klik",
      "Колби без бренду для кальяну під різьбу та клік",
      "Колбы без бренда для кальяна под резьбу и клик"
    ],
    [
      "mundshtuki",
      "",
      "Мундштуки без бренду для шланга",
      "Мундштуки без бренда для шланга"
    ],
    [
      "mundshtuki",
      "/z-oholodzhuvachem",
      "Мундштуки без бренду для кальяну з охолоджувачем",
      "Мундштуки без бренда для кальяна с охладителем"
    ],
    [
      "chasha",
      "/hlyniani",
      "Глиняні чаші без бренду для кальяну",
      "Глиняные чаши без бренда для кальяна"
    ]
  ];
  for (const [type, suffix, uk, ru] of cases) {
    for (const locale of ["uk", "ru"]) {
      const result = await render("accessory/[type]" + suffix, {
        type,
        locale
      });
      assert.deepEqual(result.hrefs, [
        `/${locale}/accessory/${type}${suffix}/hookah-store`
      ]);
      assert.deepEqual(result.labels, [locale === "uk" ? uk : ru]);
      assert.doesNotMatch(result.html, /Hookah Store/);
    }
  }
});

test("a cold CMS failure omits shortcuts and the next successful render restores them", async (t) => {
  let available = false;
  const { render, calls } = fixture(t, {
    types: ["bonhy"],
    count: (filter) => {
      if (!available) throw new Error("CMS unavailable");
      return typeOnly(filter) ? 49 : 0;
    }
  });
  const failed = await render("bong");
  assert.doesNotMatch(failed.html, /<nav\b/);
  assert.equal(failed.store.revalidate, 60);

  available = true;
  const recovered = await render("bong");
  assert.deepEqual(recovered.hrefs, ["/uk/bong/bonhy?page=2"]);
  assert.equal(recovered.store.revalidate, false);
  assert.equal(calls.length, 2);
});

async function slowFirstRead(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  t.after(() => reply.resolve());
  let count = 49;
  const { calls, render, state } = fixture(t, {
    types: ["shhipczi"],
    count: () => count,
    beforeReply(signal, call) {
      if (call !== 1) return;
      started.resolve(signal);
      return reply.promise;
    }
  });
  const read = () => render("accessory");
  const pending = Promise.all([read(), read(), read()]);
  const signal = await started.promise;
  await new Promise(setImmediate);
  t.mock.timers.tick(3000);
  for (const result of await pending) {
    assert.deepEqual(result.hrefs, []);
    assert.equal(result.store.revalidate, 60);
  }
  t.mock.timers.tick(200);
  await new Promise(setImmediate);
  assert.equal(signal.aborted, false);
  assert.equal(calls.length, 1);
  return {
    read,
    calls,
    signal,
    async finish() {
      reply.resolve();
      await new Promise(setImmediate);
    },
    shrink() {
      count = 48;
      state.advance(5000);
      state.publish({ all: true });
    }
  };
}

test("a shared 3.2 second totals read supplies the next render after the 3 second page deadline", async (t) => {
  const { read, calls, finish } = await slowFirstRead(t);
  await finish();
  const next = await read();
  assert.deepEqual(next.hrefs, ["/uk/accessory/shhipczi?page=2"]);
  assert.equal(next.store.revalidate, false);
  assert.equal(calls.length, 1);
});

test("a late totals response cannot restore a second page removed by a newer publication", async (t) => {
  const { read, calls, finish, shrink } = await slowFirstRead(t);
  shrink();
  const updated = await read();
  assert.deepEqual(updated.hrefs, []);
  assert.equal(updated.store.revalidate, false);
  await finish();
  const next = await read();
  assert.deepEqual(next.hrefs, []);
  assert.equal(next.store.revalidate, false);
  assert.equal(calls.length, 2);
});

test("an abandoned totals read remains bounded by the catalog load deadline", async (t) => {
  const { signal, calls } = await slowFirstRead(t);
  t.mock.timers.tick(25_000 - 3200);
  await new Promise(setImmediate);
  t.mock.timers.tick(0);
  await new Promise(setImmediate);
  assert.equal(signal.aborted, true);
  assert.equal(calls.length, 1);
});

test("an incomplete update cannot publish a stale second page, and a valid publication recovers", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let total = 53;
  const { calls, render, state } = fixture(t, {
    types: ["bonhy"],
    count: (filter) => (typeOnly(filter) ? total : 0)
  });
  const first = await render("bong");
  assert.deepEqual(first.hrefs, ["/uk/bong/bonhy?page=2"]);
  await render("bong");
  assert.equal(calls.length, 1);
  for (const value of [undefined, 0, 48, 51]) {
    total = value;
    state.advance(5000);
    state.publish({ products: [{ compositeId: "20-bong" }] });
    const result = await render("bong");
    assert.deepEqual(result.hrefs, value === 51 ? first.hrefs : []);
    if (value === undefined) assert.equal(result.store.revalidate, 60);
  }
});

test("a child cannot advertise more products than its parent during a publication", async (t) => {
  const { render } = fixture(t, {
    total: 49,
    types: ["bonhy"],
    count: (filter) => (typeOnly(filter) ? 50 : 0)
  });
  const result = await render("bong");
  assert.deepEqual(result.hrefs, []);
  assert.equal(result.store.revalidate, 60);
});

test("a large brand group stays within CMS query limits and shares both batches", async (t) => {
  const { render, calls } = fixture(t, {
    brands: Array.from({ length: 125 }, (_, index) => brand("brand-" + index)),
    count: (filter) => (filter.brand?.slug.eq === "brand-124" ? 50 : 1)
  });
  const [first, second] = await Promise.all([
    render("hookah"),
    render("hookah")
  ]);
  assert.deepEqual(first.hrefs, ["/uk/hookah/brand-124?page=2"]);
  assert.deepEqual(first.hrefs, second.hrefs);
  assert.equal(calls.length, 2);
  for (const { filters, query } of calls) {
    assert.ok(Object.keys(filters).length <= 100);
    appRequire("graphql").parse(query, { maxTokens: 4400 });
  }
});
