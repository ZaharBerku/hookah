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
    "@/componets/atoms/Typography": {
      Typography: ({ tag = "p", variant: _variant, text, ...props }) =>
        React.createElement(tag, props, props.children ?? text)
    },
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
    "@/utils/navigation": {
      usePathname: () => "/accessory/*",
      useRouter: () => ({ push: () => {} })
    },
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

const COUNT =
  /<span aria-hidden="true" class="[^"]*tabular-nums[^"]*">(\d+)<\/span>/g;
const countSpan = (count, label) =>
  new RegExp(
    `>${label}<span aria-hidden="true" class="[^"]*tabular-nums[^"]*">${count}</span><span class="sr-only">, [^<]+</span>`
  );
const textOf = (html) =>
  html
    .replace(/<span aria-hidden="true"[^>]*>[^<]*<\/span>/g, "")
    .replace(/<[^>]+>/g, "");

test("the filter title names its panel without being a heading", () => {
  for (const [props, role] of [
    [{ isDesktopFilter: true }, "region"],
    [{ isMobile: true, open: false, onClose() {} }, "dialog"],
    [{ isMobile: true, open: true, onClose() {} }, "dialog"]
  ]) {
    const { html } = renderFilter({ props, isDesktop: role === "region" });
    assert.doesNotMatch(html, /<h[1-6][\s>]|role="heading"/);
    const [panel] = html.match(new RegExp(`<div[^>]* role="${role}"[^>]*>`));
    const [, id] = panel.match(/aria-labelledby="([^"]+)"/);
    assert.ok(html.includes(`<p id="${id}" class="!text-base-lg">`));
  }
});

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
  assert.match(html, countSpan(3, "Alpha"));
  assert.doesNotMatch(html, />Beta</);
  assert.match(html, countSpan(0, "Gamma"));
  assert.deepEqual(facetRequests[0].filters.type, {
    slugType: { in: ["gamma"] }
  });
  const switches = html.match(/<button[^>]*role="switch"[^>]*>/g);
  assert.equal(switches.length, 2);
  assert.doesNotMatch(switches[0], / disabled=""/);
  assert.match(switches[1], / disabled=""/);
});

test("previous counts render muted while new ones load", () => {
  const facets = {
    total: 3,
    counts: {
      "numberOf.gt": { 0: 2 },
      "type.slugType.in": { alpha: 3, beta: 0, gamma: 1 }
    }
  };
  const countClasses = (html) =>
    Array.from(
      html.matchAll(
        /<span aria-hidden="true" class="([^"]*tabular-nums[^"]*)">\d+</g
      ),
      (m) => m[1].split(" ")
    );

  const fresh = renderFilter({ props: { isDesktopFilter: true }, facets });
  assert.doesNotMatch(fresh.html, />Beta</);
  assert.equal(countClasses(fresh.html).length, 3);
  const textOpacity = (classes) =>
    classes.filter((c) => c.startsWith("text-opacity-"));
  for (const classes of countClasses(fresh.html)) {
    assert.deepEqual(textOpacity(classes), ["text-opacity-60"]);
    assert.ok(!classes.some((c) => /^opacity-/.test(c)));
  }

  const stale = renderFilter({
    props: { isDesktopFilter: true },
    facets,
    stale: true
  });
  assert.equal(countClasses(stale.html).length, 4);
  for (const classes of countClasses(stale.html)) {
    assert.deepEqual(textOpacity(classes), ["text-opacity-25"]);
    assert.ok(!classes.some((c) => /^opacity-/.test(c)));
  }
});

test("stale zero counts neither hide options nor disable switches", () => {
  const facets = {
    total: 0,
    counts: {
      "numberOf.gt": { 0: 0 },
      "discount.gt": { 0: 0 },
      "type.slugType.in": { alpha: 0, beta: 0, gamma: 0 }
    }
  };
  const switches = (html) => html.match(/<button[^>]*role="switch"[^>]*>/g);

  const fresh = renderFilter({ props: { isDesktopFilter: true }, facets });
  assert.doesNotMatch(fresh.html, />Alpha</);
  assert.ok(switches(fresh.html).every((tag) => / disabled=""/.test(tag)));

  const stale = renderFilter({
    props: { isDesktopFilter: true },
    facets,
    stale: true
  });
  for (const label of ["Alpha", "Beta", "Gamma"]) {
    assert.match(stale.html, countSpan(0, label));
  }
  assert.equal(switches(stale.html).length, 2);
  assert.ok(switches(stale.html).every((tag) => !/ disabled=""/.test(tag)));
});

