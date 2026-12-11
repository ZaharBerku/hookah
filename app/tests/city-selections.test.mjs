import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { test } from "node:test";
import { runInThisContext } from "node:vm";

import {
  FIRST_ROWS,
  PRICE_SPREAD,
  RULE_CARDS,
  THIN_STOCK,
  fillRule,
  resolveSelection,
  ruleGroups,
  ruleRecording,
  selectionProblems
} from "./support/landing-selections.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

globalThis.AsyncLocalStorage ??= AsyncLocalStorage;
const { createTranslator } = appRequire("next-intl");
const { createElement } = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { print } = appRequire("graphql");
const { NextRequest } = appRequire("next/server");

const BASE = "https://hookahstore.com.ua";
const LOCALES = ["uk", "ru"];
const SECTIONS = ["hookah", "swipe"];
const messages = Object.fromEntries(
  LOCALES.map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);
const fixture = JSON.parse(
  readFileSync(new URL("./fixtures/landing-selections.json", import.meta.url))
);

const registry = createLoader({})(
  resolve(src, "utils/catalog/catalogLandings.ts")
);
const {
  CATALOG_LANDINGS,
  CITY_SLUGS,
  LANDING_SECTIONS,
  landingPath,
  landingSelectionFilters
} = registry;
const selections = createLoader({})(
  resolve(src, "utils/catalog/landingSelections.ts")
);
const {
  FILL_MIN_UNITS,
  HOOKAH_CITY_RULE,
  HOOKAH_CITY_SELECTION,
  MIN_SELECTION_SIZE,
  SELECTION_SIZE,
  THIN_STOCK_BRANDS,
  isShaftName,
  orderSelection,
  ruleSelection,
  selectionCountFilters,
  selectionFilters,
  shownPrice
} = selections;

const SELECTION_LANDINGS = CATALOG_LANDINGS.filter(
  ({ selection }) => selection
);
const selectionCities = (section) =>
  SELECTION_LANDINGS.filter((landing) => landing.section === section).map(
    ({ slug }) => slug
  );
const textsOf = (locale, section, city) =>
  section === "hookah"
    ? messages[locale].Hookah.Landings[city]
    : messages[locale].CityLandings.swipe.Cities[city];

const pageTextsOf = (locale, section, city) =>
  registry.getCatalogLandingMessages(messages[locale], section, city);

const candidate = (
  odId,
  name,
  price,
  { brand = "brand", likes = 5, model } = {}
) => ({
  attributes: {
    odId,
    productOdId: model ?? odId,
    name,
    price,
    discount: 0,
    likes,
    brand: { data: { attributes: { slug: brand } } }
  }
});
// Hookahs sold whole and shafts across every price band; 9108 is another colour of 9107 and 9301 has no ru copy.
const CANDIDATES = [
  candidate(9101, "Кальян Hornet Tube", 599, { brand: "hornet", likes: 9 }),
  candidate(9102, "КАЛЬЯН YAHYA CAPSULE", 999, { brand: "yahya", likes: 8 }),
  candidate(9103, "Кальян Hornet Nozzle", 1979, { brand: "hornet", likes: 7 }),
  candidate(9104, "КАЛЬЯН GRAMM SOLO", 2400, { brand: "gramm", likes: 7 }),
  candidate(9105, "Кальян Yahya Elegance", 4264, { brand: "yahya", likes: 6 }),
  candidate(9106, "Кальян Totem Monolit Ultra Premium Set", 8145, {
    brand: "totem",
    likes: 6
  }),
  candidate(9107, "Кальян KARMA 3.0 Walnut", 8679, {
    brand: "karma",
    likes: 5
  }),
  candidate(9108, "Кальян KARMA 3.0 Black", 8979, {
    brand: "karma",
    likes: 4,
    model: 9107
  }),
  candidate(9201, "Шахта кальяну Hornet A", 1699, {
    brand: "hornet",
    likes: 9
  }),
  candidate(9202, "Шахта кальяну Tiaga Iris", 2500, { brand: "tiaga" }),
  candidate(9203, "Шахта кальяну Aroma Tango", 3200, { brand: "aroma" }),
  candidate(9204, "Шахта кальяну Totem Idol", 6900, { brand: "totem" }),
  candidate(9301, "Кальян Only In Ukrainian", 1200, { likes: 99 })
];
const CANDIDATE_IDS = {
  assembled: [9101, 9102, 9103, 9104, 9105, 9106, 9107],
  shafts: [9201, 9202, 9203, 9204]
};
const candidatesAnswer = (rows = CANDIDATES) => ({
  primary: { data: rows },
  secondary: {
    data: rows
      .filter(({ attributes }) => attributes.odId !== 9301)
      .map(({ attributes }) => ({ attributes: { odId: attributes.odId } }))
  }
});

const card = (odId, category = "hookah") => {
  const known = CANDIDATES.find(({ attributes }) => attributes.odId === odId);
  return {
    id: String(odId),
    attributes: {
      odId,
      compositeId: `${odId}-product`,
      name: known?.attributes.name ?? `Product ${odId}`,
      price: known?.attributes.price,
      discount: 0,
      category: { data: { attributes: { name: category } } },
      brand: { data: { attributes: { slug: "brand", name: "Brand" } } }
    }
  };
};
const odIdsOf = (products) => products.map(({ attributes }) => attributes.odId);
const operationOf = (query) =>
  query.definitions.find(({ kind }) => kind === "OperationDefinition").name
    .value;
const pickedIds = (filters) =>
  filters?.and?.find((part) => part.odId?.in)?.odId.in ?? [];

// Registry

test("every hookah city page shares one rule and every Swipe city page lists its own packs", () => {
  for (const section of SECTIONS) {
    assert.deepEqual(selectionCities(section), [...CITY_SLUGS], section);
  }
  for (const slug of CITY_SLUGS) {
    const hookah = registry.catalogLandingOf("hookah", slug).selection;
    assert.equal(
      hookah,
      registry.catalogLandingOf("hookah", "kyiv").selection,
      slug
    );
    assert.deepEqual(hookah, HOOKAH_CITY_SELECTION, slug);
    assert.deepEqual(hookah.products, [], slug);
    const swipe = registry.catalogLandingOf("swipe", slug).selection;
    assert.equal(swipe.rule, undefined, slug);
    assert.ok(swipe.products.length > 0, slug);
  }
  assert.deepEqual(
    CATALOG_LANDINGS.filter(({ city, selection }) => !city && selection),
    []
  );
  assert.deepEqual(
    CATALOG_LANDINGS.filter(
      ({ section, selection }) => section === "bong" && selection
    ),
    []
  );
});

test("a selection lists at most 24 distinct products and fills up only by product fields", () => {
  const sortOptions = createLoader({})(
    resolve(src, "utils/catalog/sort.ts")
  ).SORT_OPTIONS;
  const { FILTER_FIELDS } = createLoader({})(
    resolve(src, "utils/catalog/filters.ts")
  );
  for (const { section, slug, selection } of SELECTION_LANDINGS) {
    const ids = selection.products.map(({ id }) => id);
    assert.ok(ids.length <= SELECTION_SIZE, `${section} ${slug}`);
    assert.equal(new Set(ids).size, ids.length, `${section} ${slug}`);
    assert.ok(
      ids.every((id) => Number.isInteger(id) && id > 0),
      `${section} ${slug}`
    );
    assert.ok(
      ids.length || selection.fill?.length || selection.rule,
      `${section} ${slug}`
    );
    for (const { field } of [
      ...(selection.fill ?? []),
      ...(selection.rule?.conditions ?? [])
    ]) {
      assert.ok(FILTER_FIELDS.has(field.split(".")[0]), field);
    }
    if (selection.rule) {
      const { assembled, shafts } = selection.rule.groups;
      assert.ok(assembled.size + shafts.size >= RULE_CARDS);
      assert.ok(assembled.size + shafts.size <= SELECTION_SIZE);
      assert.ok(assembled.size > shafts.size);
      assert.ok(assembled.perBrand >= 1 && shafts.perBrand >= 1);
      const bands = selection.rule.priceBands;
      assert.deepEqual(
        [...bands].sort((a, b) => a - b),
        [...bands]
      );
      assert.ok(bands.includes(PRICE_SPREAD[0]) && bands.at(-1) >= 6000);
    }
    if (selection.fillSort) {
      assert.ok(sortOptions.includes(selection.fillSort), selection.fillSort);
    }
  }
});

test("selection filters keep products in stock, in their section and away from unpromoted brands", () => {
  const base = { category: { name: { eq: "hookah" } } };
  const built = selectionFilters(
    {
      products: [
        { id: 7, name: "Seven" },
        { id: 3, name: "Three" }
      ],
      fill: [
        { field: "price", operator: "gte", value: 5000 },
        {
          field: "currentProduct.hookah.height",
          operator: "eq",
          value: "from55"
        }
      ],
      fillSort: "cheap"
    },
    base,
    ["sunpipe"]
  );
  const shared = [
    base,
    { numberOf: { gt: 0 } },
    { brand: { slug: { notIn: ["sunpipe"] } } }
  ];
  assert.deepEqual(built.ids, [7, 3]);
  assert.deepEqual(built.picked, {
    and: [...shared, { odId: { in: [7, 3] } }]
  });
  assert.deepEqual(built.fill, {
    and: [
      ...shared,
      { numberOf: { gte: FILL_MIN_UNITS } },
      { price: { gte: 5000 } },
      { currentProduct: { hookah: { height: { eq: "from55" } } } },
      { odId: { notIn: [7, 3] } }
    ]
  });
  assert.deepEqual(built.sort, ["price:asc", "createdAt:desc"]);
  assert.deepEqual(selectionCountFilters(built), {
    or: [built.picked, built.fill]
  });

  const listed = selectionFilters({ products: [{ id: 1, name: "One" }] }, base);
  assert.equal(listed.fill, null);
  assert.deepEqual(listed.picked, {
    and: [base, { numberOf: { gt: 0 } }, { odId: { in: [1] } }]
  });
  assert.deepEqual(selectionCountFilters(listed), listed.picked);

  for (const landing of SELECTION_LANDINGS) {
    const { picked, fill, candidates } = landingSelectionFilters(landing);
    const section = LANDING_SECTIONS[landing.section];
    for (const part of [picked, fill, candidates].filter(Boolean)) {
      assert.deepEqual(part.and[0].category, {
        name: { eq: section.category }
      });
      if (section.brandSlug) {
        assert.deepEqual(part.and[0].brand, {
          slug: { eq: section.brandSlug }
        });
      }
      assert.deepEqual(part.and[1], { numberOf: { gt: 0 } });
      if (section.excludedBrands) {
        assert.deepEqual(part.and[2], {
          brand: { slug: { notIn: [...section.excludedBrands] } }
        });
      }
    }
  }
  assert.deepEqual([...LANDING_SECTIONS.hookah.excludedBrands].sort(), [
    "2x2-hookah",
    "alpha-hookah",
    "amy",
    "cascade",
    "dud",
    "easy-blow",
    "hi-tech",
    "hoob",
    "kaya",
    "khalil-mamoon",
    "khmara",
    "koress",
    "maklaud",
    "mamay-custom",
    "nube",
    "oduman",
    "paradise",
    "sky-hookah",
    "snake",
    "soft-smoke",
    "sunpipe",
    "t-hookah"
  ]);
});

