import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";

import {
  createCatalogState,
  createIncrementalCache
} from "./support/catalog-state.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { NextRequest } = appRequire("next/server");
const { print } = appRequire("graphql");

const route = createLoader({})(join(src, "utils/seo/productRoute.ts"));
const {
  buildProductIndex,
  isProductPath,
  lookupProductPath,
  parseOdId,
  parseProductUrl,
  productRedirectPath,
  productUrl,
  productPathApiUrl
} = route;

const TOBACCO = ["tobacco", "darkside", "443-cola"];
const COAL = ["coal", "kokosove", "crown", "600-coco"];

const relation = (attributes) => ({ data: { attributes } });
const row = ({ category, type, brand, compositeId, odId }) => ({
  attributes: {
    compositeId,
    odId,
    category: relation({ name: category }),
    type: type ? relation({ slugType: type }) : { data: null },
    brand: relation({ slug: brand })
  }
});
const UK = [
  row({
    category: "tobacco",
    brand: "darkside",
    compositeId: "443-cola",
    odId: 443
  }),
  row({
    category: "coal",
    type: "kokosove",
    brand: "crown",
    compositeId: "600-coco",
    odId: 600
  }),
  row({
    category: "hookah",
    brand: "alpha",
    compositeId: "legacy-zeus",
    odId: 700
  }),
  row({
    category: "coal",
    brand: "crown",
    compositeId: "800-no-type",
    odId: 800
  })
];
const RU = [{ attributes: { compositeId: "600-coco" } }];

test("the product number is the leading integer of a short last segment", () => {
  for (const [segment, odId] of [
    ["443-product-391", 443],
    ["443", 443],
    ["0443-old-name", 443],
    ["2147483647-max", 2147483647],
    [`5-${"a".repeat(198)}`, 5]
  ]) {
    assert.equal(parseOdId(segment), odId, segment);
  }
  for (const segment of [
    "abc",
    "product-443",
    "443abc",
    "-443",
    "0",
    "0-zero",
    "2147483648-too-big",
    "99999999999999999999",
    `5-${"a".repeat(199)}`,
    ""
  ]) {
    assert.equal(parseOdId(segment), undefined, segment);
  }
});

test("only product-shaped URLs of a known locale with a product number are parsed", () => {
  assert.deepEqual(parseProductUrl("/uk/tobacco/darkside/443-cola"), {
    locale: "uk",
    path: TOBACCO
  });
  assert.deepEqual(parseProductUrl("/ru/coal/kokosove/crown/600-coco"), {
    locale: "ru",
    path: COAL
  });
  assert.deepEqual(parseProductUrl("/uk/hookah/alpha%20x/500-zeus%C3%A9"), {
    locale: "uk",
    path: ["hookah", "alpha x", "500-zeusé"]
  });
  for (const pathname of [
    "/",
    "/uk",
    "/uk/tobacco",
    "/uk/tobacco/darkside",
    "/uk/tobacco/darkside/443-cola/extra",
    "/uk/tobacco/darkside/cola",
    "/uk/tobacco/darkside/2147483648-x",
    `/uk/tobacco/darkside/1-${"a".repeat(300)}`,
    "/uk/coal/crown/600-coco",
    "/uk/accessory/chasha/oblako",
    "/uk/cola/kokosove/crown/600-coco",
    "/en/tobacco/darkside/443-cola",
    "/uk/tobacco//443-cola",
    "/uk/search/x/1",
    "/uk/cart/checkout"
  ]) {
    assert.equal(parseProductUrl(pathname), undefined, pathname);
  }
});

test("the index maps published products by compositeId and by number", () => {
  const uk = buildProductIndex(UK, UK);
  assert.deepEqual(lookupProductPath(uk, "443-cola"), TOBACCO);
  assert.deepEqual(lookupProductPath(uk, "443-old-name"), TOBACCO);
  assert.deepEqual(lookupProductPath(uk, "443"), TOBACCO);
  assert.deepEqual(lookupProductPath(uk, "0600-x"), COAL);
  assert.equal(lookupProductPath(uk, "999-missing"), undefined);
  assert.equal(lookupProductPath(uk, "no-number"), undefined);
  // A compositeId that does not start with its own number is still matched exactly.
  assert.deepEqual(lookupProductPath(uk, "legacy-zeus"), [
    "hookah",
    "alpha",
    "legacy-zeus"
  ]);
  assert.deepEqual(lookupProductPath(uk, "700-old"), [
    "hookah",
    "alpha",
    "legacy-zeus"
  ]);
  assert.equal(lookupProductPath(uk, "800-no-type"), undefined);
  assert.equal(uk.byCompositeId.size, 3);

  const ru = buildProductIndex(UK, RU);
  assert.deepEqual(lookupProductPath(ru, "600-old"), COAL);
  assert.equal(lookupProductPath(ru, "443-cola"), undefined);
  assert.equal(lookupProductPath(ru, "443-old"), undefined);
});

