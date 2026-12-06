import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, test } from "node:test";
import { setImmediate } from "node:timers/promises";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");

const companion = (compositeId, overrides = {}) => ({
  compositeId,
  href: `/uk/accessories/brand/${compositeId}`,
  name: `Item ${compositeId}`,
  imageUrl: null,
  price: 100,
  discount: null,
  ...overrides
});

const items = [
  companion("10-tongs"),
  companion("20-coal", { name: "Вугілля", discount: 10 }),
  companion("30-swipe"),
  companion("40-bowl"),
  companion("50-hose")
];

const ids = (list) => list.map(({ compositeId }) => compositeId);

const loadStrip = () => createLoader({})(resolve(src, "lib/cartStrip.ts"));

afterEach(() => {
  delete globalThis.fetch;
  delete globalThis.window;
  delete globalThis.localStorage;
});

test("pickStripItems drops cart items and self", () => {
  const { pickStripItems } = loadStrip();
  assert.deepEqual(ids(pickStripItems(items, ["20-coal"], "10-tongs")), [
    "30-swipe",
    "40-bowl",
    "50-hose"
  ]);
  assert.deepEqual(ids(pickStripItems(items, [], "1-hookah")), [
    "10-tongs",
    "20-coal",
    "30-swipe",
    "40-bowl"
  ]);
});

test("pickStripItems returns empty when all are in the cart", () => {
  const { pickStripItems } = loadStrip();
  assert.deepEqual(pickStripItems(items, ids(items), "1-hookah"), []);
});

/** Renders the strip with hand-driven hooks, a real cart store and recorded analytics. */
function mountStrip({ fetchAnswer }) {
  const sent = [];
  const timers = [];
  const slots = [];
  let effects = [];
  let cursor = 0;
  const slot = (init) => {
    const index = cursor++;
    if (!(index in slots)) slots[index] = init();
    return index;
  };
  const hooks = {
    ...React,
    useState: (initial) => {
      const index = slot(() =>
        typeof initial === "function" ? initial() : initial
      );
      return [
        slots[index],
        (next) => {
          slots[index] = typeof next === "function" ? next(slots[index]) : next;
        }
      ];
    },
    useRef: (current) => slots[slot(() => ({ current }))],
    useId: () => "strip",
    useEffect: (effect, deps) => {
      const index = slot(() => ({ deps: undefined }));
      const previous = slots[index].deps;
      if (
        !deps ||
        !previous ||
        deps.some((value, position) => !Object.is(value, previous[position]))
      ) {
        slots[index].deps = deps;
        effects.push(effect);
      }
    }
  };
  globalThis.window = {
    setTimeout: (callback) => timers.push(callback),
    clearTimeout: () => {}
  };
  globalThis.fetch = async (url) => {
    sent.push(["fetch", url]);
    if (fetchAnswer instanceof Error) throw fetchAnswer;
    return {
      ok: fetchAnswer.status === 200,
      json: async () => fetchAnswer.body
    };
  };
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, String(value))
  };
  let cart;
  const load = createLoader({
    react: hooks,
    "@/hooks": { useStores: () => ({ cart }) },
    "@/lib/publicGraphql": {
      queryPublicGraphql: async () => ({ products: { data: [] } })
    },
    "@/query/schema": { GET_PRODUCTS_BY_COMPOSITE_ID_QUERY: "query" },
    "@/lib/storefrontAnalytics": {
      trackCommerceEvent: (event, data) => sent.push([event, data]),
      trackPartList: (event, list, listName) =>
        sent.push([event, { items: list, item_list_id: listName }])
    },
    "@/utils/variables": {
      cookiesKeys: {},
      localStorageKeys: { cart: "cart" },
      modalNames: {}
    },
    "mobx-react-lite": { observer: (component) => component },
    "next-intl": {
      useLocale: () => "uk",
      useTranslations: () => (key, values) =>
        values ? `${key}:${values.name}` : key
    },
    "next/image": () => null,
    "next/link": () => null
  });
  const helpers = {
    ...load(resolve(src, "utils/helpers/calculeteAmountWithDiscount.ts")),
    ...load(resolve(src, "utils/helpers/stock.ts")),
    getLocale: ({ locale }) => locale
  };
  const { Cart } = createLoader({
    "@/lib/publicGraphql": {
      queryPublicGraphql: async () => ({ products: { data: [] } })
    },
    "@/query/schema": { GET_PRODUCTS_BY_COMPOSITE_ID_QUERY: "query" },
    "@/utils/helpers": helpers,
    "@/utils/variables": {
      cookiesKeys: {},
      localStorageKeys: { cart: "cart" },
      modalNames: {}
    }
  })(resolve(src, "stores/cart.ts"));
  cart = new Cart({ localization: { locale: "uk" }, modal: {} });
  const { CartCompanionStrip } = load(
    resolve(src, "componets/molecules/CartCompanionStrip/index.tsx")
  );

  const render = () => {
    cursor = 0;
    const tree = CartCompanionStrip({ compositeId: "1-hookah" });
    const pending = effects;
    effects = [];
    pending.forEach((effect) => effect());
    return tree;
  };
  const settle = async () => {
    render();
    await setImmediate();
    return render();
  };
  return { cart, sent, timers, render, settle };
}