test("a selection shows its listed products in order, skips sold-out ones and fills up to 24", () => {
  const ids = [5, 1, 9, 4];
  assert.deepEqual(
    odIdsOf(orderSelection(ids, [card(1), card(4), card(5)], [card(20)])),
    [5, 1, 4, 20]
  );
  assert.deepEqual(
    odIdsOf(orderSelection(ids, [card(9), card(77)], [card(9), card(30)])),
    [9, 30]
  );
  const many = Array.from({ length: 30 }, (_, index) => card(100 + index));
  assert.equal(orderSelection([], [], many).length, SELECTION_SIZE);
  assert.deepEqual(orderSelection(ids), []);
});

test("the fill-up never makes a selection longer than its own list", () => {
  const fill = Array.from({ length: 10 }, (_, index) => card(10 + index));
  assert.deepEqual(
    odIdsOf(orderSelection([1, 2, 3, 4], [card(1)], fill)),
    [1, 10, 11, 12]
  );
  const long = Array.from({ length: 30 }, (_, index) => index + 1);
  assert.equal(
    orderSelection(
      long,
      long.map((id) => card(id)),
      fill
    ).length,
    SELECTION_SIZE
  );
});

test("the hookah city rule asks for two units in both locales and leaves out unpromoted brands and thin-stock lines", () => {
  const { candidates, inStock } = landingSelectionFilters(
    registry.catalogLandingOf("hookah", "kyiv")
  );
  assert.deepEqual(candidates.and.slice(0, 3), inStock.and);
  assert.deepEqual(candidates.and.slice(3), [
    { numberOf: { gte: FILL_MIN_UNITS } },
    { brand: { slug: { notIn: [...THIN_STOCK_BRANDS] } } },
    { name: { notContainsi: "monolit optima" } }
  ]);
  const thinLines = THIN_STOCK.map(([line]) => line).sort();
  assert.deepEqual(thinLines, [
    "Adalya",
    "Amotion",
    "Moze",
    "Replica",
    "Storm hookahs",
    "Totem Monolit Optima"
  ]);
  assert.deepEqual([...THIN_STOCK_BRANDS].sort(), [
    "adalya",
    "amotion",
    "moze",
    "replica",
    "storm"
  ]);
});

test("a rule shows whole hookahs, then shafts, one colour per model, by price", () => {
  const { assembled, shafts } = ruleSelection(
    HOOKAH_CITY_RULE,
    CANDIDATES,
    candidatesAnswer().secondary.data.map(({ attributes }) => attributes.odId)
  );
  assert.deepEqual({ assembled, shafts }, CANDIDATE_IDS);
  assert.ok(assembled.every((id) => !isShaftName(card(id).attributes.name)));
  assert.ok(shafts.every((id) => isShaftName(card(id).attributes.name)));
  const prices = (ids) => ids.map((id) => shownPrice(card(id)));
  for (const group of [prices(assembled), prices(shafts)])
    assert.deepEqual(
      group,
      [...group].sort((a, b) => a - b)
    );
  assert.ok(isShaftName("шахта кальяну Lowercase"));
  assert.ok(!isShaftName("Кальян із шахтою"));
});

test("a rule takes the most liked model of each price band in turn, a few per brand", () => {
  const rule = {
    ...HOOKAH_CITY_RULE,
    groups: {
      assembled: { size: 4, perBrand: 2 },
      shafts: { size: 1, perBrand: 1 }
    }
  };
  const rows = [
    candidate(1, "Кальян A", 500, { brand: "a", likes: 10 }),
    candidate(2, "Кальян B", 600, { brand: "a", likes: 9 }),
    candidate(3, "Кальян C", 700, { brand: "a", likes: 8 }),
    candidate(4, "Кальян D", 800, { brand: "b", likes: 1 }),
    candidate(5, "Кальян E", 9000, { brand: "a", likes: 1 }),
    candidate(6, "Кальян F", 9500, { brand: "c", likes: 0 }),
    candidate(7, "Шахта кальяну G", 2000, { brand: "d", likes: 3 }),
    candidate(8, "Шахта кальяну H", 2100, { brand: "e", likes: 4 })
  ];
  const ids = rows.map(({ attributes }) => attributes.odId);
  // 1 and 5 lead their bands; brand a is then full, so 4 and 6 follow.
  assert.deepEqual(ruleSelection(rule, rows, ids), {
    assembled: [1, 4, 5, 6],
    shafts: [8]
  });
  const discounted = candidate(9, "Кальян I", 1600, { brand: "f", likes: 50 });
  discounted.attributes.discount = 10;
  assert.equal(shownPrice(discounted), 1440);
  assert.deepEqual(ruleSelection(rule, [discounted], [9]).assembled, [9]);
  assert.deepEqual(ruleSelection(rule, rows, []), {
    assembled: [],
    shafts: []
  });
  assert.deepEqual(
    ruleSelection(rule, [candidate(10, "Кальян J", 0)], [10]).assembled,
    []
  );
});

test("among equally liked models or colours a rule takes the newer one", () => {
  const rule = {
    ...HOOKAH_CITY_RULE,
    groups: {
      assembled: { size: 1, perBrand: 1 },
      shafts: { size: 1, perBrand: 1 }
    }
  };
  const models = [
    candidate(5, "Кальян Older", 700, { likes: 3 }),
    candidate(7, "Кальян Newer", 800, { likes: 3 })
  ];
  assert.deepEqual(ruleSelection(rule, models, [5, 7]).assembled, [7]);
  const colours = [
    candidate(11, "Кальян Older colour", 900, { likes: 2, model: 20 }),
    candidate(13, "Кальян Newer colour", 900, { likes: 2, model: 20 })
  ];
  assert.deepEqual(ruleSelection(rule, colours, [11, 13]).assembled, [13]);
});

test("both locales show the same rule selection, ranked by the primary locale only", () => {
  const ru = CANDIDATES.map((row) => ({
    attributes: { ...row.attributes, likes: 100 - row.attributes.likes }
  }));
  const ids = candidatesAnswer().secondary.data.map(
    ({ attributes }) => attributes.odId
  );
  assert.deepEqual(
    ruleSelection(HOOKAH_CITY_RULE, CANDIDATES, ids),
    ruleSelection(HOOKAH_CITY_RULE, CANDIDATES, [...ids].reverse())
  );
  assert.notDeepEqual(
    ruleSelection(HOOKAH_CITY_RULE, CANDIDATES, ids),
    ruleSelection(HOOKAH_CITY_RULE, ru, ids)
  );
});

// Reading a selection

const { memoizeInRender } = createLoader({})(
  resolve(src, "lib/catalogRead.ts")
);

const loadReader = ({ answer, degraded = [], calls = [] }) =>
  createLoader({
    "@/lib/server": {
      cachedQuery: async (request) => {
        calls.push(request);
        return { data: await answer(request), loading: false };
      }
    },
    "@/lib/catalogRead": {
      LISTS_PAGE_TAG: "catalog:lists",
      markCatalogDegraded: () => degraded.push(true),
      memoizeInRender
    }
  })(resolve(src, "lib/landingSelection.ts"));

const withRenderStore = async (run) => {
  const previous = globalThis.fetch.__nextGetStaticStore;
  const store = {};
  globalThis.fetch.__nextGetStaticStore = () => ({ getStore: () => store });
  try {
    return await run();
  } finally {
    if (previous) globalThis.fetch.__nextGetStaticStore = previous;
    else delete globalThis.fetch.__nextGetStaticStore;
  }
};

const landingOf = (section, slug) => registry.catalogLandingOf(section, slug);

const REJECTED = {
  graphQLErrors: [{ extensions: { code: "GRAPHQL_VALIDATION_FAILED" } }]
};

test("a selection is read with the catalog list tag and the query its parts need", async (t) => {
  t.mock.method(console, "warn", () => {});
  for (const landing of SELECTION_LANDINGS) {
    const calls = [];
    const { getLandingSelection } = loadReader({
      calls,
      answer: ({ variables }) => ({
        ...(variables.candidates ? candidatesAnswer() : {}),
        ...(variables.picked
          ? {
              picked: {
                data: pickedIds(variables.picked).map((id) => card(id))
              }
            }
          : {}),
        ...(variables.fill ? { fill: { data: [] } } : {})
      })
    });
    const products = await getLandingSelection("ru", landing);
    if (landing.selection.rule) {
      const ids = [...CANDIDATE_IDS.assembled, ...CANDIDATE_IDS.shafts];
      assert.deepEqual(odIdsOf(products), ids);
      assert.deepEqual(
        calls.map(({ query }) => operationOf(query)),
        ["GetLandingCandidates", "GetLandingPicks"]
      );
      assert.deepEqual(calls[0].variables, {
        primary: "uk",
        secondary: "ru",
        candidates: landingSelectionFilters(landing).candidates
      });
      assert.deepEqual(calls[1].variables, {
        locale: "ru",
        picked: landingSelectionFilters(landing, ids).picked
      });
      for (const { pageTags } of calls)
        assert.deepEqual(pageTags, ["catalog:lists"]);
      continue;
    }
    const { ids, picked, fill, sort } = landingSelectionFilters(landing);
    assert.deepEqual(odIdsOf(products), ids.slice(0, SELECTION_SIZE));
    assert.equal(calls.length, 1);
    const [{ query, variables, pageTags }] = calls;
    assert.deepEqual(pageTags, ["catalog:lists"]);
    assert.equal(
      operationOf(query),
      picked && fill
        ? "GetLandingSelection"
        : picked
          ? "GetLandingPicks"
          : "GetLandingFill"
    );
    assert.deepEqual(variables, {
      locale: "ru",
      ...(picked ? { picked } : {}),
      ...(fill ? { fill, sort } : {})
    });
  }
});