test("index rows without an integer odId are not reachable by number", () => {
  const rows = [
    row({ category: "tobacco", brand: "a", compositeId: "11-x", odId: null }),
    row({ category: "tobacco", brand: "a", compositeId: "12-x", odId: "12" }),
    row({ category: "tobacco", brand: "a", compositeId: "13-x", odId: 13.5 }),
    row({ category: "tobacco", brand: "a", compositeId: "14-x" })
  ];
  const index = buildProductIndex(rows, rows);
  assert.equal(index.byOdId.size, 0);
  for (const id of ["11-old", "12-old", "13-old", "14-old", "13"]) {
    assert.equal(lookupProductPath(index, id), undefined, id);
  }
  assert.deepEqual(lookupProductPath(index, "12-x"), ["tobacco", "a", "12-x"]);
});

test("only well-formed product paths can become a redirect", () => {
  assert.equal(isProductPath(TOBACCO), true);
  assert.equal(isProductPath(COAL), true);
  assert.equal(isProductPath(["hookah", "альфа", "1-зевс"]), true);
  for (const path of [
    null,
    "tobacco/darkside/443-cola",
    [],
    ["tobacco", "darkside"],
    ["coal", "crown", "600-coco"],
    ["cola", "kokosove", "crown", "600-coco"],
    ["tobacco", "", "443-cola"],
    ["tobacco", "..", "443-cola"],
    ["tobacco", "a/b", "443-cola"],
    ["tobacco", "a\\b", "443-cola"],
    ["tobacco", "a\nb", "443-cola"],
    ["tobacco", 5, "443-cola"],
    ["tobacco", "x".repeat(201), "443-cola"]
  ]) {
    assert.equal(isProductPath(path), false, JSON.stringify(path));
  }
});

test("a redirect is due only when the canonical path differs, and keeps the query", () => {
  const requested = (path, locale = "uk") => ({ locale, path });
  assert.equal(productRedirectPath(requested(TOBACCO), TOBACCO), undefined);
  assert.equal(productRedirectPath(requested(TOBACCO), null), undefined);
  assert.equal(productRedirectPath(requested(TOBACCO), undefined), undefined);
  assert.equal(
    productRedirectPath(requested(["tobacco", "darkside", "443-old"]), TOBACCO),
    "/uk/tobacco/darkside/443-cola"
  );
  assert.equal(
    productRedirectPath(
      requested(["tobacco", "darkside", "443-old"]),
      TOBACCO,
      "?utm_source=google&gclid=1"
    ),
    "/uk/tobacco/darkside/443-cola?utm_source=google&gclid=1"
  );
  assert.equal(
    productRedirectPath(requested(["tobacco", "wrong", "443-cola"]), TOBACCO),
    "/uk/tobacco/darkside/443-cola"
  );
  assert.equal(
    productRedirectPath(requested(["hookah", "alpha", "600-coco"], "ru"), COAL),
    "/ru/coal/kokosove/crown/600-coco"
  );
  for (const canonical of [
    ["tobacco", "//evil.example", "443-cola"],
    ["tobacco", "https:", "443-cola"],
    ["tobacco", "darkside", "\\evil"]
  ]) {
    const target = productRedirectPath(
      requested(["tobacco", "darkside", "443-old"]),
      canonical
    );
    assert.ok(
      target === undefined ||
        new URL(target, "https://store.example").origin ===
          "https://store.example",
      String(target)
    );
    assert.doesNotMatch(String(target), /\/\/|\\|:/);
  }
  assert.equal(
    productRedirectPath(requested(["tobacco", "x", "443-old"], "en"), TOBACCO),
    undefined
  );
});

test("the canonical URL round-trips through the parser without another redirect", () => {
  for (const path of [TOBACCO, COAL, ["hookah", "alpha x", "500-zeusé"]]) {
    const url = productUrl("ru", path);
    const parsed = parseProductUrl(new URL(url, "https://x.example").pathname);
    assert.deepEqual(parsed, { locale: "ru", path });
    assert.equal(productRedirectPath(parsed, path), undefined);
  }
  assert.equal(
    productPathApiUrl("uk", "443-a/b c"),
    "/api/product-path/uk/443-a%2Fb%20c"
  );
});

