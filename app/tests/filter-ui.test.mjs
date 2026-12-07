import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { mock, test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { createTranslator } = appRequire("next-intl");

const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(
        new URL(`../messages/${locale}.json`, import.meta.url),
        "utf8"
      )
    )
  ])
);

const request = (overrides = {}) => ({
  locale: "uk",
  filters: { category: { name: { eq: "accessory" } } },
  groups: [{ field: "brand.slug.in", values: ["a", "b"] }],
  ...overrides
});

const jsonResponse = (status, body) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body
});

const loadClient = () =>
  createLoader({})(resolve(src, "lib/filterFacetsClient.ts"));

test("identical requests share one fetch", async (t) => {
  const facets = { total: 2, counts: { "brand.slug.in": { a: 2, b: 0 } } };
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    jsonResponse(200, { facets })
  );
  const { fetchFilterFacets } = loadClient();

  const first = fetchFilterFacets(request());
  const second = fetchFilterFacets(request());
  assert.equal(first, second);
  assert.deepEqual(await first, facets);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, init] = fetch.mock.calls[0].arguments;
  assert.equal(url, "/api/filter-facets");
  assert.equal(init.method, "POST");
  assert.deepEqual(JSON.parse(init.body), request());

  await fetchFilterFacets(request());
  assert.equal(fetch.mock.callCount(), 1);

  for (let index = 0; index < 50; index += 1) {
    await fetchFilterFacets(request({ filters: { price: { gt: index } } }));
  }
  assert.equal(fetch.mock.callCount(), 51);
  await fetchFilterFacets(request());
  assert.equal(fetch.mock.callCount(), 52);
});

test("fetchFilterFacets returns null on failure", async (t) => {
  const { fetchFilterFacets } = loadClient();
  const answers = [
    async () => jsonResponse(429, { error: "Too many requests" }),
    async () => jsonResponse(400, { facets: null }),
    async () => jsonResponse(200, { facets: null }),
    async () => jsonResponse(200, { facets: { total: "2" } }),
    async () => {
      throw new TypeError("Failed to fetch");
    }
  ];
  for (const [index, answer] of answers.entries()) {
    const fetch = t.mock.method(globalThis, "fetch", answer);
    assert.equal(
      await fetchFilterFacets(request({ filters: { price: { gt: index } } })),
      null
    );
    assert.equal(fetch.mock.callCount(), 1);
    fetch.mock.restore();
  }

  const fetch = t.mock.method(globalThis, "fetch", async () =>
    jsonResponse(200, { facets: { total: 1, counts: {} } })
  );
  assert.deepEqual(
    await fetchFilterFacets(request({ filters: { price: { gt: 0 } } })),
    { total: 1, counts: {} }
  );
  assert.equal(fetch.mock.callCount(), 1);
});

const loadHook = (fetchFilterFacets) => {
  const state = { initialized: false, value: undefined };
  const fakeReact = {
    useState: (initial) => {
      if (!state.initialized) {
        state.initialized = true;
        state.value = initial;
      }
      return [state.value, (next) => (state.value = next)];
    },
    useEffect: (effect, deps) => {
      if (state.deps && deps.every((dep, i) => dep === state.deps[i])) return;
      state.deps = deps;
      state.cleanup?.();
      state.cleanup = effect();
    }
  };
  const { useFilterFacets } = createLoader({
    react: fakeReact,
    "@/lib/filterFacetsClient": { fetchFilterFacets }
  })(resolve(src, "hooks/useFilterFacets.ts"));
  return useFilterFacets;
};

const settle = async () => {
  for (let index = 0; index < 3; index += 1) await Promise.resolve();
};