test("a page and its metadata read a selection once and report a thin one once", async (t) => {
  const warnings = t.mock.method(console, "warn", () => {});
  const landing = landingOf("swipe", "kyiv");
  const ids = landing.selection.products.map(({ id }) => id);
  const calls = [];
  const { getLandingSelection } = loadReader({
    calls,
    answer: () => ({
      picked: { data: ids.slice(0, 3).map((id) => card(id)) },
      fill: { data: [] }
    })
  });
  await withRenderStore(async () => {
    const [page, metadata] = await Promise.all([
      getLandingSelection("uk", landing, {}),
      getLandingSelection("uk", landing, {})
    ]);
    assert.equal(page, metadata);
    assert.equal((await getLandingSelection("uk", landing)).length, 3);
    await getLandingSelection("ru", landing);
  });
  assert.equal(calls.length, 2);
  assert.equal(warnings.mock.callCount(), 2);
  await withRenderStore(() => getLandingSelection("uk", landing));
  assert.equal(calls.length, 3);
});

test("an empty selection keeps its page only briefly and a thin one is reported", async (t) => {
  const warnings = t.mock.method(console, "warn", () => {});
  const landing = landingOf("swipe", "kyiv");
  const ids = landing.selection.products.map(({ id }) => id);
  const read = async (count, fill = []) => {
    const degraded = [];
    const { getLandingSelection } = loadReader({
      degraded,
      answer: () => ({
        picked: { data: ids.slice(0, count).map((id) => card(id)) },
        fill: { data: fill.map((id) => card(id)) }
      })
    });
    const products = await getLandingSelection("uk", landing);
    return { products: odIdsOf(products), degraded: degraded.length };
  };

  assert.deepEqual(await read(0), { products: [], degraded: 1 });
  assert.equal(warnings.mock.callCount(), 0);
  const thin = await read(MIN_SELECTION_SIZE - 1);
  assert.equal(thin.products.length, MIN_SELECTION_SIZE - 1);
  assert.equal(thin.degraded, 0);
  assert.equal(warnings.mock.callCount(), 1);
  const filled = await read(2, [501, 502, 503, 504, 505, 506]);
  assert.deepEqual(filled.products, [
    ...ids.slice(0, 2),
    501,
    502,
    503,
    504,
    505,
    506
  ]);
  assert.equal(warnings.mock.callCount(), 1);
});

test("a rejected fill-up falls back to the listed products, and other failures fail the render", async (t) => {
  const warnings = t.mock.method(console, "warn", () => {});
  const landing = landingOf("swipe", "odesa");
  const ids = landing.selection.products.map(({ id }) => id);
  const calls = [];
  const degraded = [];
  const fillRejected = loadReader({
    calls,
    degraded,
    answer: ({ variables }) => {
      if (variables.fill) throw REJECTED;
      return { picked: { data: ids.map((id) => card(id)) } };
    }
  });
  assert.deepEqual(
    odIdsOf(await fillRejected.getLandingSelection("uk", landing)),
    ids
  );
  assert.deepEqual(
    calls.map(({ query }) => operationOf(query)),
    ["GetLandingSelection", "GetLandingPicks"]
  );
  assert.equal(degraded.length, 0);
  assert.match(
    String(warnings.mock.calls[0].arguments[0]),
    /fill-up of tobacco\/swipe\/odesa/
  );

  const allRejected = loadReader({
    degraded,
    answer: () => {
      throw REJECTED;
    }
  });
  assert.deepEqual(await allRejected.getLandingSelection("uk", landing), []);
  assert.equal(degraded.length, 1);
  const failing = loadReader({
    answer: () => {
      throw new Error("socket hang up");
    }
  });
  await assert.rejects(
    failing.getLandingSelection("uk", landing),
    /socket hang up/
  );
});

test("a tracked city URL waits for its selection only as long as a listing does", async (t) => {
  t.mock.method(console, "warn", () => {});
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  const landing = landingOf("swipe", "lviv");
  const ids = landing.selection.products.map(({ id }) => id);
  let hang = false;
  const degraded = [];
  const { getLandingSelection } = loadReader({
    degraded,
    answer: () =>
      hang
        ? new Promise(() => {})
        : {
            picked: { data: ids.map((id) => card(id)) },
            fill: { data: [] }
          }
  });
  const tracked = () => ({ utm_source: "news" });
  const late = async (locale, searchParams) => {
    const pending = getLandingSelection(locale, landing, searchParams);
    await Promise.resolve();
    t.mock.timers.tick(3000);
    return pending;
  };

  hang = true;
  assert.deepEqual(await late("ru", tracked()), []);
  assert.equal(degraded.length, 1);

  hang = false;
  assert.deepEqual(
    odIdsOf(await getLandingSelection("uk", landing, tracked())),
    ids
  );
  hang = true;
  assert.deepEqual(odIdsOf(await late("uk", tracked())), ids);
  assert.equal(degraded.length, 2);

  const clean = getLandingSelection("uk", landing, {});
  await Promise.resolve();
  t.mock.timers.tick(40_000);
  await assert.rejects(clean, /timed out/);
});

test("a rule page reads one set of candidates for both locales and splits whole hookahs from shafts", async (t) => {
  const warnings = t.mock.method(console, "warn", () => {});
  const landing = landingOf("hookah", "kyiv");
  const calls = [];
  let soldOut = [];
  const { getLandingSelectionGroups, getLandingSelection } = loadReader({
    calls,
    answer: ({ variables }) =>
      variables.candidates
        ? candidatesAnswer()
        : {
            picked: {
              data: pickedIds(variables.picked)
                .filter((id) => !soldOut.includes(id))
                .map((id) => card(id))
            }
          }
  });
  for (const locale of LOCALES) {
    const { assembled, shafts } = await getLandingSelectionGroups(
      locale,
      landing
    );
    assert.deepEqual(
      { assembled: odIdsOf(assembled), shafts: odIdsOf(shafts) },
      CANDIDATE_IDS,
      locale
    );
  }
  const reads = calls.filter(
    ({ query }) => operationOf(query) === "GetLandingCandidates"
  );
  assert.equal(reads.length, 2);
  assert.deepEqual(reads[0].variables, reads[1].variables);
  soldOut = [9102, 9203];
  assert.deepEqual(odIdsOf(await getLandingSelection("uk", landing)), [
    ...CANDIDATE_IDS.assembled.filter((id) => id !== 9102),
    ...CANDIDATE_IDS.shafts.filter((id) => id !== 9203)
  ]);
  const swipe = await getLandingSelectionGroups(
    "uk",
    landingOf("swipe", "kyiv")
  );
  assert.deepEqual(swipe.shafts, []);
  assert.equal(warnings.mock.callCount(), 0);
});

test("a candidates read that fills its limit is reported, since the least liked may be cut", async (t) => {
  const warnings = t.mock.method(console, "warn", () => {});
  const { CANDIDATE_LIMIT } = createLoader({})(
    resolve(src, "query/landingSelection.ts")
  );
  const read = async (count) => {
    const rows = Array.from({ length: count }, (_, index) =>
      candidate(20000 + index, `Кальян ${index}`, 1000 + index, {
        brand: `b${index}`
      })
    );
    const { getLandingSelection } = loadReader({
      answer: ({ variables }) =>
        variables.candidates
          ? candidatesAnswer(rows)
          : {
              picked: {
                data: pickedIds(variables.picked).map((id) => card(id))
              }
            }
    });
    await getLandingSelection("uk", landingOf("hookah", "kyiv"));
  };
  await read(CANDIDATE_LIMIT - 1);
  assert.equal(warnings.mock.callCount(), 0);
  await read(CANDIDATE_LIMIT);
  assert.equal(warnings.mock.callCount(), 1);
  assert.match(
    String(warnings.mock.calls[0].arguments[0]),
    new RegExp(`hookah/kyiv reached the read limit of ${CANDIDATE_LIMIT}`)
  );
});

test("a rejected candidates read lists a rule page as empty, and other failures fail the render", async (t) => {
  const warnings = t.mock.method(console, "warn", () => {});
  const landing = landingOf("hookah", "odesa");
  const degraded = [];
  const calls = [];
  const rejected = loadReader({
    calls,
    degraded,
    answer: () => {
      throw REJECTED;
    }
  });
  assert.deepEqual(await rejected.getLandingSelection("uk", landing), []);
  assert.equal(calls.length, 1);
  assert.equal(degraded.length, 1);
  assert.match(
    String(warnings.mock.calls[0].arguments[0]),
    /candidates of hookah\/odesa/
  );
  const empty = loadReader({
    degraded,
    answer: () => candidatesAnswer([])
  });
  assert.deepEqual(await empty.getLandingSelection("uk", landing), []);
  assert.equal(degraded.length, 2);
  const failing = loadReader({
    answer: () => {
      throw new Error("socket hang up");
    }
  });
  await assert.rejects(
    failing.getLandingSelection("uk", landing),
    /socket hang up/
  );
});