const CATALOG = [
  ...UK,
  row({
    category: "tobacco",
    brand: "a",
    compositeId: "901-renamed",
    odId: 905
  }),
  row({ category: "tobacco", brand: "c", compositeId: "901", odId: 901 }),
  row({ category: "tobacco", brand: "d", compositeId: "950-b", odId: 950 }),
  row({ category: "tobacco", brand: "d", compositeId: "950-a", odId: 950 }),
  row({ category: "hookah", brand: "e", compositeId: "0960-zero", odId: 5000 }),
  row({ category: "hookah", brand: "e", compositeId: "4430-big", odId: 4430 })
];
const RU_PUBLISHED = new Set(["600-coco", "901", "950-a", "0960-zero"]);
const byCompositeId = (a, b) =>
  a.attributes.compositeId < b.attributes.compositeId ? -1 : 1;
const matchesFilters = (attributes, filters) =>
  filters.or
    ? filters.or.some((filter) => matchesFilters(attributes, filter))
    : Object.entries(filters).every(([field, condition]) =>
        "in" in condition
          ? condition.in.includes(attributes[field])
          : attributes[field] === condition.eq
      );

const { GET_PRODUCT_ROUTE_QUERY, PRODUCT_ROUTE_LIMIT } = createLoader({})(
  join(src, "query/productRoute.ts")
);

const previousCache = globalThis.__incrementalCache;
after(() => {
  globalThis.__incrementalCache = previousCache;
});

// A Strapi stand-in that applies the route filters, sort and page size to a
// fixed catalog and records every request with the rows it returned. The
// lookup runs through the real catalog reader over a shared data cache.
const setUpRoute = ({
  catalog = CATALOG,
  ru = RU_PUBLISHED,
  state = createCatalogState(),
  cache = createIncrementalCache()
} = {}) => {
  const rows = {
    uk: catalog,
    ru: catalog.filter(({ attributes }) => ru.has(attributes.compositeId))
  };
  const calls = [];
  const hooks = {};
  globalThis.__incrementalCache = cache;
  const route = createLoader({
    "@/lib/catalogProducts": new Proxy(
      {},
      { get: () => assert.fail("the route lookup must not load the catalog") }
    ),
    "@/lib/catalogState": {
      CACHE_ONE_YEAR: 31_536_000,
      catalogKeyPrefix: () => [],
      currentCatalogState: async () => ({
        state: state.get(),
        confirmed: true
      }),
      recentCatalogState: async () => state.get()
    },
    "@/lib/server": {
      fetchCatalogData: async (query, variables) => {
        assert.equal(query, GET_PRODUCT_ROUTE_QUERY);
        const { locale, filters } = variables;
        const matches = rows[locale]
          .filter(({ attributes }) => matchesFilters(attributes, filters))
          .sort(byCompositeId);
        const data = matches.slice(0, PRODUCT_ROUTE_LIMIT);
        calls.push({ locale, filters, returned: data.length });
        await hooks.answer?.(variables);
        return {
          products: {
            data: structuredClone(data),
            meta: { pagination: { total: matches.length } }
          }
        };
      }
    }
  })(join(src, "lib/productRoute.ts"));
  const stored = (kind) =>
    [...cache.entries.keys()]
      .map((key) => JSON.parse(key))
      .filter((key) => key[1] === kind)
      .map((key) => key.slice(2));
  return {
    calls,
    cache,
    rows,
    stored,
    hooks,
    state,
    findProductPath: route.findProductPath
  };
};

const REQUESTS = [
  "443-cola",
  "443-old",
  "443",
  "0443-x",
  "600-coco",
  "600-old",
  "700-old",
  "legacy-zeus",
  "800-no-type",
  "800-old",
  "901-renamed",
  "901",
  "901-other",
  "905-x",
  "950-z",
  "950-a",
  "0960-zero",
  "960-zero",
  "5000-x",
  "4430-big",
  "4430",
  "999-missing",
  "2147483648-x",
  `1-${"a".repeat(300)}`
];