test("counts are announced as a separate phrase after the label", () => {
  const { html } = renderFilter({
    props: { isDesktopFilter: true },
    facets: {
      total: 5,
      counts: {
        "numberOf.gt": { 0: 5 },
        "discount.gt": { 0: 1 },
        "type.slugType.in": { alpha: 2, beta: 21, gamma: 11 }
      }
    }
  });
  const labels = Array.from(
    html.matchAll(/<label[^>]*>([\s\S]*?)<\/label>/g),
    (m) => textOf(m[1])
  );
  assert.deepEqual(labels, [
    "Alpha, 2 товари",
    "Beta, 21 товар",
    "Gamma, 11 товарів"
  ]);
  const toggles = Array.from(
    html.matchAll(/<button[^>]*role="switch"[^>]*>([\s\S]*?)<\/button>/g),
    (m) => textOf(m[1])
  );
  assert.deepEqual(toggles, ["В наявності, 5 товарів", "Зі знижкою, 1 товар"]);
  assert.equal(html.match(COUNT).length, 5);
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
    "@/componets/molecules/SliderBar": { SliderBar: () => null },
    "next-intl": { useTranslations: translator }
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

const groupLabels = (html) =>
  Array.from(
    html.matchAll(
      /<span id="[^"]+" class="text-base font-bold[^"]*">([^<]+)</g
    ),
    (m) => m[1]
  );

test("bowl listings have no material group in the filter", () => {
  const { html, facetRequests } = renderFilter({
    props: {
      isDesktopFilter: true,
      scope: { category: "accessory", type: "chasha" }
    }
  });
  assert.deepEqual(groupLabels(html), ["Ціна", "Тип"]);
  assert.doesNotMatch(html, /subtype\.slug\.in/);
  assert.ok(
    facetRequests[0].groups.every(({ field }) => field !== "subtype.slug.in")
  );
});

test("messages have both locales", () => {
  const { pickClientMessages } = createLoader({})(
    resolve(src, "lib/clientMessages.ts")
  );
  const expected = {
    uk: {
      brand: "Виробник",
      inStock: "В наявності",
      onSale: "Зі знижкою",
      counts: ["1 товар", "3 товари", "5 товарів"]
    },
    ru: {
      brand: "Производитель",
      inStock: "В наличии",
      onSale: "Со скидкой",
      counts: ["1 товар", "3 товара", "5 товаров"]
    }
  };
  for (const [locale, copy] of Object.entries(expected)) {
    const { Filter } = pickClientMessages(messages[locale]);
    assert.equal(Filter.brand, copy.brand);
    assert.equal(Filter.material, undefined);
    assert.equal(Filter.toggles.inStock, copy.inStock);
    assert.equal(Filter.toggles.onSale, copy.onSale);
    const t = createTranslator({ locale, messages: { Filter } });
    assert.deepEqual(
      [1, 3, 5].map((count) => t("Filter.count", { count })),
      copy.counts
    );
  }
});

let barSearch = new URLSearchParams();

const createHooks = () => {
  const slots = [];
  let cursor = 0;
  const pending = [];
  const useSlot = (create) => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = create();
    return [slots[index], index];
  };
  return {
    react: {
      useState: (initial) => {
        const [value, index] = useSlot(() => initial);
        return [value, (next) => (slots[index] = next)];
      },
      useEffect: (effect, deps) => {
        const [previous, index] = useSlot(() => null);
        if (previous && deps.every((dep, i) => dep === previous.deps[i]))
          return;
        pending.push(() => {
          previous?.cleanup?.();
          slots[index] = { deps, cleanup: effect() };
        });
      },
      useRef: (initial) => useSlot(() => ({ current: initial }))[0],
      useCallback: (callback) => callback,
      useId: () => "id",
      memo: (component) => component,
      createContext: () => ({ Provider: () => null })
    },
    render: (component, props) => {
      cursor = 0;
      const tree = component(props);
      for (const run of pending.splice(0)) run();
      return tree;
    }
  };
};

const findElement = (node, matches) => {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, matches);
      if (found) return found;
    }
    return null;
  }
  if (!node?.props) return null;
  return matches(node) ? node : findElement(node.props.children, matches);
};