test("the card queries are only read on the server and the candidates read only as a city page makes it", () => {
  const queries = createLoader({})(resolve(src, "query/landingSelection.ts"));
  const { findAllowedGraphqlOperation } = createLoader({})(
    resolve(src, "lib/graphqlAllowlist.ts")
  );
  for (const [name, aliases] of [
    ["GET_LANDING_PICKS_QUERY", ["picked"]],
    ["GET_LANDING_FILL_QUERY", ["fill"]],
    ["GET_LANDING_SELECTION_QUERY", ["picked", "fill"]]
  ]) {
    const text = print(queries[name]);
    assert.deepEqual(
      [...text.matchAll(/^ {2}(\w+): products_connection/gm)].map(
        ([, alias]) => alias
      ),
      aliases,
      name
    );
    assert.match(text, /\.\.\.ProductCard/);
    assert.match(text, /pagination: \{limit: 24\}/);
    assert.equal(findAllowedGraphqlOperation(text, {}), null, name);
  }
  const candidates = print(queries.GET_LANDING_CANDIDATES_QUERY);
  assert.doesNotMatch(candidates, /ProductCard|descriptionMarkdown/);
  assert.match(candidates, /productOdId/);
  const variables = queries.landingCandidatesVariables(
    landingSelectionFilters(landingOf("hookah", "kyiv")).candidates
  );
  assert.equal(
    findAllowedGraphqlOperation(candidates, variables)?.automationOnly,
    true
  );
  for (const changed of [
    { ...variables, primary: "ru" },
    { ...variables, candidates: { category: { name: { eq: "hookah" } } } },
    { ...variables, extra: 1 },
    {}
  ])
    assert.equal(findAllowedGraphqlOperation(candidates, changed), null);
});

test("the public endpoint answers the candidates read only to the project's automation secret", async (t) => {
  const previous = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  t.after(() => {
    if (previous === undefined)
      delete process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
    else process.env.VERCEL_AUTOMATION_BYPASS_SECRET = previous;
  });
  const upstream = [];
  const { POST } = createLoader({
    "@/lib/catalogTransport": {
      CATALOG_GRAPHQL_PATH: "/graphql?storefront=catalog",
      fetchCatalog: async (url) => {
        upstream.push(url);
        return new Response('{"data":{}}', { status: 200 });
      }
    },
    "@/utils/helpers/getClientIp": { getClientIp: () => "127.0.0.1" }
  })(resolve(src, "app/api/graphql/route.ts"));
  const queries = createLoader({})(resolve(src, "query/landingSelection.ts"));
  const body = JSON.stringify({
    query: print(queries.GET_LANDING_CANDIDATES_QUERY),
    variables: queries.landingCandidatesVariables(
      landingSelectionFilters(landingOf("hookah", "kyiv")).candidates
    )
  });
  const post = async (headers = {}) =>
    (
      await POST(
        new NextRequest("http://localhost/api/graphql", {
          method: "POST",
          body,
          headers
        })
      )
    ).status;
  const BYPASS = "x-vercel-protection-bypass";
  delete process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  assert.equal(await post({ [BYPASS]: "anything" }), 403);
  process.env.VERCEL_AUTOMATION_BYPASS_SECRET = "s3cret-value";
  assert.equal(await post(), 403);
  assert.equal(await post({ [BYPASS]: "s3cret-valuX" }), 403);
  assert.equal(await post({ [BYPASS]: "s3cret" }), 403);
  assert.equal(upstream.length, 0);
  assert.equal(await post({ [BYPASS]: "s3cret-value" }), 200);
  assert.equal(upstream.length, 1);
});

// Pages

const NOT_FOUND = new Error("NEXT_NOT_FOUND");
const Head = () => null;
const Breadcrumb = () => null;
const SectionFAQ = () => null;
const SectionText = () => null;
const ProductsPage = () => null;
const BrandPage = () => null;
const LandingSelection = () => null;

const translations = {
  getMessages: async ({ locale }) => messages[locale],
  getTranslations: async ({ locale, namespace }) =>
    createTranslator({ locale, namespace, messages: messages[locale] })
};

const stocked =
  (inStock = true) =>
  ({ variables }) => ({
    data: {
      ...(variables.candidates
        ? candidatesAnswer(inStock ? CANDIDATES : [])
        : {}),
      ...(variables.picked
        ? {
            picked: {
              data: inStock
                ? pickedIds(variables.picked).map((id) => card(id))
                : []
            }
          }
        : {}),
      ...(variables.fill
        ? { fill: { data: inStock ? [card(9001), card(9002)] : [] } }
        : {})
    }
  });

const loadCityRoute = (section, city, answer = stocked()) => {
  const stubs = {
    "@/componets/molecules/Head": { Head },
    "@/componets/molecules/Breadcrumb": { Breadcrumb },
    "@/componets/organisms/SectionFAQ": { SectionFAQ },
    "@/componets/organisms/SectionText": { SectionText },
    "@/componets/organisms/LandingSelection": { LandingSelection },
    "@/componets/pages/ProductsPage": { ProductsPage },
    "@/componets/pages/BrandPage": { BrandPage },
    "next-intl/server": translations,
    "next/navigation": {
      notFound: () => {
        throw NOT_FOUND;
      }
    },
    "@/lib/server": {
      cachedQuery: async (request) => {
        assert.match(operationOf(request.query), /^GetLanding/);
        return answer(request);
      }
    }
  };
  const module = createLoader(stubs)(
    resolve(
      src,
      "app/[locale]",
      LANDING_SECTIONS[section].path,
      city,
      "page.tsx"
    )
  );
  return { Page: module.default, generateMetadata: module.generateMetadata };
};

const withBase = (t) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
};

const elements = (tree) => [tree.props.children].flat(Infinity).filter(Boolean);
const find = (tree, type) =>
  elements(tree).find((element) => element.type === type);

const alternates = (locale, path) => ({
  canonical: `${BASE}/${locale}/${path}`,
  languages: {
    uk: `${BASE}/uk/${path}`,
    ru: `${BASE}/ru/${path}`,
    "x-default": `${BASE}/uk/${path}`
  }
});

const QUERIES = [
  {},
  { page: "2" },
  { page: "1" },
  { page: "abc" },
  { sort: "cheap" },
  { utm_source: "news", gclid: "x" },
  { "price.between": "1,2" }
];

for (const locale of LOCALES) {
  test(`city pages show their selection, then delivery, texts and FAQ, with no pages in ${locale}`, async (t) => {
    withBase(t);
    for (const { section, slug } of SELECTION_LANDINGS) {
      const texts = pageTextsOf(locale, section, slug);
      const path = `${LANDING_SECTIONS[section].path}/${slug}`;
      const route = loadCityRoute(section, slug);
      for (const searchParams of QUERIES) {
        const params = { locale };
        const metadata = await route.generateMetadata({ params, searchParams });
        assert.equal(metadata.title, texts.Metadata.title, path);
        assert.equal(metadata.description, texts.Metadata.description, path);
        assert.deepEqual(metadata.alternates, alternates(locale, path), path);
        assert.deepEqual(
          metadata.robots,
          registry.catalogLandingOf(section, slug).indexable
            ? undefined
            : { index: false, follow: true },
          path
        );
        assert.equal(metadata.openGraph.url, `${BASE}/${locale}/${path}`);

        const tree = await route.Page({ params, searchParams });
        assert.deepEqual(
          elements(tree).map(({ type }) => type),
          [Head, Breadcrumb, LandingSelection, SectionText, SectionFAQ],
          path
        );
        const { props } = find(tree, LandingSelection);
        assert.equal(props.label, texts.title);
        assert.deepEqual(props.all, {
          href: `/${locale}/${LANDING_SECTIONS[section].path}`,
          label: messages[locale].CityLandings[section].all
        });
        const { sections } = find(tree, SectionText).props;
        if (section === "hookah") {
          assert.deepEqual(odIdsOf(props.products), CANDIDATE_IDS.assembled);
          assert.deepEqual(
            props.groups.map(({ title, note, products }) => ({
              title,
              note,
              ids: odIdsOf(products)
            })),
            [{ ...texts.shafts, ids: CANDIDATE_IDS.shafts }]
          );
          assert.deepEqual(sections.slice(0, -1), texts.delivery);
          assert.equal(sections.at(-1).title, texts.prices.title);
          assert.deepEqual(sections.at(-1).paragraphs, [
            locale === "uk"
              ? "Кальяни на цій сторінці коштують від 599 до 8679 грн, а моделі середнього рівня — від 999 до 8145 грн. Шахти без колби — від 1699 до 6900 грн."
              : "Кальяны на этой странице стоят от 599 до 8679 грн, а модели среднего уровня — от 999 до 8145 грн. Шахты без колбы — от 1699 до 6900 грн.",
            texts.prices.sister
          ]);
        } else {
          const listed = landingSelectionFilters(
            registry.catalogLandingOf(section, slug)
          );
          assert.deepEqual(
            odIdsOf(props.products),
            orderSelection(
              listed.ids,
              listed.ids.map((id) => card(id)),
              listed.fill ? [card(9001), card(9002)] : []
            ).map(({ attributes }) => attributes.odId)
          );
          assert.equal(props.groups, undefined);
          // A city list names the section's other indexable cities, and goes when there are none.
          const others = registry
            .indexableLandingCities(section)
            .filter((city) => city !== slug);
          const expected = [...texts.delivery, ...texts.sections].map(
            (part) => ({
              ...part,
              paragraphs: part.paragraphs.filter(
                (text) => others.length || !text.includes("{citiesOf}")
              )
            })
          );
          assert.equal(sections.length, expected.length, path);
          sections.forEach(({ paragraphs, ...rest }, index) => {
            const { paragraphs: source, ...own } = expected[index];
            assert.deepEqual(rest, own, path);
            assert.equal(paragraphs.length, source.length, path);
            paragraphs.forEach((text, line) => {
              if (!source[line].includes("{citiesOf}"))
                return assert.equal(text, source[line], path);
              for (const city of others)
                assert.ok(
                  text.includes(
                    `](/${locale}/${LANDING_SECTIONS[section].path}/${city})`
                  ),
                  `${path} -> ${city}`
                );
              assert.doesNotMatch(text, /\{\w+\}/, path);
              assert.match(
                text,
                new RegExp(
                  `\\]\\(/${locale}/${LANDING_SECTIONS[section].path}/[a-z]+\\)`
                ),
                path
              );
              assert.ok(!text.includes(`](/${locale}/${path})`), path);
            });
          });
        }
        const faq = find(tree, SectionFAQ).props;
        assert.equal(
          faq.nameTranslations,
          `${LANDING_SECTIONS[section].namespace}.${slug}`
        );
        assert.equal(faq.title, texts.faqTitle, path);
        assert.deepEqual(faq.faq, texts.faq, path);
        const { structuredData } = find(tree, Head).props;
        assert.equal(structuredData["@type"], "FAQPage");
        assert.deepEqual(
          structuredData.mainEntity.map(({ name }) => name),
          texts.faq.map(({ title }) => title),
          path
        );
      }
    }
  });

  test(`the prices block names only prices the page shows in ${locale}`, async (t) => {
    withBase(t);
    const few = CANDIDATES.filter(({ attributes }) =>
      [9101, 9103, 9106, 9201].includes(attributes.odId)
    );
    const route = loadCityRoute("hookah", "rivne", ({ variables }) => ({
      data: variables.candidates
        ? candidatesAnswer(few)
        : {
            picked: { data: pickedIds(variables.picked).map((id) => card(id)) }
          }
    }));
    const tree = await route.Page({ params: { locale }, searchParams: {} });
    const prices = find(tree, SectionText).props.sections.at(-1);
    assert.deepEqual(prices.paragraphs.slice(0, 1), [
      locale === "uk"
        ? "Кальяни на цій сторінці коштують від 599 до 8145 грн."
        : "Кальяны на этой странице стоят от 599 до 8145 грн."
    ]);
    const none = loadCityRoute("hookah", "rivne", stocked(false));
    const empty = await none.Page({ params: { locale }, searchParams: {} });
    assert.deepEqual(
      find(empty, SectionText).props.sections,
      pageTextsOf(locale, "hookah", "rivne").delivery
    );
  });

  test(`a city page with nothing in stock stays out of the index in ${locale}`, async (t) => {
    withBase(t);
    for (const { section, slug } of SELECTION_LANDINGS) {
      const route = loadCityRoute(section, slug, stocked(false));
      const metadata = await route.generateMetadata({
        params: { locale },
        searchParams: {}
      });
      assert.deepEqual(metadata.robots, { index: false, follow: true });
      const tree = await route.Page({ params: { locale }, searchParams: {} });
      assert.deepEqual(find(tree, LandingSelection).props.products, []);
    }
  });
}