test("facet answers wait for the debounce and stale answers are ignored", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const resolvers = [];
  const fetchFilterFacets = mock.fn(
    () => new Promise((resolveAnswer) => resolvers.push(resolveAnswer))
  );
  const useFilterFacets = loadHook(fetchFilterFacets);
  const first = request();
  const second = request({ filters: { price: { gt: 1 } } });

  useFilterFacets(first);
  t.mock.timers.tick(249);
  assert.equal(fetchFilterFacets.mock.callCount(), 0);
  t.mock.timers.tick(1);
  assert.equal(fetchFilterFacets.mock.callCount(), 1);

  useFilterFacets(second);
  t.mock.timers.tick(250);
  assert.equal(fetchFilterFacets.mock.callCount(), 2);

  resolvers[0]({ total: 9, counts: {} });
  await settle();
  assert.deepEqual(useFilterFacets(second), { facets: null, stale: false });
  resolvers[1]({ total: 1, counts: {} });
  await settle();
  assert.deepEqual(useFilterFacets(second), {
    facets: { total: 1, counts: {} },
    stale: false
  });
});

test("previous counts stay stale while loading and clear when inactive", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let fail = false;
  const fetchFilterFacets = mock.fn(async ({ filters }) =>
    fail ? null : { total: filters.price?.gt ?? 0, counts: {} }
  );
  const useFilterFacets = loadHook(fetchFilterFacets);
  const first = request();
  const second = request({ filters: { price: { gt: 1 } } });
  const third = request({ filters: { price: { gt: 2 } } });
  const fresh = (total) => ({ facets: { total, counts: {} }, stale: false });
  const none = { facets: null, stale: false };

  assert.deepEqual(useFilterFacets(first), none);
  t.mock.timers.tick(250);
  await settle();
  assert.deepEqual(useFilterFacets(first), fresh(0));

  assert.deepEqual(useFilterFacets(second), {
    facets: { total: 0, counts: {} },
    stale: true
  });
  t.mock.timers.tick(250);
  await settle();
  assert.deepEqual(useFilterFacets(second), fresh(1));

  assert.deepEqual(useFilterFacets(null), none);
  assert.deepEqual(useFilterFacets(second), none);
  t.mock.timers.tick(250);
  await settle();
  assert.deepEqual(useFilterFacets(second), fresh(1));

  fail = true;
  assert.equal(useFilterFacets(third).stale, true);
  t.mock.timers.tick(250);
  await settle();
  assert.deepEqual(useFilterFacets(third), none);
  assert.equal(fetchFilterFacets.mock.callCount(), 4);
});

test("cached facet answers expire after five minutes", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1_000_000 });
  const fetch = t.mock.method(globalThis, "fetch", async () =>
    jsonResponse(200, { facets: { total: 1, counts: {} } })
  );
  const { fetchFilterFacets, FACETS_TTL_MS } = loadClient();
  assert.equal(FACETS_TTL_MS, 5 * 60 * 1000);

  await fetchFilterFacets(request());
  t.mock.timers.tick(FACETS_TTL_MS - 1);
  await fetchFilterFacets(request());
  assert.equal(fetch.mock.callCount(), 1);
  t.mock.timers.tick(1);
  await fetchFilterFacets(request());
  assert.equal(fetch.mock.callCount(), 2);
  await fetchFilterFacets(request());
  assert.equal(fetch.mock.callCount(), 2);
});

const translator = (namespace) =>
  createTranslator({ locale: "uk", messages: messages.uk, namespace });

const storedFilter = [
  {
    label: "Ціна",
    generalName: "price.between",
    generalTypeFields: "Slider",
    data: [{ min: 0, max: 5000 }]
  },
  {
    label: "Тип",
    generalName: "type.slugType.in",
    generalTypeFields: "Checkbox",
    defaultValueDropdown: true,
    data: [
      { type: "Checkbox", label: "Alpha", value: "alpha" },
      { type: "Checkbox", label: "Beta", value: "beta" },
      { type: "Checkbox", label: "Gamma", value: "gamma" }
    ]
  }
];