test("the per-product lookup answers exactly as the full catalog index did", async () => {
  // The sitemap lists were sorted by compositeId, so the last one won a number.
  const sorted = [...CATALOG].sort(byCompositeId);
  const oracle = {
    uk: buildProductIndex(sorted, sorted),
    ru: buildProductIndex(
      sorted,
      sorted.filter(({ attributes }) =>
        RU_PUBLISHED.has(attributes.compositeId)
      )
    )
  };
  const { findProductPath } = setUpRoute();
  for (const locale of ["uk", "ru"]) {
    for (const id of REQUESTS) {
      const expected =
        parseOdId(id) === undefined
          ? undefined
          : lookupProductPath(oracle[locale], id);
      assert.deepEqual(
        await findProductPath(locale, id),
        expected,
        `${locale} ${id}`
      );
    }
  }
  assert.deepEqual(await findProductPath("uk", "901-renamed"), [
    "tobacco",
    "a",
    "901-renamed"
  ]);
  assert.deepEqual(await findProductPath("uk", "905-old"), [
    "tobacco",
    "a",
    "901-renamed"
  ]);
  assert.deepEqual(await findProductPath("ru", "901-renamed"), [
    "tobacco",
    "c",
    "901"
  ]);
  assert.deepEqual(await findProductPath("uk", "950-z"), [
    "tobacco",
    "d",
    "950-b"
  ]);
  assert.deepEqual(await findProductPath("ru", "950-z"), [
    "tobacco",
    "d",
    "950-a"
  ]);
  assert.equal(await findProductPath("ru", "443-cola"), undefined);
  assert.equal(await findProductPath("uk", "800-no-type"), undefined);
  assert.deepEqual(await findProductPath("uk", "0960-zero"), [
    "hookah",
    "e",
    "0960-zero"
  ]);
});

test("a lookup reads only rows matching its compositeId or number, whatever the catalog size", async () => {
  const filler = Array.from({ length: 5000 }, (_, index) =>
    row({
      category: "tobacco",
      brand: "bulk",
      compositeId: `${10000 + index}-bulk`,
      odId: 10000 + index
    })
  );
  const measure = async (catalog) => {
    const { calls, findProductPath } = setUpRoute({ catalog });
    const results = [];
    for (const [locale, id] of [
      ["uk", "443-old"],
      ["ru", "600-old"],
      ["uk", "999-missing"],
      ["ru", "999-missing"]
    ]) {
      results.push(await findProductPath(locale, id));
    }
    return { results, calls };
  };
  const small = await measure(CATALOG);
  const large = await measure([...CATALOG, ...filler]);
  assert.deepEqual(large, small);
  assert.deepEqual(small.results, [TOBACCO, COAL, undefined, undefined]);
  assert.deepEqual(small.calls, [
    {
      locale: "uk",
      filters: {
        or: [{ compositeId: { eq: "443-old" } }, { odId: { eq: 443 } }]
      },
      returned: 1
    },
    {
      locale: "uk",
      filters: {
        or: [{ compositeId: { eq: "600-old" } }, { odId: { eq: 600 } }]
      },
      returned: 1
    },
    {
      locale: "ru",
      filters: { compositeId: { in: ["600-coco"] } },
      returned: 1
    },
    {
      locale: "uk",
      filters: {
        or: [{ compositeId: { eq: "999-missing" } }, { odId: { eq: 999 } }]
      },
      returned: 0
    },
    {
      locale: "uk",
      filters: {
        or: [{ compositeId: { eq: "999-missing" } }, { odId: { eq: 999 } }]
      },
      returned: 0
    }
  ]);
});

test("answers are stored for existing compositeIds and resolved old ids, never for misses", async () => {
  const { calls, stored, findProductPath } = setUpRoute();
  assert.deepEqual(await findProductPath("ru", "600-coco"), COAL);
  assert.deepEqual(await findProductPath("uk", "600-coco"), COAL);
  assert.deepEqual(await findProductPath("ru", "901-renamed"), [
    "tobacco",
    "c",
    "901"
  ]);
  const before = calls.length;
  assert.deepEqual(await findProductPath("ru", "600-coco"), COAL);
  assert.deepEqual(await findProductPath("uk", "600-coco"), COAL);
  assert.deepEqual(await findProductPath("ru", "901-renamed"), [
    "tobacco",
    "c",
    "901"
  ]);
  assert.equal(calls.length, before);
  assert.deepEqual(stored("product-path"), [
    ["ru", "600-coco", 1, "t1"],
    ["uk", "600-coco", 1, "t1"],
    ["ru", "901-renamed", 1, "t1"]
  ]);

  for (const id of ["600-old", "600-old", "123456-x", "123457-x", "443"]) {
    await findProductPath("uk", id);
  }
  assert.deepEqual(stored("product-path").slice(3), [
    ["uk", "600-old", 1, "t1"],
    ["uk", "443", 1, "t1"]
  ]);
  assert.deepEqual(stored("product-number"), [
    ["ru", "600", 1, "t1"],
    ["uk", "600", 1, "t1"],
    ["ru", "901", 1, "t1"],
    ["uk", "443", 1, "t1"]
  ]);
  assert.equal(calls.length, before + 4);
});