const mountMobileFilter = (t, barProps = {}) => {
  const previousDocument = globalThis.document;
  const previousObserver = globalThis.IntersectionObserver;
  const style = {};
  globalThis.document = { body: { style } };
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
  };
  t.after(() => {
    globalThis.document = previousDocument;
    globalThis.IntersectionObserver = previousObserver;
  });

  const query = { loading: true, data: undefined };
  const SheetSlot = () => null;
  const SortSlot = () => null;
  const PortalSlot = () => null;
  const barHooks = createHooks();
  const { StickyFilterBar } = createLoader({
    react: barHooks.react,
    "next-intl": { useTranslations: translator },
    "@/componets/atoms": { Icon: () => null, Portal: PortalSlot },
    "@/componets/molecules/ListViewSheet": { ListViewButton: () => null },
    "@/componets/molecules/SortControl": { SortSheetButton: SortSlot },
    "next/navigation": { useSearchParams: () => barSearch },
    "../Filter": { Filter: SheetSlot }
  })(resolve(src, "componets/organisms/StickyFilterBar/index.tsx"));
  const filterHooks = createHooks();
  const { Filter } = createLoader({
    react: filterHooks.react,
    "@apollo/client": { useQuery: () => query },
    "@/query/filter": { GET_FILTER_QUERY: {} },
    "next-intl": { useTranslations: translator },
    "react-hot-toast": { success() {}, error() {} },
    "@/componets/atoms/Button": { Button: () => null },
    "@/componets/atoms/Icon": { Icon: () => null },
    "@/componets/atoms/Typography": { Typography: () => null },
    "@/componets/molecules/CloseButton": { CloseButton: () => null },
    "@/componets/organisms/ComponentsFilter": { ComponentsFilter: {} },
    "@/hooks": {
      useGetAllSearchParams: () => ({}),
      useStores: () => ({ localization: { locale: "uk" } })
    },
    "@/hooks/useDialogFocus": { useDialogFocus() {} },
    "@/hooks/useSheetDrag": { useSheetDrag() {} },
    "@/hooks/useMediaQuery": { useMediaQuery: () => false },
    "@/hooks/useFilterFacets": {
      useFilterFacets: () => ({ facets: null, stale: false })
    },
    "@/hooks/useFilterUrlSync": {
      FilterUrlSyncContext: { Provider: () => null }
    },
    "@/utils/navigation": {
      usePathname: () => "/bong/bonhy",
      useRouter: () => ({ push: () => {} })
    },
    "./FilterSkeleton": { FilterSkeleton: () => null }
  })(resolve(src, "componets/organisms/Filter/index.tsx"));

  const render = () => {
    let tree;
    // The second pass shows what the sheet's effects changed in the bar.
    for (let pass = 0; pass < 2; pass += 1) {
      tree = barHooks.render(StickyFilterBar, {
        fetchFilterProduct() {},
        sortable: true,
        ...barProps
      });
      const sheet = findElement(tree, ({ type }) => type === SheetSlot);
      if (sheet) filterHooks.render(Filter, sheet.props);
    }
    return {
      tree,
      portal: findElement(tree, ({ type }) => type === PortalSlot),
      button: findElement(
        tree,
        ({ type, props }) =>
          type === "button" && props["aria-haspopup"] === "dialog"
      ),
      sort: findElement(tree, ({ type }) => type === SortSlot),
      open: findElement(tree, ({ type }) => type === SheetSlot)?.props.open
    };
  };
  return { query, style, render };
};

const answer = (filters) => ({ filters: { data: filters } });

test("a listing without a filter record has no mobile filter button", (t) => {
  for (const data of [answer([]), undefined]) {
    const { query, style, render } = mountMobileFilter(t);
    assert.ok(render().button);
    Object.assign(query, { loading: false, data });
    const { button, sort } = render();
    assert.equal(button, null);
    assert.ok(sort);
    assert.equal(style.overflow, "visible");
  }
});

test("a tap before a missing record arrives never locks the page", (t) => {
  const { query, style, render } = mountMobileFilter(t);
  render().button.props.onClick();
  assert.equal(render().open, true);
  assert.equal(style.overflow, "visible");
  assert.equal(style.touchAction, "auto");

  Object.assign(query, { loading: false, data: answer([]) });
  const { button, open } = render();
  assert.equal(button, null);
  assert.equal(open, false);
  assert.equal(style.overflow, "visible");
  assert.equal(style.touchAction, "auto");
});

test("a listing with a filter record keeps the button and locks while open", (t) => {
  const { query, style, render } = mountMobileFilter(t);
  assert.ok(render().button);
  Object.assign(query, {
    loading: false,
    data: answer([{ attributes: { filter: storedFilter } }])
  });
  render().button.props.onClick();
  assert.equal(render().open, true);
  assert.equal(style.overflow, "hidden");
  assert.equal(style.touchAction, "none");
  assert.ok(render().button);
});