const loadSelectionComponent = (links = []) =>
  createLoader({
    "next/link": ({ href, prefetch, className, children, ...rest }) => {
      links.push({ href, prefetch });
      return createElement("a", { href, className, ...rest }, children);
    },
    "next-intl": { useTranslations: () => (key) => key },
    // The stub answers every module of the atoms layer.
    "@/componets/atoms": {
      Button: ({ children, href }) =>
        createElement("button", { "data-href": href }, children),
      Icon: () => null,
      Typography: ({ tag, text }) => createElement(tag, null, text),
      colorClasses: { second: "border" }
    },
    "@/hoc": { WrapperActionsProduct: ({ children }) => children },
    "../ProductList": {
      ProductList: ({ data }) =>
        createElement(
          "ul",
          null,
          data.map(({ attributes }) =>
            createElement(
              "li",
              {
                key: attributes.odId,
                "data-composite-id": attributes.compositeId
              },
              attributes.name
            )
          )
        )
    }
  })(resolve(src, "componets/organisms/LandingSelection/index.tsx"))
    .LandingSelection;

test("the selection grid has no pagination, no more button and links to its whole section", () => {
  const links = [];
  const LandingSelectionView = loadSelectionComponent(links);
  const products = Array.from({ length: 24 }, (_, index) => card(index + 1));
  const markup = renderToStaticMarkup(
    createElement(LandingSelectionView, {
      label: "Кальяни з доставкою в Київ",
      products,
      all: { href: "/uk/hookah", label: "Усі кальяни" }
    })
  );
  assert.match(markup, /<h1[^>]*>Кальяни з доставкою в Київ<\/h1>/);
  assert.equal(markup.match(/data-composite-id=/g).length, 24);
  assert.doesNotMatch(markup, /\?page=|<nav|Button\.More|<button/);
  assert.match(markup, /<a href="\/uk\/hookah"[^>]*>Усі кальяни<\/a>/);
  assert.ok(markup.indexOf("</ul>") < markup.indexOf('href="/uk/hookah"'));
  assert.deepEqual(links, [{ href: "/uk/hookah", prefetch: false }]);

  const grouped = renderToStaticMarkup(
    createElement(LandingSelectionView, {
      label: "Купити кальян у Києві з доставкою",
      products: products.slice(0, 3),
      groups: [
        {
          title: "Шахти без колби",
          note: "Шахта продається без колби.",
          products: products.slice(3, 5)
        },
        { title: "Empty", note: "Nothing", products: [] }
      ],
      all: { href: "/uk/hookah", label: "Усі кальяни" }
    })
  );
  assert.equal(grouped.match(/<h1/g).length, 1);
  assert.match(
    grouped,
    /<h2[^>]*>Шахти без колби<\/h2><p[^>]*>Шахта продається без колби\.<\/p><div[^>]*><ul><li data-composite-id="4-product">/
  );
  assert.equal(grouped.match(/data-composite-id=/g).length, 5);
  assert.doesNotMatch(grouped, /Empty/);
  assert.ok(
    grouped.lastIndexOf("</ul>") < grouped.indexOf('href="/uk/hookah"')
  );

  const empty = renderToStaticMarkup(
    createElement(LandingSelectionView, {
      label: "Swipe",
      products: [],
      all: { href: "/ru/tobacco/swipe", label: "Все смеси Swipe" }
    })
  );
  assert.match(empty, /Product\.isNotHave/);
  assert.match(empty, /<a href="\/ru\/tobacco\/swipe"/);
});

// Old page, sort and filter URLs

const loadMiddleware = (t) => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => Response.json({ path: null });
  t.after(() => {
    globalThis.fetch = originalFetch;
  });
  return createLoader({})(join(src, "middleware.ts")).default;
};

test("old page, sort and filter URLs of a city page move permanently to the city page", async (t) => {
  const middleware = loadMiddleware(t);
  const origin = "https://store.example";
  for (const landing of SELECTION_LANDINGS) {
    for (const locale of LOCALES) {
      const path = `/${locale}/${landingPath(landing)}`;
      for (const [query, kept] of [
        ["?page=2", ""],
        ["?page=1", ""],
        ["?page=abc", ""],
        ["?page=", ""],
        ["?sort=cheap", ""],
        ["?page=3&sort=new", ""],
        ["?brand.slug.in=aroma&page=2", ""],
        ["?page=2&utm_source=news", "?utm_source=news"],
        ["?gclid=abc&page=4&utm_medium=cpc", "?gclid=abc&utm_medium=cpc"]
      ]) {
        for (const method of ["GET", "HEAD"]) {
          const response = await middleware(
            new NextRequest(`${origin}${path}${query}`, { method })
          );
          assert.equal(response.status, 308, `${method} ${path}${query}`);
          assert.equal(
            response.headers.get("location"),
            `${origin}${path}${kept}`,
            `${path}${query}`
          );
        }
      }
      const clean = await middleware(new NextRequest(`${origin}${path}`));
      assert.equal(
        clean.headers.get("x-middleware-rewrite"),
        `${origin}/${locale}/cached-listing/${landingPath(landing)}`
      );
      const tracked = `${origin}${path}?utm_source=news`;
      const dynamic = await middleware(new NextRequest(tracked));
      assert.equal(dynamic.status, 200);
      assert.equal(dynamic.headers.get("x-middleware-rewrite"), tracked);
      const posted = await middleware(
        new NextRequest(`${origin}${path}?page=2`, { method: "POST" })
      );
      assert.notEqual(posted.status, 308);
    }
  }
});

test("parent categories and other landings keep their pages", async (t) => {
  const middleware = loadMiddleware(t);
  const origin = "https://store.example";
  for (const path of [
    "/uk/hookah?page=2",
    "/ru/hookah?sort=cheap",
    "/uk/tobacco/swipe?page=3",
    "/uk/hookah/kalyany-do-1500-hrn?page=2",
    "/ru/hookah/nerzhaviyucha-stal?sort=new",
    "/uk/bong/bonhy/kyiv?page=2",
    "/uk/hookah/kyiv/extra?page=2",
    "/uk/hookah/aroma?page=2"
  ]) {
    const response = await middleware(new NextRequest(`${origin}${path}`));
    assert.notEqual(response.status, 308, path);
  }
});

// Cached copies

test("every city page keeps its static copy, which renders the clean city page", () => {
  const { CACHED_LISTING_ROUTES, cachedListingPathname } = createLoader({})(
    join(src, "lib/cachedListing.ts")
  );
  for (const landing of SELECTION_LANDINGS) {
    const path = landingPath(landing);
    assert.ok(CACHED_LISTING_ROUTES.includes(path), path);
    for (const locale of LOCALES) {
      assert.equal(
        cachedListingPathname(`/${locale}/${path}`),
        `/${locale}/cached-listing/${path}`
      );
    }
    const copy = join(src, "app/[locale]/cached-listing", path, "page.tsx");
    assert.ok(existsSync(copy), copy);
    const source = readFileSync(copy, "utf8");
    assert.match(source, new RegExp(`from "@/app/\\[locale\\]/${path}/page";`));
    assert.match(source, /export default cachedListingPage\(Page\);/);
    assert.match(
      source,
      /export const generateMetadata = cachedListingMetadata\(pageMetadata\);/
    );
    assert.match(source, /export const revalidate = false;/);
  }
});