test("concurrent lookups of one URL share a single Strapi request", async () => {
  const { calls, hooks, findProductPath } = setUpRoute();
  let release;
  hooks.answer = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const pending = Array.from({ length: 4 }, () =>
    findProductPath("uk", "443-old")
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls.length, 1);
  release();
  for (const result of await Promise.all(pending)) {
    assert.deepEqual(result, TOBACCO);
  }
  hooks.answer = undefined;
  assert.deepEqual(await findProductPath("uk", "443-old"), TOBACCO);
  assert.equal(calls.length, 1);
});

test("a failed lookup is reported, never cached, and retried next time", async () => {
  const { calls, stored, hooks, findProductPath } = setUpRoute();
  hooks.answer = () => {
    throw new Error("Strapi is down");
  };
  await assert.rejects(findProductPath("uk", "443-cola"), /Strapi is down/);
  await assert.rejects(findProductPath("ru", "600-coco"), /Strapi is down/);
  hooks.answer = ({ locale }) => {
    if (locale === "ru") throw new Error("Strapi is down");
  };
  await assert.rejects(findProductPath("ru", "600-coco"), /Strapi is down/);
  assert.equal(stored("product-path").length, 0);
  hooks.answer = undefined;
  assert.deepEqual(await findProductPath("uk", "443-cola"), TOBACCO);
  assert.deepEqual(await findProductPath("ru", "600-coco"), COAL);
  assert.equal(calls.length, 7);
  assert.equal(stored("product-path").length, 2);
});

test("a slow Strapi answer fails the lookup instead of holding it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { stored, hooks, findProductPath } = setUpRoute();
  hooks.answer = () => new Promise(() => {});
  const pending = findProductPath("uk", "443-cola");
  await new Promise((resolve) => setImmediate(resolve));
  t.mock.timers.tick(5_000);
  await assert.rejects(pending, /did not answer the product route lookup/);
  assert.equal(stored("product-path").length, 0);
});

test("a number shared by more products than one page holds is not guessed", async () => {
  const crowded = Array.from({ length: PRODUCT_ROUTE_LIMIT + 1 }, (_, index) =>
    row({
      category: "tobacco",
      brand: "crowd",
      compositeId: `77-${String(index).padStart(3, "0")}`,
      odId: 77
    })
  );
  const { stored, findProductPath } = setUpRoute({ catalog: crowded });
  await assert.rejects(
    findProductPath("uk", "77-050"),
    /incomplete product route list/
  );
  assert.equal(stored("product-path").length, 0);
});