const renderFilter = ({
  props = {},
  values = {},
  facets = null,
  isDesktop = true,
  stale = false
} = {}) => {
  const facetRequests = [];
  const element = (type) => (props) =>
    React.createElement(type, props, props.children ?? props.text);
  const { Filter } = createLoader({
    "@apollo/client": {
      useQuery: () => ({
        loading: false,
        data: { filters: { data: [{ attributes: { filter: storedFilter } }] } }
      })
    },
    "@/query/filter": { GET_FILTER_QUERY: {} },
    "next-intl": { useTranslations: translator },
    "react-hot-toast": { success() {}, error() {} },
    "@/componets/atoms/Button": { Button: element("button") },
    "@/componets/atoms/Icon": { Icon: () => null },
    "@/componets/atoms/Typography": { Typography: element("h3") },
    "@/componets/molecules/CloseButton": { CloseButton: () => null },
    "@/componets/molecules/SliderBar": { SliderBar: () => null },
    "@/hooks": {
      useGetAllSearchParams: () => values,
      useStores: () => ({ localization: { locale: "uk" } }),
      useURLParams: () => ({ updateURLParams() {} })
    },
    "@/hooks/useDialogFocus": { useDialogFocus() {} },
    "@/hooks/useSheetDrag": { useSheetDrag() {} },
    "@/hooks/useMediaQuery": { useMediaQuery: () => isDesktop },
    "@/hooks/useFilterFacets": {
      useFilterFacets: (facetRequest) => {
        facetRequests.push(facetRequest);
        return { facets, stale };
      }
    },
    "@/utils/navigation": { usePathname: () => "/accessory/*" },
    "./FilterSkeleton": { FilterSkeleton: () => null }
  })(resolve(src, "componets/organisms/Filter/index.tsx"));
  const html = renderToStaticMarkup(
    React.createElement(Filter, {
      fetchFilterProduct() {},
      scope: { category: "accessory" },
      ...props
    })
  );
  return { html, facetRequests };
};

const COUNT = /<span class="[^"]*tabular-nums[^"]*">(\d+)<\/span>/g;

test("options render without counts when facets are null", () => {
  const { html, facetRequests } = renderFilter({
    props: { isDesktopFilter: true }
  });
  for (const label of ["Alpha", "Beta", "Gamma"]) {
    assert.match(html, new RegExp(`>${label}<`));
  }
  assert.equal(html.match(COUNT), null);
  assert.equal(facetRequests.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(facetRequests[0])), {
    locale: "uk",
    filters: {
      category: { name: { eq: "accessory" } },
      type: { slugType: {} }
    },
    groups: [
      { field: "numberOf.gt", values: [0] },
      { field: "discount.gt", values: [0] },
      { field: "type.slugType.in", values: ["alpha", "beta", "gamma"] }
    ]
  });
});

test("zero options hide unless selected", () => {
  const { html, facetRequests } = renderFilter({
    props: { isDesktopFilter: true },
    values: { type: { slugType: { in: ["gamma"] } } },
    facets: {
      total: 3,
      counts: {
        "numberOf.gt": { 0: 2 },
        "discount.gt": { 0: 0 },
        "type.slugType.in": { alpha: 3, beta: 0, gamma: 0 }
      }
    }
  });
  assert.match(html, />Alpha<span class="[^"]*tabular-nums[^"]*">3<\/span>/);
  assert.doesNotMatch(html, />Beta</);
  assert.match(html, />Gamma<span class="[^"]*tabular-nums[^"]*">0<\/span>/);
  assert.deepEqual(facetRequests[0].filters.type, {
    slugType: { in: ["gamma"] }
  });
  const switches = html.match(/<button[^>]*role="switch"[^>]*>/g);
  assert.equal(switches.length, 2);
  assert.doesNotMatch(switches[0], / disabled=""/);
  assert.match(switches[1], / disabled=""/);
});