test("a static copy of a city page renders the same selection as the clean URL", async (t) => {
  withBase(t);
  const events = [];
  for (const { section, slug } of SELECTION_LANDINGS.slice(0, 4)) {
    const path = `${LANDING_SECTIONS[section].path}/${slug}`;
    const copy = createLoader({
      "@/componets/molecules/Head": { Head },
      "@/componets/molecules/Breadcrumb": { Breadcrumb },
      "@/componets/organisms/SectionFAQ": { SectionFAQ },
      "@/componets/organisms/SectionText": { SectionText },
      "@/componets/organisms/LandingSelection": { LandingSelection },
      "@/componets/pages/ProductsPage": { ProductsPage },
      "@/componets/pages/BrandPage": { BrandPage },
      "next-intl/server": {
        ...translations,
        unstable_setRequestLocale: () => {}
      },
      "next/navigation": {
        notFound: () => {
          throw NOT_FOUND;
        }
      },
      "@/lib/server": { cachedQuery: async (request) => stocked()(request) },
      "@/lib/catalogRead": {
        LISTS_PAGE_TAG: "catalog:lists",
        markCatalogDegraded: () => {},
        memoizeInRender,
        confirmCatalogRender: async () => events.push("confirm"),
        catalogNotFound: async () => {
          throw NOT_FOUND;
        }
      }
    })(join(src, "app/[locale]/cached-listing", path, "page.tsx"));
    const direct = loadCityRoute(section, slug);
    for (const locale of LOCALES) {
      const props = { params: { locale }, searchParams: { page: "2" } };
      const cached = find(await copy.default(props), LandingSelection).props;
      const clean = find(
        await direct.Page({ params: { locale }, searchParams: {} }),
        LandingSelection
      ).props;
      assert.deepEqual(odIdsOf(cached.products), odIdsOf(clean.products));
      assert.deepEqual(cached.all, clean.all);
      assert.deepEqual(
        (await copy.generateMetadata(props)).alternates,
        alternates(locale, path)
      );
    }
  }
  assert.ok(events.length > 0);
});

// City names inside delivery sentences

const CITY_FORMS_OF = {
  uk: {
    name: [
      "Київ",
      "Харків",
      "Львів",
      "Одеса",
      "Дніпро",
      "Запоріжжя",
      "Вінниця",
      "Житомир",
      "Хмельницький",
      "Полтава",
      "Черкаси",
      "Рівне"
    ],
    to: [
      "Київ",
      "Харків",
      "Львів",
      "Одесу",
      "Дніпро",
      "Запоріжжя",
      "Вінницю",
      "Житомир",
      "Хмельницький",
      "Полтаву",
      "Черкаси",
      "Рівне"
    ],
    of: [
      "Києва",
      "Харкова",
      "Львова",
      "Одеси",
      "Дніпра",
      "Запоріжжя",
      "Вінниці",
      "Житомира",
      "Хмельницького",
      "Полтави",
      "Черкас",
      "Рівного"
    ]
  },
  ru: {
    name: [
      "Киев",
      "Харьков",
      "Львов",
      "Одесса",
      "Днепр",
      "Запорожье",
      "Винница",
      "Житомир",
      "Хмельницкий",
      "Полтава",
      "Черкассы",
      "Ровно"
    ],
    to: [
      "Киев",
      "Харьков",
      "Львов",
      "Одессу",
      "Днепр",
      "Запорожье",
      "Винницу",
      "Житомир",
      "Хмельницкий",
      "Полтаву",
      "Черкассы",
      "Ровно"
    ],
    of: [
      "Киева",
      "Харькова",
      "Львова",
      "Одессы",
      "Днепра",
      "Запорожья",
      "Винницы",
      "Житомира",
      "Хмельницкого",
      "Полтавы",
      "Черкасс",
      "Ровно"
    ]
  }
};

const AND = { uk: "та", ru: "и" };

test("every city has its name in the nominative, accusative and genitive in both languages", () => {
  for (const locale of LOCALES) {
    assert.equal(messages[locale].CityLandings.and, AND[locale]);
    for (const section of SECTIONS) {
      for (const form of ["name", "to", "of"]) {
        assert.deepEqual(
          CITY_SLUGS.map((city) => textsOf(locale, section, city)[form]),
          CITY_FORMS_OF[locale][form],
          `${locale} ${section} ${form}`
        );
      }
      for (const city of CITY_SLUGS) {
        assert.equal(textsOf(locale, section, city).anchor, undefined, city);
      }
      const { all, lead, heading } = messages[locale].CityLandings[section];
      assert.equal(typeof all, "string");
      assert.equal(lead, undefined);
      assert.equal(heading, undefined);
    }
  }
  assert.equal(messages.uk.Hookah.Main.cityLinks, undefined);
});

const { cityListMarkdown, fillCityList } = createLoader({})(
  resolve(src, "utils/catalog/cityListText.ts")
);

test("a city list joins its last city with the conjunction and drops its sentence when empty", () => {
  const link = (name) => ({ href: `/uk/hookah/${name}`, name });
  assert.equal(cityListMarkdown([link("a")], "та"), "[a](/uk/hookah/a)");
  assert.equal(
    cityListMarkdown([link("a"), link("b")], "та"),
    "[a](/uk/hookah/a) та [b](/uk/hookah/b)"
  );
  assert.equal(
    cityListMarkdown([link("a"), link("b"), link("c")], "и"),
    "[a](/uk/hookah/a), [b](/uk/hookah/b) и [c](/uk/hookah/c)"
  );
  const text =
    "First one. Sent to {cities} today. For {citiesOf} too. Buy: {citiesBuy}. Last.";
  assert.equal(
    fillCityList(text, { cities: "X", citiesOf: "Y", citiesBuy: "Z" }),
    "First one. Sent to X today. For Y too. Buy: Z. Last."
  );
  assert.equal(
    fillCityList(text, { cities: "", citiesOf: "", citiesBuy: "" }),
    "First one. Last."
  );
  assert.equal(
    fillCityList("Shipped to {cities}.", {
      cities: "",
      citiesOf: "",
      citiesBuy: ""
    }),
    ""
  );
});

const markdownLinks = (text) =>
  [...text.matchAll(/\[([^\]]+)\]\(([^)]+)\)/g)].map(([, name, href]) => [
    href,
    name
  ]);

const cityLinksOf = (locale, section, form, cities = CITY_SLUGS) =>
  cities.map((city) => [
    `/${locale}/${LANDING_SECTIONS[section].path}/${city}`,
    textsOf(locale, section, city)[form]
  ]);

const cityPart = (text, section) =>
  markdownLinks(text).filter(([href]) =>
    new RegExp(
      `^/(uk|ru)/${LANDING_SECTIONS[section].path}/(${CITY_SLUGS.join("|")})$`
    ).test(href)
  );

const cityList = (locale, links) =>
  links
    .map(([href, name]) => `[${name}](${href})`)
    .join(", ")
    .replace(/, (?=[^,]*$)/, ` ${AND[locale]} `);

const withIndexable = (section, cities) => (code, options) =>
  runInThisContext(
    options.filename.endsWith(`${sep}catalogLandings.ts`)
      ? code.replace(
          new RegExp(
            `(${section}: \\{[\\s\\S]*?cities: (?:exports\\.)?CITY_SLUGS)(,\\s*indexable: (?:exports\\.)?CITY_SLUGS)?`
          ),
          `$1, indexable: ${JSON.stringify(cities)}`
        )
      : code,
    options
  );

const HomePage = () => null;

const loadHome = (transform) =>
  createLoader(
    {
      "@/componets/organisms/SectionFAQ": { SectionFAQ },
      "@/componets/pages": { HomePage },
      "@/lib/server": {
        getCachedQuery: async () => ({ loading: false, data: {} })
      },
      "next-intl/server": {
        ...translations,
        unstable_setRequestLocale: () => {}
      }
    },
    transform
  )(join(src, "app/[locale]/page.tsx"));

const loadTobacco = (transform) =>
  createLoader(
    {
      "@/componets/molecules/Breadcrumb": { Breadcrumb },
      "@/componets/molecules/Head": { Head },
      "@/componets/organisms/SectionFAQ": { SectionFAQ },
      "@/componets/pages/ProductsPage": { ProductsPage },
      "next-intl/server": translations,
      "@/lib/productList": {
        canonicalListPage: () => 1,
        getInitialProductList: async () => null
      },
      "@/lib/server": {
        getCachedQuery: async () => ({
          loading: false,
          data: { brands: { data: [] } }
        })
      }
    },
    transform
  )(join(src, "app/[locale]/tobacco/page.tsx"));

const faqWithCities = (faq, section) =>
  faq.filter(({ subtitle }) => cityPart(subtitle, section).length);

const buyLinksOf = (locale, cities = CITY_SLUGS) =>
  cityLinksOf(locale, "hookah", "in", cities).map(([href, name]) => [
    href,
    `${messages[locale].CityLandings.hookah.buy} ${name}`
  ]);