const gate = () => {
  let open;
  const opened = new Promise((resolve) => {
    open = resolve;
  });
  return { opened, open };
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("a lookup started before a withdrawal cannot bring the withdrawn path back", async () => {
  const world = setUpRoute({ catalog: [...CATALOG] });
  const held = gate();
  world.hooks.answer = () => held.opened;
  const early = world.findProductPath("uk", "443-cola");
  await settle();
  world.hooks.answer = undefined;
  world.rows.uk = world.rows.uk.filter(
    ({ attributes }) => attributes.compositeId !== "443-cola"
  );
  world.state.publish({ products: [{ odId: 443, compositeId: "443-cola" }] });
  assert.equal(await world.findProductPath("uk", "443-cola"), undefined);
  held.open();
  assert.deepEqual(await early, TOBACCO);
  await settle();
  for (let read = 0; read < 3; read++) {
    assert.equal(await world.findProductPath("uk", "443-cola"), undefined);
  }
  assert.deepEqual(world.stored("product-path"), []);
});

test("a confirmed removal or rename replaces the stored answer at the next publication", async () => {
  const world = setUpRoute({ catalog: [...CATALOG] });
  assert.deepEqual(await world.findProductPath("uk", "443-cola"), TOBACCO);
  assert.deepEqual(await world.findProductPath("uk", "600-coco"), COAL);
  world.rows.uk = world.rows.uk.flatMap((item) => {
    if (item.attributes.compositeId === "443-cola") return [];
    if (item.attributes.compositeId === "600-coco") {
      return [
        row({
          category: "coal",
          type: "kokosove",
          brand: "crown",
          compositeId: "600-coconut",
          odId: 600
        })
      ];
    }
    return [item];
  });
  world.state.publish({
    products: [
      { odId: 443, compositeId: "443-cola" },
      { odId: 600, compositeId: "600-coco" }
    ]
  });
  const before = world.calls.length;
  assert.deepEqual(await world.findProductPath("uk", "443-cola"), TOBACCO);
  assert.deepEqual(await world.findProductPath("uk", "600-coco"), COAL);
  await settle();
  assert.equal(world.calls.length, before + 2);
  assert.equal(await world.findProductPath("uk", "443-cola"), undefined);
  assert.deepEqual(await world.findProductPath("uk", "600-coco"), [
    "coal",
    "kokosove",
    "crown",
    "600-coconut"
  ]);
  assert.equal(world.calls.length, before + 2);
  const revision = world.state.get().revision;
  assert.deepEqual(
    world
      .stored("product-path")
      .filter(([, , number]) => number === revision)
      .map(([locale, id]) => [locale, id]),
    [
      ["uk", "443-cola"],
      ["uk", "600-coco"]
    ]
  );
});

test("a visited legacy URL keeps its redirect without Strapi, and arbitrary suffixes store at most eight entries", async () => {
  const world = setUpRoute();
  assert.deepEqual(await world.findProductPath("uk", "443-old"), TOBACCO);
  world.hooks.answer = () => {
    throw new Error("Strapi is down");
  };
  const errors = console.error;
  console.error = () => {};
  const calls = world.calls.length;
  try {
    assert.deepEqual(await world.findProductPath("uk", "443-old"), TOBACCO);
    assert.equal(world.calls.length, calls);
    for (const id of ["443-another-old-name", "443"]) {
      assert.deepEqual(await world.findProductPath("uk", id), TOBACCO, id);
    }
    await assert.rejects(
      world.findProductPath("uk", "444-old"),
      /Strapi is down/
    );
  } finally {
    console.error = errors;
  }
  world.hooks.answer = undefined;
  for (let index = 0; index < 20; index++) {
    assert.deepEqual(
      await world.findProductPath("uk", `443-probe-${index}`),
      TOBACCO
    );
  }
  const aliases = world.stored("product-path").map(([, id]) => id);
  assert.equal(aliases.length, 8);
  assert.deepEqual(aliases, [
    "443-old",
    ...Array.from({ length: 7 }, (_, index) => `443-probe-${index}`)
  ]);
  assert.deepEqual(world.stored("product-number"), [["uk", "443", 1, "t1"]]);
});

test("a visited legacy URL is answered at once while Strapi hangs", async () => {
  const world = setUpRoute();
  assert.deepEqual(await world.findProductPath("uk", "443-old"), TOBACCO);
  world.state.publish({ products: [{ odId: 443 }] });
  let release;
  world.hooks.answer = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const started = performance.now();
  assert.deepEqual(await world.findProductPath("uk", "443-old"), TOBACCO);
  assert.ok(performance.now() - started < 200);
  const unseen = performance.now();
  assert.deepEqual(await world.findProductPath("uk", "443-unseen"), TOBACCO);
  const waited = performance.now() - unseen;
  assert.ok(waited >= 750 && waited < 1500, `waited ${waited}`);
  release();
  world.hooks.answer = undefined;
});

test("an all-digit id that is a product's exact compositeId wins over the number", async () => {
  const exact = row({
    category: "tobacco",
    brand: "a",
    compositeId: "808",
    odId: 809
  });
  const numbered = row({
    category: "tobacco",
    brand: "b",
    compositeId: "808-new",
    odId: 808
  });
  const world = setUpRoute({ catalog: [exact, numbered], ru: new Set() });
  assert.deepEqual(await world.findProductPath("uk", "808"), [
    "tobacco",
    "a",
    "808"
  ]);
  assert.deepEqual(await world.findProductPath("uk", "808-old"), [
    "tobacco",
    "b",
    "808-new"
  ]);
  world.hooks.answer = () => {
    throw new Error("Strapi is down");
  };
  assert.deepEqual(await world.findProductPath("uk", "808"), [
    "tobacco",
    "a",
    "808"
  ]);
  assert.deepEqual(await world.findProductPath("uk", "808-old"), [
    "tobacco",
    "b",
    "808-new"
  ]);
  assert.deepEqual(world.stored("product-path"), [
    ["uk", "808", 1, "t1"],
    ["uk", "808-old", 1, "t1"]
  ]);
});

test("the route lookup does not depend on the sitemap product list", () => {
  const source = readFileSync(join(src, "lib/productRoute.ts"), "utf8");
  assert.doesNotMatch(source, /catalogProducts|SITEMAP|loadCatalog/);
  const query = print(GET_PRODUCT_ROUTE_QUERY);
  assert.match(query, /filters: \$filters/);
  assert.doesNotMatch(query, /startsWith|contains|\$page\b/);
});

test("the path endpoint answers JSON for known locales only", async () => {
  const asked = [];
  const handler = createLoader({
    "@/lib/productRoute": {
      findProductPath: async (locale, compositeId) => {
        asked.push([locale, compositeId]);
        return compositeId === "443-old" ? TOBACCO : undefined;
      }
    }
  })(join(src, "app/api/product-path/[locale]/[compositeId]/route.ts"));
  assert.equal(handler.dynamic, "force-dynamic");

  const call = (locale, compositeId) =>
    handler.GET(new Request("https://x.example"), {
      params: { locale, compositeId }
    });
  let response = await call("uk", "443-old");
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { path: TOBACCO });
  response = await call("ru", "1-none");
  assert.deepEqual(await response.json(), { path: null });
  response = await call("en", "443-old");
  assert.equal(response.status, 404);
  assert.deepEqual(asked, [
    ["uk", "443-old"],
    ["ru", "1-none"]
  ]);
});