const walk = (node, found = []) => {
  if (Array.isArray(node)) node.forEach((child) => walk(child, found));
  else if (node && typeof node === "object" && node.props) {
    found.push(node);
    walk(node.props.children, found);
  }
  return found;
};
const cards = (tree) =>
  walk(tree)
    .filter(({ type }) => type === "li")
    .map(({ props }) => props["data-companion"]);
const addButton = (tree, name) =>
  walk(tree).find(
    ({ type, props }) =>
      type === "button" && props["aria-label"] === `add:${name}`
  ).props;

test("strip renders nothing on fetch failure", async () => {
  for (const fetchAnswer of [
    new Error("offline"),
    { status: 500, body: { items } },
    { status: 200, body: { nope: true } }
  ]) {
    const strip = mountStrip({ fetchAnswer });
    assert.equal(await strip.settle(), null);
    assert.deepEqual(strip.sent[0], ["fetch", "/api/companions/uk/1-hookah"]);
    assert.equal(
      strip.sent.filter(([event]) => event === "view_item_list").length,
      0
    );
  }
});

test("adding removes the card", async () => {
  const strip = mountStrip({ fetchAnswer: { status: 200, body: { items } } });
  let tree = await strip.settle();
  assert.deepEqual(cards(tree), ["10-tongs", "20-coal", "30-swipe", "40-bowl"]);
  const impressions = strip.sent.filter(([e]) => e === "view_item_list");
  assert.equal(impressions.length, 1);
  assert.equal(impressions[0][1].item_list_id, "companions_cart");

  addButton(tree, "Вугілля").onClick();
  assert.equal(strip.cart.selectedProducts["20-coal"].quantity, 1);
  const [, added] = strip.sent.find(([event]) => event === "add_to_cart");
  assert.equal(added.item_list_id, "companions_cart");
  assert.equal(added.add_surface, "mini_cart");
  assert.deepEqual(added.items, [
    {
      item_id: "20-coal",
      item_name: "Вугілля",
      price: 90,
      quantity: 1,
      index: 1
    }
  ]);

  tree = strip.render();
  assert.deepEqual(cards(tree), ["10-tongs", "20-coal", "30-swipe", "40-bowl"]);
  const pressed = walk(tree).find(
    ({ type, props }) => type === "button" && props["aria-disabled"]
  ).props;
  assert.equal(pressed.children, "added");
  pressed.onClick();
  assert.equal(strip.cart.selectedProducts["20-coal"].quantity, 1);

  strip.timers.forEach((callback) => callback());
  tree = strip.render();
  assert.deepEqual(cards(tree), ["10-tongs", "30-swipe", "40-bowl", "50-hose"]);
  assert.equal(
    strip.sent.filter(([event]) => event === "view_item_list").length,
    1
  );
});
