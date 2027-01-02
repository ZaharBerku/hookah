import assert from "node:assert/strict";
import { test } from "node:test";

import {
  createCatalogState,
  createIncrementalCache,
  withCatalogState
} from "./support/catalog-state.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { runInRender } from "./support/next-store.mjs";
import { reviewsStub } from "./support/reviews-stub.mjs";

const { renderToReadableStream } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");
const messages = (locale) => appRequire(`./messages/${locale}.json`);
const relation = (attributes) => ({ data: { attributes } });
const families = {
  hookah: null,
  tobacco: null,
  accessory: "chasha",
  bong: "bonhy",
  coal: "kokosove",
  pod: "pod-systemy"
};

const product = (category, id, locale = "uk", overrides = {}) => ({
  attributes: {
    locale,
    compositeId: `${id}-item`,
    name: `${locale} item ${id}`,
    numberOf: id === 2 ? 0 : 5,
    price: 100,
    category: relation({ name: category }),
    type: families[category] && relation({ slugType: families[category] }),
    brand: relation({ name: "Brand", slug: "brand" }),
    ...overrides
  }
});
const listing = (data, pageCount = 1, total = data.length) => ({
  products: { data, meta: { pagination: { pageCount, total } } }
});
const hrefs = (html) =>
  [...html.matchAll(/<a href="([^"]+)"/g)].map((m) => m[1]);
const related = (html) =>
  html.match(
    /<section aria-labelledby="related-products"[^>]*>(.*?)<\/section>/s
  )?.[1] ?? "";

function setup(t, category, answer) {
  const catalog = createCatalogState();
  const incrementalCache = createIncrementalCache();
  const calls = [];
  t.mock.method(
    globalThis,
    "fetch",
    withCatalogState(catalog, async (_, init) => {
      const { operationName, variables, query } = JSON.parse(init.body);
      calls.push([operationName, variables, query]);
      const { locale, compositeId } = variables;
      const data =
        answer(operationName, variables) ??
        {
          GetProductByCompositeId: listing([
            product(category, parseInt(compositeId, 10), locale, {
              compositeId
            })
          ]),
          GetCompatibleParts: { compatibleParts: [] },
          GetCompanionProducts: { companionProducts: [] },
          GetJointSource: listing([]),
          GetTobaccoBrandVariants: listing([])
        }[operationName];
      return Response.json({ data: await data });
    })
  );
  const load = createLoader({
    "@/lib/reviews": reviewsStub(),
    "@/componets/molecules": { Head: () => null, Breadcrumb: () => null },
    "@/componets/pages": {
      AccessoryProductPage: () => null,
      HookahProductPage: () => null,
      TobaccoProductPage: () => null
    },
    "@/utils/helpers": {
      getLocale: ({ locale }) => locale,
      checkImageFormat: () => "image/png"
    },
    "next-intl/server": {
      getMessages: async ({ locale }) => messages(locale),
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({ locale, namespace, messages: messages(locale) }),
      unstable_setRequestLocale: () => {}
    }
  });
  const folder = families[category] ? "[type]/" : "";
  const { default: page } = load(
    `${src}app/[locale]/${category}/${folder}[brand]/[${category}Id]/page.tsx`
  );
  const render = (id, locale = "uk") => {
    const store = { incrementalCache, isStaticGeneration: true };
    return runInRender(store, async () => {
      const params = { locale, [`${category}Id`]: `${id}-item` };
      const tree = await page({ params });
      const slot = tree.props.children[2].props.compatibleParts;
      const html = await new Response(
        await renderToReadableStream(slot)
      ).text();
      return { html, links: hrefs(related(html)), store };
    });
  };
  const publish = (change) => {
    catalog.publish(change);
    load(`${src}lib/catalogState.ts`).resetCatalogStateForTests();
    return load(`${src}lib/catalogPublish.ts`).pageTagsFor(change);
  };
  return { render, calls, publish };
}