test("previous counts render dimmed while new ones load", () => {
  const facets = {
    total: 3,
    counts: {
      "numberOf.gt": { 0: 2 },
      "type.slugType.in": { alpha: 3, beta: 0, gamma: 1 }
    }
  };
  const countClasses = (html) =>
    Array.from(
      html.matchAll(/<span class="([^"]*tabular-nums[^"]*)">\d+</g),
      (m) => m[1]
    );

  const fresh = renderFilter({ props: { isDesktopFilter: true }, facets });
  assert.equal(countClasses(fresh.html).length, 3);
  assert.ok(countClasses(fresh.html).every((c) => !c.includes("opacity-50")));

  const stale = renderFilter({
    props: { isDesktopFilter: true },
    facets,
    stale: true
  });
  assert.doesNotMatch(stale.html, />Beta</);
  assert.equal(countClasses(stale.html).length, 3);
  assert.ok(countClasses(stale.html).every((c) => c.includes("opacity-50")));
});

test("the closed mobile sheet does not fetch counts", () => {
  const mobile = (open) =>
    renderFilter({
      props: { isMobile: true, open, onClose() {} }
    }).facetRequests;
  assert.deepEqual(mobile(false), [null]);
  assert.equal(mobile(true)[0].groups.length, 3);

  const desktopOnPhone = renderFilter({
    props: { isDesktopFilter: true },
    isDesktop: false
  });
  assert.deepEqual(desktopOnPhone.facetRequests, [null]);
});

test("toggles sit above the groups and switch the filter", (t) => {
  const { html } = renderFilter({ props: { isDesktopFilter: true } });
  const firstSwitch = html.indexOf('role="switch"');
  assert.ok(firstSwitch > -1);
  assert.ok(firstSwitch < html.indexOf("<fieldset"));
  assert.ok(html.indexOf("В наявності") < html.indexOf("Зі знижкою"));
  assert.match(html, /role="switch" aria-checked="false"/);

  const onSalePage = renderFilter({
    props: {
      isDesktopFilter: true,
      scope: { category: "accessory", defaultFilter: { discount: { gt: 0 } } }
    }
  });
  assert.equal(onSalePage.html.match(/role="switch"/g).length, 1);
  assert.doesNotMatch(onSalePage.html, /Зі знижкою/);

  const field = { value: undefined };
  const setFieldValue = t.mock.fn();
  const updateURLParams = t.mock.fn();
  const { ComponentsFilter } = createLoader({
    formik: {
      useFormikContext: () => ({ getFieldProps: () => field, setFieldValue })
    },
    "@/hooks": { useURLParams: () => ({ updateURLParams }) },
    "@/hooks/useFilterUrlSync": { useFilterUrlSync: () => true },
    "@/componets/molecules/SliderBar": { SliderBar: () => null }
  })(resolve(src, "componets/organisms/ComponentsFilter/index.tsx"));
  const toggle = () =>
    ComponentsFilter.Toggle({ name: "numberOf.gt", label: "x", count: 4 });

  const off = toggle();
  assert.equal(off.props.role, "switch");
  assert.equal(off.props["aria-checked"], false);
  off.props.onClick();
  assert.deepEqual(setFieldValue.mock.calls[0].arguments, ["numberOf.gt", 0]);
  assert.deepEqual(updateURLParams.mock.calls[0].arguments, [
    "numberOf.gt",
    [0]
  ]);

  field.value = 0;
  const on = toggle();
  assert.equal(on.props["aria-checked"], true);
  on.props.onClick();
  assert.deepEqual(setFieldValue.mock.calls[1].arguments, [
    "numberOf.gt",
    undefined
  ]);
  assert.deepEqual(updateURLParams.mock.calls[1].arguments, [
    "numberOf.gt",
    undefined
  ]);
});

test("messages have both locales", () => {
  const { pickClientMessages } = createLoader({})(
    resolve(src, "lib/clientMessages.ts")
  );
  const expected = {
    uk: { brand: "Виробник", inStock: "В наявності", onSale: "Зі знижкою" },
    ru: { brand: "Производитель", inStock: "В наличии", onSale: "Со скидкой" }
  };
  for (const [locale, copy] of Object.entries(expected)) {
    const { Filter } = pickClientMessages(messages[locale]);
    assert.equal(Filter.brand, copy.brand);
    assert.equal(Filter.toggles.inStock, copy.inStock);
    assert.equal(Filter.toggles.onSale, copy.onSale);
  }
});