test("a listing the server knows has no filter record never shows the button", (t) => {
  const { style, render } = mountMobileFilter(t, { filterMissing: true });
  const first = render();
  assert.equal(first.button, null);
  assert.equal(first.portal, null);
  assert.equal(first.open, undefined);
  assert.ok(first.sort);
  assert.ok(findElement(first.tree, ({ type }) => type === "span"));
  assert.notEqual(style.overflow, "hidden");
});

test("the filter button shows how many options the URL applies", (t) => {
  barSearch = new URLSearchParams(
    "currentProduct.tobacco.weight.in=100,250&sort=cheap"
  );
  t.after(() => {
    barSearch = new URLSearchParams();
  });
  const { button } = mountMobileFilter(t).render();
  assert.ok(
    findElement(button, ({ props }) => props.children === 2),
    "the badge shows 2"
  );
});

test("without the server flag the bar starts with the button and the sheet", (t) => {
  for (const barProps of [{}, { filterMissing: false }]) {
    const { render } = mountMobileFilter(t, barProps);
    const { button, portal, open } = render();
    assert.ok(button);
    assert.ok(portal);
    assert.equal(open, false);
  }
});

const mountListingFilter = (
  t,
  {
    pathname,
    search = "",
    isMobile = true,
    isDesktopFilter = false,
    isDesktop = !isMobile,
    saved = {},
    rendered = {}
  }
) => {
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  const pushed = [];
  const stored = new Map(Object.entries(saved));
  globalThis.window = {
    location: { search, pathname },
    sessionStorage: { removeItem: (key) => stored.delete(key) }
  };
  globalThis.document = { body: { style: {} } };
  t.after(() => {
    globalThis.window = previousWindow;
    globalThis.document = previousDocument;
  });
  const fetched = [];
  const closed = [];
  const debounced = [];
  const hooks = createHooks();
  const { Filter } = createLoader({
    react: hooks.react,
    "@apollo/client": {
      useQuery: () => ({
        loading: false,
        data: { filters: { data: [{ attributes: { filter: storedFilter } }] } }
      })
    },
    "@/query/filter": { GET_FILTER_QUERY: {} },
    "next-intl": { useTranslations: translator },
    "react-hot-toast": { success() {}, error() {} },
    debounce: (callback) =>
      Object.assign(
        (...args) => {
          debounced.push(args[0]);
          return callback(...args);
        },
        { clear() {} }
      ),
    "@/componets/atoms/Button": { Button: () => null },
    "@/componets/atoms/Icon": { Icon: () => null },
    "@/componets/atoms/Typography": { Typography: () => null },
    "@/componets/molecules/CloseButton": { CloseButton: () => null },
    "@/componets/organisms/ComponentsFilter": { ComponentsFilter: {} },
    "@/hooks": {
      useGetAllSearchParams: () => rendered,
      useStores: () => ({ localization: { locale: "uk" } })
    },
    "@/hooks/useDialogFocus": { useDialogFocus() {} },
    "@/hooks/useSheetDrag": { useSheetDrag() {} },
    "@/hooks/useMediaQuery": { useMediaQuery: () => isDesktop },
    "@/hooks/useFilterFacets": {
      useFilterFacets: () => ({ facets: null, stale: false })
    },
    "@/hooks/useFilterUrlSync": {
      FilterUrlSyncContext: { Provider: (props) => props.children }
    },
    "@/utils/navigation": {
      usePathname: () => pathname,
      useRouter: () => ({ push: (href) => pushed.push(href) })
    },
    "./FilterSkeleton": { FilterSkeleton: () => null }
  })(resolve(src, "componets/organisms/Filter/index.tsx"));
  const tree = hooks.render(
    Filter,
    isDesktopFilter
      ? {
          fetchFilterProduct: (values) => fetched.push(values),
          isDesktopFilter
        }
      : {
          fetchFilterProduct: (values) => fetched.push(values),
          isMobile,
          open: true,
          onClose: () => closed.push(true)
        }
  );
  const form = findElement(tree, ({ props }) => "onSubmit" in props);
  assert.ok(form, "the filter form is rendered");
  return {
    submit: (values) => form.props.onSubmit(values),
    pushed,
    fetched,
    closed,
    debounced,
    stored
  };
};