for (const [category, type] of Object.entries(families)) {
  test(`${category} renders distinct local product links and real availability in both languages`, async (t) => {
    const { render, calls } = setup(t, category, (operation, { locale }) => {
      if (operation === "GetRelatedProducts")
        return listing(
          [5, 3, 1, 4, 2].map((id) => product(category, id, locale))
        );
    });
    for (const locale of ["uk", "ru"]) {
      const { html, links, store } = await render(1, locale);
      const { RelatedProducts, Availability } = messages(locale);
      const prefix = `/${locale}/${category}/${type ? type + "/" : ""}brand/`;
      assert.deepEqual(
        links.toSorted(),
        [2, 3, 4, 5].map((id) => `${prefix}${id}-item`)
      );
      const section = related(html);
      assert.ok(section.includes(RelatedProducts.heading));
      assert.ok(section.includes(`${locale} item 2`));
      assert.ok(section.includes(Availability.isNotHave));
      assert.ok(section.includes(Availability.isHave));
      assert.doesNotMatch(section, /nofollow|<button|<del|₴/);
      assert.ok(store.tags.includes("catalog:c:2-item"));
      const [, query] = calls.find(
        ([name, vars]) =>
          name === "GetRelatedProducts" && vars.locale === locale
      );
      assert.deepEqual(query.filters, {
        category: { name: { eq: category } },
        ...(type
          ? { type: { slugType: { eq: type } } }
          : { brand: { slug: { eq: "brand" } } })
      });
    }
    if (category === "pod")
      assert.ok(!calls.some(([name]) => name === "GetCompanionProducts"));
    if (category === "tobacco")
      assert.ok(!calls.some(([name]) => name === "GetCompatibleParts"));
  });
}

test("two pages of one group share a fill, cover the last item and ignore source ordering", async (t) => {
  const ids = Array.from({ length: 17 }, (_, index) => index + 1);
  const { render, calls, publish } = setup(
    t,
    "hookah",
    (operation, { page }) => {
      if (operation !== "GetRelatedProducts") return;
      const rows = (page === 1 ? ids.slice(0, 10) : ids.slice(10)).map((id) =>
        product("hookah", id)
      );
      return listing(rows, 2, ids.length);
    }
  );
  const bySource = await Promise.all(ids.map((id) => render(id)));
  const reads = () =>
    calls.filter(([operation]) => operation === "GetRelatedProducts").length;
  assert.equal(reads(), 2);
  const url = (id) => `/uk/hookah/brand/${id}-item`;
  for (const [index, { links }] of bySource.entries()) {
    assert.equal(new Set(links).size, links.length);
    assert.ok(links.length >= 4 && links.length <= 8);
    assert.ok(!links.includes(url(index + 1)));
    const sources = bySource.filter((source) =>
      source.links.includes(url(index + 1))
    );
    assert.ok(sources.length >= 2);
  }
  assert.ok(bySource[0].links.includes(url(17)));
  assert.ok(bySource.at(-1).links.includes(url(1)));
  ids.reverse();
  publish({ all: true });
  assert.deepEqual((await render(1)).links, bySource[0].links);
  assert.equal(reads(), 4);
});