test("home links every hookah city with a buying phrase inside its delivery answer below the products, with no list of its own", async () => {
  const page = loadHome();
  const hrefs = {};
  for (const locale of LOCALES) {
    const tree = await page.default({ params: { locale } });
    const types = elements(tree).map(({ type }) => type);
    assert.deepEqual(types.slice(types.indexOf("h1") + 1), [
      HomePage,
      SectionFAQ
    ]);
    const { faq } = find(tree, SectionFAQ).props;
    const source = messages[locale].Home.Main.faq;
    assert.equal(faq.length, source.length);
    const [delivery, ...others] = faqWithCities(faq, "hookah");
    assert.equal(others.length, 0);
    assert.equal(
      delivery.title,
      source.find(({ subtitle }) => subtitle.includes("{citiesBuy}")).title
    );
    assert.deepEqual(cityPart(delivery.subtitle, "hookah"), buyLinksOf(locale));
    assert.ok(delivery.subtitle.includes(cityList(locale, buyLinksOf(locale))));
    assert.ok(!faq.some(({ subtitle }) => subtitle.includes("{")));
    hrefs[locale] = markdownLinks(delivery.subtitle).map(([href]) =>
      href.replace(/^\/(uk|ru)\//, "/")
    );
  }
  assert.deepEqual(hrefs.ru, hrefs.uk);
});

test("/tobacco names Swipe cities inside one FAQ answer below the products and in its structured data", async () => {
  const page = loadTobacco();
  const hrefs = {};
  for (const locale of LOCALES) {
    const tree = await page.default({ params: { locale }, searchParams: {} });
    assert.deepEqual(
      elements(tree).map(({ type }) => type),
      [Head, Breadcrumb, ProductsPage, SectionFAQ]
    );
    const { faq } = find(tree, SectionFAQ).props;
    const [answer, ...others] = faqWithCities(faq, "swipe");
    assert.equal(others.length, 0);
    assert.deepEqual(
      cityPart(answer.subtitle, "swipe"),
      cityLinksOf(locale, "swipe", "to")
    );
    assert.ok(
      markdownLinks(answer.subtitle).some(
        ([href]) => href === `/${locale}/delivery-payment`
      )
    );
    const schema = find(tree, Head).props.structuredData;
    const text = schema.mainEntity.map(
      ({ acceptedAnswer }) => acceptedAnswer.text
    );
    assert.ok(!text.join(" ").includes("{"));
    assert.ok(text.join(" ").includes(CITY_FORMS_OF[locale].to.at(-1)));
    assert.ok(!text.join(" ").includes("](/"));
    hrefs[locale] = markdownLinks(answer.subtitle).map(([href]) =>
      href.replace(/^\/(uk|ru)\//, "/")
    );
  }
  assert.deepEqual(hrefs.ru, hrefs.uk);
});

test("a city closed to indexing drops out of the home and /tobacco sentences, which stay whole", async () => {
  const home = loadHome(withIndexable("hookah", ["kyiv", "lviv"]));
  const tobacco = loadTobacco(withIndexable("swipe", ["odesa"]));
  for (const locale of LOCALES) {
    const [delivery] = faqWithCities(
      find(await home.default({ params: { locale } }), SectionFAQ).props.faq,
      "hookah"
    );
    const pair = buyLinksOf(locale, ["kyiv", "lviv"]);
    assert.deepEqual(cityPart(delivery.subtitle, "hookah"), pair);
    assert.ok(delivery.subtitle.includes(`${cityList(locale, pair)}.`));
    const [answer] = faqWithCities(
      find(
        await tobacco.default({ params: { locale }, searchParams: {} }),
        SectionFAQ
      ).props.faq,
      "swipe"
    );
    const one = cityLinksOf(locale, "swipe", "to", ["odesa"]);
    assert.deepEqual(cityPart(answer.subtitle, "swipe"), one);
    assert.ok(answer.subtitle.includes(` ${cityList(locale, one)}.`));
  }
});

test("a FAQ given its answers renders them as paragraphs with plain links", async () => {
  const { createComponent } = createLoader({})(
    resolve(src, "utils/helpers/createComponent.helper.tsx")
  );
  const { SectionFAQ: RealFAQ } = createLoader({
    "@/utils/helpers": { createComponent, getLocale: ({ locale }) => locale },
    "next-intl/server": {
      getTranslations: async () =>
        Object.assign(() => "FAQ", {
          raw: () => [{ title: "Raw", subtitle: "Raw" }]
        })
    }
  })(resolve(src, "componets/organisms/SectionFAQ/index.tsx"));
  const subtitle = `Shipped to ${cityList("uk", cityLinksOf("uk", "hookah", "to"))}.`;
  const html = renderToStaticMarkup(
    await RealFAQ({
      nameTranslations: "FAQ",
      faq: [{ title: "Delivery", subtitle }],
      params: { locale: "uk" }
    })
  );
  assert.doesNotMatch(html, />Raw</);
  const paragraph = html.match(/<p[^>]*>([\s\S]*?)<\/p>/)[1];
  assert.deepEqual(
    [...paragraph.matchAll(/<a[^>]*href="([^"]+)"[^>]*>([^<]+)<\/a>/g)].map(
      ([, href, name]) => [href, name]
    ),
    cityLinksOf("uk", "hookah", "to")
  );
  assert.doesNotMatch(html, /<nav|<ul|title=/);
});

// Totals

test("sitemap and noindex totals count what a city selection can show", () => {
  const { landingTotalsVariables } = createLoader({})(
    resolve(src, "query/landingTotals.ts")
  );
  const variables = landingTotalsVariables("uk");
  CATALOG_LANDINGS.forEach((landing, index) => {
    if (!landing.selection) return;
    const built = landingSelectionFilters(landing);
    assert.deepEqual(
      variables[`l${index}`],
      selectionCountFilters(built),
      landingPath(landing)
    );
  });
});

test("a rejected fill-up or rule counts that city by its listed or in-stock products and keeps every other total", async (t) => {
  const warnings = t.mock.method(console, "warn", () => {});
  const { landingTotalsVariables } = createLoader({})(
    resolve(src, "query/landingTotals.ts")
  );
  const seen = [];
  const { fetchLandingTotals } = createLoader({
    "@/lib/server": {
      fetchCatalogData: async (query, variables) => {
        seen.push(variables);
        const fills = Object.values(variables).some((filters) =>
          JSON.stringify(filters)?.includes('"numberOf":{"gte"')
        );
        if (fills) throw REJECTED;
        return Object.fromEntries(
          CATALOG_LANDINGS.map((_, index) => [
            `l${index}`,
            { meta: { pagination: { total: index + 1 } } }
          ])
        );
      }
    }
  })(resolve(src, "lib/landingTotals.ts"));
  const totals = await fetchLandingTotals("uk", new AbortController().signal);
  assert.deepEqual(
    totals,
    Object.fromEntries(
      CATALOG_LANDINGS.map((landing, index) => [
        landingPath(landing),
        index + 1
      ])
    )
  );
  const baseCalls = seen.filter((variables) => "l0" in variables);
  assert.equal(baseCalls.length, 2);
  assert.equal(seen.length, 3);
  assert.deepEqual(
    baseCalls[1],
    landingTotalsVariables("uk", { picksOnly: true, group: "base" })
  );
  CATALOG_LANDINGS.forEach((landing, index) => {
    if (!(`l${index}` in baseCalls[1])) return;
    const built = landingSelectionFilters(landing);
    assert.deepEqual(
      baseCalls[1][`l${index}`],
      built
        ? built.candidates
          ? built.inStock
          : built.picked
        : baseCalls[0][`l${index}`],
      landingPath(landing)
    );
  });
  assert.equal(warnings.mock.callCount(), 1);
});

test("a city sitemap entry dates from its newest listed product, never before its last edit", () => {
  const { CITY_PAGES_EDITED_AT } = registry;
  const sitemapLandings = createLoader({})(
    resolve(src, "app/sitemapCatalogLandings.ts")
  ).default;
  const parentDate = new Date("2026-12-20T10:00:00.000Z");
  const index = { uk: new Map(), ru: new Map() };
  index.uk.set("hookah", parentDate);
  index.ru.set("hookah", parentDate);
  const totals = Object.fromEntries(
    CATALOG_LANDINGS.map((landing) => [landingPath(landing), 3])
  );
  const [kyivPick] = landingOf("swipe", "kyiv").selection.products;
  const stranger = 99999;
  const entries = sitemapLandings(index, { uk: totals, ru: totals }, [
    {
      attributes: {
        compositeId: `${kyivPick.id}-pick`,
        updatedAt: "2026-12-15T08:00:00.000Z",
        ruUpdatedAt: "2026-12-16T08:00:00.000Z"
      }
    },
    {
      attributes: {
        compositeId: `${stranger}-other`,
        updatedAt: "2026-12-30T08:00:00.000Z"
      }
    }
  ]);
  const dateOf = (locale, path) =>
    entries
      .find(({ url }) => url === `${BASE}/${locale}/${path}`)
      ?.lastModified?.toISOString();
  assert.equal(dateOf("uk", "tobacco/swipe/kyiv"), "2026-12-15T08:00:00.000Z");
  assert.equal(dateOf("ru", "tobacco/swipe/kyiv"), "2026-12-16T08:00:00.000Z");
  assert.equal(
    dateOf("uk", "tobacco/swipe/lviv"),
    CITY_PAGES_EDITED_AT.toISOString()
  );
  for (const locale of LOCALES)
    assert.equal(
      dateOf(locale, "hookah/kyiv"),
      CITY_PAGES_EDITED_AT.toISOString()
    );
  assert.equal(
    dateOf("uk", "hookah/kalyany-do-1500-hrn"),
    parentDate.toISOString()
  );
  const old = sitemapLandings(index, { uk: totals, ru: totals }, [
    {
      attributes: {
        compositeId: `${kyivPick.id}-pick`,
        updatedAt: "2020-01-01T00:00:00.000Z"
      }
    }
  ]);
  assert.equal(
    old
      .find(({ url }) => url === `${BASE}/uk/tobacco/swipe/kyiv`)
      .lastModified.toISOString(),
    CITY_PAGES_EDITED_AT.toISOString()
  );
});

// Data, checked against the catalog the fixture recorded

const sameSet = (a, b) =>
  a.length === b.length && a.every((id) => b.includes(id));
const overlap = (a, b) => a.filter((id) => b.includes(id)).length;
const recorded = (section, slug) => ({
  catalog: fixture.catalog[section] ?? {},
  candidates: fixture.fills[section]?.[slug]?.candidates,
  parentFirstPage: fixture.parentFirstPage[section],
  rule: fixture.rules?.[section]
});
const resolved = (section, slug, locale) =>
  resolveSelection(landingOf(section, slug), recorded(section, slug), locale);
const ruleRows = new Map(
  (fixture.rules?.hookah?.primary ?? []).map((row) => [
    row.attributes.odId,
    row.attributes
  ])
);
const hookahCards = () => resolved("hookah", "kyiv", "uk");

test("the fixture holds a recent catalog and a fill-up or rule recording for every selection in the code", () => {
  assert.ok(Number.isFinite(Date.parse(fixture.recordedAt)));
  for (const { section, slug, selection } of SELECTION_LANDINGS) {
    const fill = fixture.fills[section]?.[slug];
    const hint = `${section} ${slug}: run node tests/fixtures/landing-selections.mjs --city ${section}/${slug}`;
    if (selection.rule) {
      const rule = fixture.rules?.[section];
      assert.equal(fill, undefined, hint);
      assert.deepEqual(
        { rule: rule?.rule, variables: rule?.variables },
        ruleRecording(landingOf(section, slug)),
        hint
      );
      assert.ok(Array.isArray(rule.primary) && rule.primary.length, hint);
      assert.ok(Array.isArray(rule.secondary) && rule.secondary.length, hint);
      continue;
    }
    if (!selection.fill?.length) {
      assert.equal(fill, undefined, hint);
      continue;
    }
    assert.deepEqual(fill?.rule, fillRule(landingOf(section, slug)), hint);
    for (const locale of LOCALES) {
      assert.ok(Array.isArray(fill.candidates[locale]), hint);
    }
  }
  assert.equal(fixture.catalog.hookah, undefined);
  assert.equal(fixture.fills.hookah, undefined);
});

test("every listed Swipe pack exists in both locales, was in stock and is promoted", () => {
  for (const { section, slug, selection } of SELECTION_LANDINGS) {
    const catalog = fixture.catalog[section] ?? {};
    for (const { id, name } of selection.products) {
      const product = catalog[id];
      const label = `${section} ${slug} ${id} ${name}`;
      assert.ok(product, label);
      for (const locale of LOCALES) {
        assert.ok(product.units[locale] > 0, `${label} ${locale}`);
      }
    }
  }
});

test("no Swipe city page opens with a product from its parent's first page", () => {
  for (const slug of selectionCities("swipe")) {
    for (const locale of LOCALES) {
      const parent = fixture.parentFirstPage.swipe[locale];
      const first = resolved("swipe", slug, locale).slice(0, FIRST_ROWS);
      assert.equal(first.length, FIRST_ROWS, `${slug} ${locale}`);
      assert.deepEqual(
        first.filter((id) => parent.includes(id)),
        [],
        `${slug} ${locale}`
      );
    }
  }
});

test("a Swipe city page keeps at least eight cards once its single-unit picks sell", () => {
  for (const slug of selectionCities("swipe")) {
    const landing = landingOf("swipe", slug);
    assert.ok(landing.selection.fill?.length, slug);
    for (const locale of LOCALES) {
      const sold = resolveSelection(landing, recorded("swipe", slug), locale, {
        sold: true
      });
      assert.ok(
        sold.length >= MIN_SELECTION_SIZE,
        `${slug} ${locale}: ${sold.length}`
      );
    }
  }
});

test("every hookah city page shows the same cards in both locales", () => {
  const shown = hookahCards();
  for (const slug of selectionCities("hookah"))
    for (const locale of LOCALES)
      assert.deepEqual(
        resolved("hookah", slug, locale),
        shown,
        `${slug} ${locale}`
      );
  const inBoth = new Set(fixture.rules.hookah.secondary);
  assert.ok(shown.every((id) => inBoth.has(id) && ruleRows.has(id)));
});

test("hookah city pages show 16 to 24 cards, whole hookahs first, then shafts", () => {
  const { assembled, shafts } = ruleGroups(
    landingOf("hookah", "kyiv"),
    fixture.rules.hookah
  );
  const total = assembled.length + shafts.length;
  assert.ok(total >= RULE_CARDS && total <= SELECTION_SIZE, `${total}`);
  assert.deepEqual(hookahCards(), [...assembled, ...shafts]);
  assert.ok(assembled.length > shafts.length);
  for (const id of assembled)
    assert.ok(!isShaftName(ruleRows.get(id).name), ruleRows.get(id).name);
  for (const id of shafts)
    assert.ok(isShaftName(ruleRows.get(id).name), ruleRows.get(id).name);
});

test("hookah city pages span every price level, one colour per model", () => {
  const { assembled, shafts } = ruleGroups(
    landingOf("hookah", "kyiv"),
    fixture.rules.hookah
  );
  const price = (id) => shownPrice({ attributes: ruleRows.get(id) });
  const [low, high] = PRICE_SPREAD;
  const offered = fixture.rules.hookah.secondary
    .filter((id) => ruleRows.has(id))
    .map(price);
  if (offered.some((value) => value < low))
    assert.ok(assembled.some((id) => price(id) < low));
  if (offered.some((value) => value > high))
    assert.ok(assembled.some((id) => price(id) > high));
  for (const group of [assembled, shafts]) {
    const prices = group.map(price);
    assert.deepEqual(
      prices,
      [...prices].sort((a, b) => a - b)
    );
  }
  const cheapest = Math.min(
    ...[...ruleRows.values()]
      .filter(({ name }) => !isShaftName(name))
      .map((attributes) => shownPrice({ attributes }))
  );
  assert.equal(price(assembled[0]), cheapest);
  const models = hookahCards().map((id) => ruleRows.get(id).productOdId);
  assert.equal(new Set(models).size, models.length);
  const brands = new Set(
    hookahCards().map((id) => ruleRows.get(id).brand.data.attributes.slug)
  );
  assert.ok(brands.size >= 5, [...brands].join(" "));
});

test("hookah city pages show no unpromoted brand and no thin-stock line", () => {
  const excluded = [
    ...LANDING_SECTIONS.hookah.excludedBrands,
    ...THIN_STOCK_BRANDS
  ];
  for (const id of hookahCards()) {
    const { name, brand } = ruleRows.get(id);
    assert.ok(!excluded.includes(brand.data.attributes.slug), name);
    for (const [line, pattern] of THIN_STOCK)
      assert.doesNotMatch(name, pattern, line);
  }
  for (const row of fixture.rules.hookah.primary) {
    assert.ok(!excluded.includes(row.attributes.brand.data.attributes.slug));
  }
});

test("hookah city pages differ from the first page of /hookah", () => {
  for (const locale of LOCALES) {
    const parent = fixture.parentFirstPage.hookah[locale];
    assert.equal(parent.length, SELECTION_SIZE, locale);
    assert.ok(!sameSet(hookahCards(), parent), locale);
    assert.ok(
      overlap(hookahCards(), parent) * 2 <= hookahCards().length,
      locale
    );
  }
});

test("the fixture check reports what would break a city page", () => {
  const landing = landingOf("swipe", "poltava");
  const ids = landing.selection.products.map(({ id }) => id);
  const catalog = Object.fromEntries(
    ids.map((id) => [
      id,
      { name: `Pack ${id}`, brand: "swipe", units: { uk: 1, ru: 1 } }
    ])
  );
  catalog[ids[0]] = { ...catalog[ids[0]], units: { uk: 0, ru: 1 } };
  delete catalog[ids[1]].units.ru;
  const parentFirstPage = { uk: [ids[2]], ru: [ids[2]] };
  const { problems, warnings } = selectionProblems(landing, {
    catalog,
    candidates: { uk: [], ru: [] },
    parentFirstPage
  });
  const text = problems.join("\n");
  assert.match(text, new RegExp(`pick ${ids[0]} .* sold out in uk`));
  assert.match(text, new RegExp(`pick ${ids[1]} .* missing in ru`));
  assert.match(
    text,
    new RegExp(`cards ${ids[2]} \\(#\\d\\) are on the parent's first page`)
  );
  assert.match(text, /would show 0 cards once its single-unit picks sell/);
  assert.deepEqual(warnings, []);

  const hookah = landingOf("hookah", "kyiv");
  const thin = (rows, parent = []) =>
    selectionProblems(hookah, {
      parentFirstPage: { uk: parent, ru: parent },
      rule: {
        primary: rows,
        secondary: rows.map(({ attributes }) => attributes.odId)
      }
    });
  const storm = candidate(1, "Кальян Storm Mini", 900, { brand: "sunpipe" });
  const cheap = candidate(2, "Кальян Cheap", 700, { brand: "a" });
  const dear = candidate(3, "Кальян Dear", 9000, { brand: "b" });
  const shaft = candidate(4, "Шахта кальяну Dear", 9500, { brand: "c" });
  const found = thin([storm, cheap, shaft]).problems.join("\n");
  assert.match(found, /excluded brand sunpipe/);
  assert.match(found, /thin-stock line Storm hookahs/);
  assert.match(found, /shows 3 cards/);
  assert.match(found, /no whole hookah above 6000/);
  const many = Array.from({ length: 10 }, (_, index) =>
    candidate(10 + index, `Кальян ${index}`, 2000 + index, {
      brand: `b${index}`
    })
  );
  const spread = thin([...many, cheap, dear]);
  assert.deepEqual(spread.problems, []);
  assert.deepEqual(spread.warnings, ["hookah kyiv: shows 12 cards"]);
  const same = thin(
    [...many, cheap, dear],
    [...many, cheap, dear].map(({ attributes }) => attributes.odId)
  );
  assert.match(same.problems.join("\n"), /shows the parent's first page/);
});

test("Swipe city selections differ from each other and from their section's first page", () => {
  const cities = selectionCities("swipe");
  for (const locale of LOCALES) {
    const parent = fixture.parentFirstPage.swipe[locale];
    assert.equal(parent.length, SELECTION_SIZE, locale);
    const shown = Object.fromEntries(
      cities.map((city) => [city, resolved("swipe", city, locale)])
    );
    for (const city of cities) {
      const ids = shown[city];
      const label = `swipe ${city} ${locale}`;
      assert.ok(ids.length >= MIN_SELECTION_SIZE, label);
      assert.ok(ids.length <= SELECTION_SIZE, label);
      assert.ok(!sameSet(ids, parent), label);
      assert.ok(overlap(ids, parent) * 3 <= ids.length, label);
    }
    cities.forEach((a, index) => {
      for (const b of cities.slice(index + 1)) {
        assert.ok(!sameSet(shown[a], shown[b]), `swipe ${a} ${b} ${locale}`);
      }
    });
  }
});

test("a Swipe city page shows every in-stock Swipe pack its text links", () => {
  const catalog = fixture.catalog.swipe;
  for (const locale of LOCALES) {
    for (const city of selectionCities("swipe")) {
      const text = JSON.stringify(textsOf(locale, "swipe", city));
      const linked = [
        ...text.matchAll(/\]\(\/(?:uk|ru)\/tobacco\/swipe\/(\d+)-[^)]*\)/g)
      ].map(([, id]) => Number(id));
      const shown = resolved("swipe", city, locale);
      for (const id of linked) {
        if (!(catalog[id]?.units[locale] > 0)) continue;
        assert.ok(shown.includes(id), `${city} ${locale} ${id}`);
      }
    }
  }
});