test("a failed path lookup answers 503 without logging the requested URL", async (t) => {
  const logged = [];
  const originalError = console.error;
  console.error = (...args) => logged.push(args);
  t.after(() => {
    console.error = originalError;
  });
  const handler = createLoader({
    "@/lib/productRoute": {
      findProductPath: async (_locale, compositeId) => {
        throw new Error("Upstream lookup failed for " + compositeId);
      }
    }
  })(join(src, "app/api/product-path/[locale]/[compositeId]/route.ts"));
  const response = await handler.GET(new Request("https://x.example"), {
    params: { locale: "uk", compositeId: "443-secret-probe" }
  });
  assert.equal(response.status, 503);
  assert.deepEqual(await response.json(), { path: null });
  assert.deepEqual(logged, [["Product path lookup failed"]]);
});

const setUpMiddleware = (t, answer) => {
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), init });
    return answer(String(url));
  };
  console.error = () => {};
  t.after(() => {
    globalThis.fetch = originalFetch;
    console.error = originalError;
  });
  const { productRedirect } = createLoader({})(
    join(src, "lib/productRedirect.ts")
  );
  const request = (path, init) =>
    productRedirect(new NextRequest(`https://store.example${path}`, init));
  return { calls, request };
};

test("an outdated product URL is redirected permanently to the canonical one", async (t) => {
  const { calls, request } = setUpMiddleware(t, () =>
    Response.json({ path: TOBACCO })
  );
  for (const [path, location] of [
    ["/uk/tobacco/darkside/443-old-name", "/uk/tobacco/darkside/443-cola"],
    ["/uk/tobacco/wrong-brand/443-cola", "/uk/tobacco/darkside/443-cola"],
    ["/uk/hookah/alpha/443-cola", "/uk/tobacco/darkside/443-cola"],
    [
      "/uk/tobacco/darkside/443?utm_source=google&utm_campaign=x&page=2",
      "/uk/tobacco/darkside/443-cola?utm_source=google&utm_campaign=x&page=2"
    ]
  ]) {
    const response = await request(path, {
      headers: { "sec-fetch-dest": "document" }
    });
    assert.equal(response.status, 308, path);
    assert.equal(
      response.headers.get("location"),
      `https://store.example${location}`,
      path
    );
  }
  assert.deepEqual(
    calls.map(({ url }) => url),
    [
      "https://store.example/api/product-path/uk/443-old-name",
      "https://store.example/api/product-path/uk/443-cola",
      "https://store.example/api/product-path/uk/443-cola",
      "https://store.example/api/product-path/uk/443"
    ]
  );
  for (const { init } of calls) {
    assert.equal(init.redirect, "manual");
    assert.ok(init.signal instanceof AbortSignal);
  }
});

test("the canonical URL and unknown products pass through to the page", async (t) => {
  const { request } = setUpMiddleware(t, (url) =>
    Response.json({ path: url.endsWith("/443-cola") ? TOBACCO : null })
  );
  assert.equal(await request("/uk/tobacco/darkside/443-cola"), undefined);
  assert.equal(
    await request("/uk/tobacco/darkside/443-cola?utm_source=x"),
    undefined
  );
  assert.equal(await request("/uk/tobacco/darkside/999-missing"), undefined);
});