test("overlapping pages with unchanged totals degrade once and retry without a publication", async (t) => {
  t.mock.method(console, "error", () => {});
  const rows = Array.from({ length: 316 }, (_, index) => ({
    documentId: `document-${index + 114}`,
    ...product("accessory", index + 114)
  }));
  let overlap = true;
  const { render, calls } = setup(t, "accessory", (operation, { page }) => {
    if (operation !== "GetRelatedProducts") return;
    const data = page === 1 ? rows.slice(0, 250) : rows.slice(250);
    if (page === 2 && overlap) data[0] = rows[249];
    return listing(data, 2, 316);
  });
  const first = await render(353);
  assert.deepEqual(first.links, []);
  assert.equal(first.store.revalidate, 60);
  overlap = false;
  const restored = await render(364);
  assert.equal(restored.store.revalidate, undefined);
  assert.equal(restored.links.length, 4);
  assert.ok(restored.links.includes("/uk/accessory/chasha/brand/363-item"));
  assert.equal((await render(353)).links.length, 4);
  const reads = calls.filter(([name]) => name === "GetRelatedProducts");
  assert.deepEqual(
    reads.map(([, vars]) => vars.page),
    [1, 2, 1, 2]
  );
  assert.match(reads[0][2], /\bdata\s*\{\s*documentId\b/);
});

test("distinct documents, local duplicates and rows without an identity stay usable across pages", async (t) => {
  const row = (id, documentId, locale = "uk") => ({
    documentId,
    ...product("hookah", id, locale)
  });
  const pages = [
    [row(1, "a"), row(1, "a"), row(2, "b"), row(3), row(4, " "), null],
    [row(1, "c"), row("1-other", "d"), row(5), row(6, " "), row(7, "b", "ru")]
  ];
  const { render } = setup(t, "hookah", (name, { page }) => {
    if (name === "GetRelatedProducts") return listing(pages[page - 1], 2, 11);
  });
  for (const id of [1, "1-other"]) {
    const { links, store } = await render(id);
    assert.equal(store.revalidate, undefined);
    assert.equal(links.length, 4);
    assert.doesNotMatch(links.join(" "), /\/(1|7)-/);
  }
});

test("a publication without lists expires only cards for the changed product or showing it", async (t) => {
  const { render, publish } = setup(t, "hookah", (operation) => {
    if (operation === "GetRelatedProducts")
      return listing(
        [1, 2, 3, 4, 5, 6, 7, 8].map((id) => product("hookah", id))
      );
  });
  const cards = await Promise.all([render(1), render(5)]);
  const expires = (id) => {
    const tags = publish({
      products: [{ odId: id, compositeId: `${id}-item` }]
    });
    return cards.map(({ store }) =>
      tags.some((tag) => store.tags.includes(tag))
    );
  };
  assert.deepEqual(expires(99), [false, false]);
  assert.deepEqual(expires(1), [true, false]);
  assert.deepEqual(expires(2), [true, false]);
  assert.deepEqual(expires(5), [false, true]);
  assert.deepEqual(expires(3), [true, true]);
});

test("a late group refresh expires only the localized card that served stale links", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const source = `1-${"a".repeat(193)}`;
  const rows = [source, 2, 3, 4, 5, 6].map((id) => product("hookah", id));
  let group = listing(rows);
  const { render, calls, publish } = setup(t, "hookah", (name, { locale }) => {
    if (name !== "GetRelatedProducts") return;
    return locale === "uk"
      ? group
      : listing([product("hookah", source, locale)]);
  });
  const first = await render(source);
  const neighbor = await render(5);
  const translated = await render(source, "ru");
  assert.ok(neighbor.links.includes(`/uk/hookah/brand/${source}-item`));
  const expires = (card, tags) =>
    [card, neighbor, translated].map(({ store }) =>
      tags.some((tag) => store.tags.includes(tag))
    );
  const purged = [];
  first.store.incrementalCache.revalidateTag = async (tags) => {
    purged.push(...tags);
  };
  const tags = publish({ products: [{ odId: 2, compositeId: "2-item" }] });
  assert.deepEqual(expires(first, tags), [true, false, false]);

  const refresh = Promise.withResolvers();
  group = refresh.promise;
  const pending = render(source);
  await new Promise(setImmediate);
  t.mock.timers.tick(2000);
  const stale = await pending;
  assert.equal(stale.store.revalidate, 60);
  const unavailable = messages("uk").Availability.isNotHave;
  assert.ok(related(stale.html).includes(unavailable));
  assert.deepEqual(purged, []);

  t.mock.timers.tick(850);
  rows[1] = product("hookah", 2, "uk", { numberOf: 5 });
  refresh.resolve(listing(rows));
  await new Promise(setImmediate);
  t.mock.timers.tick(2000);
  await new Promise(setImmediate);
  assert.deepEqual(expires(stale, purged), [true, false, false]);
  const fresh = await render(source);
  assert.equal(fresh.store.revalidate, undefined);
  assert.deepEqual(fresh.links, first.links);
  assert.ok(!related(fresh.html).includes(unavailable));
  assert.equal(
    calls.filter(
      ([name, vars]) => name === "GetRelatedProducts" && vars.locale === "uk"
    ).length,
    2
  );
});

test("a slow first group read finishes after the card times out and supplies the next card", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(console, "error", () => {});
  const started = Promise.withResolvers();
  const second = Promise.withResolvers();
  const { render, calls } = setup(t, "hookah", (operation, { page }) => {
    if (operation !== "GetRelatedProducts") return;
    if (page === 1) return listing([product("hookah", 1)], 2, 2);
    started.resolve();
    return second.promise;
  });
  const first = render(1);
  await started.promise;
  t.mock.timers.tick(4000);
  const fallback = await first;
  assert.deepEqual(fallback.links, []);
  assert.equal(fallback.store.revalidate, 60);

  second.resolve(listing([product("hookah", 2)], 2, 2));
  await new Promise((resolve) => setImmediate(resolve));
  const next = await render(2);
  assert.deepEqual(next.links, ["/uk/hookah/brand/1-item"]);
  assert.equal(next.store.revalidate, undefined);
  assert.deepEqual(
    calls
      .filter(([name]) => name === "GetRelatedProducts")
      .map(([, vars]) => vars.page),
    [1, 2]
  );
});