test("the sidebar hidden on a phone fetches the sheet's filters at once, a visible one batches clicks", async (t) => {
  const values = {
    currentProduct: { tobacco: { weight: { in: [100, 250] } } }
  };
  const applied = {
    currentProduct: { tobacco: { weight: { in: ["100", "250"] } } }
  };
  const hidden = mountListingFilter(t, {
    pathname: "/tobacco",
    isMobile: false,
    isDesktopFilter: true,
    isDesktop: false
  });
  await hidden.submit(values);
  assert.deepEqual(hidden.fetched, [applied]);
  assert.deepEqual(hidden.debounced, []);

  const visible = mountListingFilter(t, {
    pathname: "/tobacco",
    isMobile: false,
    isDesktopFilter: true,
    isDesktop: true
  });
  await visible.submit(values);
  assert.deepEqual(visible.fetched, [applied]);
  assert.deepEqual(visible.debounced, [applied]);
});

const bong = (field, value) => ({
  currentProduct: { bong: { [field]: { in: [value] } } }
});

test("a bong filter that matches a landing opens the landing instead of a filtered URL", async (t) => {
  for (const isMobile of [true, false]) {
    const { submit, pushed, fetched, closed } = mountListingFilter(t, {
      pathname: "/bong/bonhy",
      search: "?sort=cheap&currentProduct.bong.material.in=glass",
      isMobile
    });
    await submit(bong("material", "glass"));
    await submit(bong("height", "to20"));
    await submit(bong("percolator", true));
    assert.deepEqual(pushed, [
      "/bong/bonhy/sklyani?sort=cheap",
      "/bong/bonhy/do-20-sm?sort=cheap",
      "/bong/bonhy/z-perkolyatorom?sort=cheap"
    ]);
    assert.deepEqual(fetched, []);
    assert.equal(closed.length, 3);
  }
});

test("a price taken away in the form that opens a landing is forgotten with it", async (t) => {
  const saved = { "listingPrice::/bong/bonhy": "price.between=0%2C1933" };
  const cleared = mountListingFilter(t, {
    pathname: "/bong/bonhy",
    search: "?currentProduct.bong.material.in=glass&price.between=0%2C1933",
    saved
  });
  await cleared.submit(bong("material", "glass"));
  assert.deepEqual(cleared.pushed, ["/bong/bonhy/sklyani"]);
  assert.deepEqual(
    [...cleared.stored],
    [],
    "the listing is left before its address shows it without the price"
  );

  const kept = mountListingFilter(t, {
    pathname: "/bong/bonhy",
    search: "?currentProduct.bong.material.in=acrylic",
    saved
  });
  await kept.submit(bong("material", "glass"));
  assert.deepEqual(kept.pushed, ["/bong/bonhy/sklyani"]);
  assert.deepEqual(
    [...kept.stored],
    Object.entries(saved),
    "a price that was not applied here was not taken away"
  );

  const glass = "currentProduct.bong.material.in=glass";
  const typed = mountListingFilter(t, {
    pathname: "/bong/bonhy",
    search: `?${glass}`,
    isMobile: false,
    isDesktopFilter: true,
    rendered: { ...bong("material", "glass"), price: { between: [0, 1933] } },
    saved
  });
  await typed.submit(bong("material", "glass"));
  assert.deepEqual(typed.pushed, ["/bong/bonhy/sklyani"]);
  assert.deepEqual(
    [...typed.stored],
    [],
    "the sidebar took the price out of the address before the listing rendered it"
  );

  for (const [empty, rendered] of [
    ["price=", { price: "" }],
    ["price.gte=", { price: { gte: "" } }],
    ["price.lte=", { price: { lte: "" } }]
  ]) {
    const named = mountListingFilter(t, {
      pathname: "/bong/bonhy",
      search: `?${empty}`,
      rendered,
      saved
    });
    await named.submit(bong("material", "glass"));
    assert.deepEqual(named.pushed, ["/bong/bonhy/sklyani"]);
    assert.deepEqual(
      [...named.stored],
      Object.entries(saved),
      `${empty} names no price, so none was taken away`
    );
  }
});

test("a bong filter wider than one landing stays on the listing with URL parameters", async (t) => {
  const { submit, pushed, fetched } = mountListingFilter(t, {
    pathname: "/bong/bonhy",
    isMobile: false
  });
  const values = [
    { currentProduct: { bong: { material: { in: ["glass", "acrylic"] } } } },
    { ...bong("material", "glass"), price: { between: [0, 900] } },
    bong("iceNotches", true),
    bong("jointSize", "j18")
  ];
  for (const value of values) await submit(value);
  assert.deepEqual(pushed, []);
  assert.deepEqual(fetched, values);
});