test("the lookup runs only for document requests to product URLs", async (t) => {
  const { calls, request } = setUpMiddleware(t, () =>
    Response.json({ path: TOBACCO })
  );
  for (const path of [
    "/uk",
    "/uk/tobacco",
    "/uk/tobacco/darkside",
    "/uk/tobacco/darkside/no-number",
    `/uk/tobacco/darkside/1-${"a".repeat(300)}`,
    "/uk/tobacco/darkside/2147483648-x"
  ]) {
    assert.equal(await request(path), undefined, path);
  }
  for (const destination of ["empty", "script", "image"]) {
    assert.equal(
      await request("/uk/tobacco/darkside/443-old", {
        headers: { "sec-fetch-dest": destination }
      }),
      undefined
    );
  }
  assert.equal(
    await request("/uk/tobacco/darkside/443-old", { method: "POST" }),
    undefined
  );
  assert.equal(calls.length, 0);
});

test("the visitor cookie reaches the lookup only outside production", async (t) => {
  const previous = process.env.VERCEL_ENV;
  t.after(() => {
    if (previous === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = previous;
  });
  const { calls, request } = setUpMiddleware(t, () =>
    Response.json({ path: TOBACCO })
  );
  const withCookie = { headers: { cookie: "_vercel_jwt=abc" } };
  for (const env of ["preview", undefined, "production"]) {
    if (env === undefined) delete process.env.VERCEL_ENV;
    else process.env.VERCEL_ENV = env;
    const response = await request("/uk/tobacco/darkside/443-old", withCookie);
    assert.equal(response.status, 308, env);
  }
  assert.deepEqual(
    calls.map(({ init }) => init.headers.cookie),
    ["_vercel_jwt=abc", "_vercel_jwt=abc", undefined]
  );
});

test("a failed or malformed lookup lets the request through instead of failing it", async (t) => {
  for (const answer of [
    () => {
      throw new TypeError("fetch failed");
    },
    () => new Response("down", { status: 500 }),
    () =>
      new Response(null, {
        status: 307,
        headers: { location: "https://evil.example/x" }
      }),
    () => new Response("not json", { status: 200 }),
    () => Response.json(null),
    () => Response.json({ path: "tobacco/darkside/443-cola" }),
    () => Response.json({ path: "https://evil.example/uk/tobacco/a/1" }),
    () => Response.json({ path: ["tobacco", "//evil.example", "443-cola"] }),
    () => Response.json({ path: ["tobacco", "darkside"] }),
    () => Response.json({ path: ["cola", "a", "b", "443-cola"] }),
    () => Response.json({ path: ["tobacco", "..", "443-cola"] })
  ]) {
    const { request } = setUpMiddleware(t, answer);
    assert.equal(
      await request("/uk/tobacco/darkside/443-old"),
      undefined,
      String(answer)
    );
  }
});

test("the middleware never runs for the lookup endpoint", () => {
  const { pathToRegexp } = appRequire("next/dist/compiled/path-to-regexp");
  const { config } = createLoader({
    "next-intl/middleware": { __esModule: true, default: () => () => null },
    "@/utils/navigation": {}
  })(join(src, "middleware.ts"));
  for (const path of [
    "/api/product-path/uk/443-cola",
    "/api/product-path/ru/1",
    "/api/product-path"
  ]) {
    for (const pattern of config.matcher) {
      assert.equal(
        pathToRegexp(pattern).test(path),
        false,
        `${pattern} ${path}`
      );
    }
  }
  assert.ok(
    config.matcher.some((pattern) =>
      pathToRegexp(pattern).test("/uk/tobacco/darkside/443-cola")
    )
  );
  assert.ok(productPathApiUrl("uk", "1").startsWith("/api/"));
});

test("middleware redirects before the locale handling", async (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ path: COAL });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  const middleware = createLoader({
    "next-intl/middleware": {
      __esModule: true,
      default: () => () => "locale response"
    },
    "@/utils/navigation": {}
  })(join(src, "middleware.ts")).default;

  const misspelled = await middleware(
    new NextRequest("https://store.example/uk/cola/kokosove/crown/600-coco")
  );
  assert.equal(misspelled, "locale response");
  const moved = await middleware(
    new NextRequest("https://store.example/uk/coal/x/crown/600-coco")
  );
  assert.equal(moved.status, 308);
  assert.equal(
    moved.headers.get("location"),
    "https://store.example/uk/coal/kokosove/crown/600-coco"
  );
  assert.equal(
    await middleware(
      new NextRequest("https://store.example/uk/coal/kokosove/crown/600-coco")
    ),
    "locale response"
  );
});