test("a sparse group omits duplicates, other routes, absent translations and malformed products", async (t) => {
  const { render } = setup(t, "accessory", (operation) => {
    if (operation === "GetRelatedProducts")
      return listing([
        product("accessory", 1),
        product("accessory", 2),
        product("accessory", 2),
        product("accessory", 3, "ru"),
        product("accessory", 4, "uk", { name: "  " }),
        product("accessory", 5, "uk", { brand: null }),
        product("accessory", 6, "uk", {
          type: relation({ slugType: "kolbi" })
        }),
        product("accessory", 7, "uk", {
          brand: relation({ slug: "hlyniani" })
        }),
        product("accessory", 8, "uk", { compositeId: "invalid" }),
        product("accessory", 9, "uk", { compositeId: "9-bad/id" }),
        product("accessory", 10, "uk", { compositeId: "1-old-slug" }),
        product("bong", 11),
        product("accessory", 12, "uk", { locale: null }),
        product("accessory", 13, "uk", {
          brand: relation({ slug: "other brand" })
        })
      ]);
  });
  assert.deepEqual((await render(1)).links.toSorted(), [
    "/uk/accessory/chasha/brand/2-item",
    "/uk/accessory/chasha/other%20brand/13-item"
  ]);
});

test("a single product has no empty section, cross-brand links or removed tobacco URLs", async (t) => {
  const { render } = setup(t, "tobacco", (operation) => {
    if (operation === "GetRelatedProducts")
      return listing([
        product("tobacco", 1),
        product("tobacco", 2, "uk", { brand: relation({ slug: "flow" }) }),
        product("tobacco", 3, "uk", { brand: relation({ slug: "other" }) })
      ]);
  });
  const { html } = await render(1);
  assert.doesNotMatch(html, /related-products|\/tobacco\//);
});

test("compatible parts and companions keep their links and take precedence over similar products", async (t) => {
  const part = (id) => ({
    category: "hookah",
    brandSlug: "brand",
    compositeId: `${id}-item`,
    name: `item ${id}`,
    inStock: true,
    fit: "32 mm",
    price: 150
  });
  const { render, calls } = setup(t, "hookah", (operation) => {
    if (operation === "GetCompatibleParts")
      return { compatibleParts: [part(2)] };
    if (operation === "GetCompanionProducts")
      return { companionProducts: [part(2), part(3)] };
    if (operation === "GetRelatedProducts")
      return listing([1, 2, 3, 4, 5, 6, 7].map((id) => product("hookah", id)));
  });
  const { html, links } = await render(1);
  assert.equal(hrefs(html).length, 6);
  assert.equal(new Set(hrefs(html)).size, 6);
  assert.deepEqual(
    links.toSorted(),
    [4, 5, 6, 7].map((id) => `/uk/hookah/brand/${id}-item`)
  );
  for (const name of ["GetCompatibleParts", "GetCompanionProducts"]) {
    assert.equal(calls.filter(([operation]) => operation === name).length, 1);
  }
});

test("incomplete reads expire the affected page, then a successful retry restores its links", async (t) => {
  let available = false;
  const { render } = setup(t, "hookah", (operation) => {
    if (operation === "GetRelatedProducts")
      return listing(
        [product("hookah", 1), product("hookah", 2)],
        1,
        available ? 2 : 3
      );
  });
  t.mock.method(console, "error", () => {});
  const down = await render(1);
  assert.deepEqual(down.links, []);
  assert.equal(down.store.revalidate, 60);
  available = true;
  const up = await render(1);
  assert.deepEqual(up.links, ["/uk/hookah/brand/2-item"]);
  assert.equal(up.store.revalidate, undefined);
});

test("a linked pack size is skipped while a sold out size remains reachable", async (t) => {
  const rows = [1, 2, 3].map((id) =>
    product("tobacco", id, "uk", {
      product: [
        {
          weight: relation({ size: [50, 100, 250][id - 1] }),
          tobacco: { data: { documentId: "same-flavour" } }
        }
      ]
    })
  );
  const { render } = setup(t, "tobacco", (name) => {
    if (name === "GetTobaccoBrandVariants" || name === "GetRelatedProducts")
      return listing(rows);
  });
  assert.deepEqual((await render(1)).links, ["/uk/tobacco/brand/2-item"]);
});

test("a stock publication refreshes availability and a withdrawal suppresses stale links during an outage", async (t) => {
  let stock = 0;
  const { render, publish } = setup(t, "coal", (name) => {
    if (name !== "GetRelatedProducts") return;
    if (stock === null) throw new Error("Offline");
    return listing([
      product("coal", 1),
      product("coal", 2, "uk", { numberOf: stock })
    ]);
  });
  t.mock.method(console, "error", () => {});
  const first = await render(1);
  assert.ok(
    related(first.html).includes(messages("uk").Availability.isNotHave)
  );
  const products = [{ compositeId: "2-item", odId: 2 }];
  stock = 3;
  publish({ products });
  const updated = await render(1);
  assert.ok(related(updated.html).includes(messages("uk").Availability.isHave));
  stock = null;
  publish({ products, withdraw: ["uk:2-item"] });
  const offline = await render(1);
  assert.deepEqual(offline.links, []);
  assert.equal(offline.store.revalidate, 60);
});
