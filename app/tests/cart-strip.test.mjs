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
  category: "accessory",
  imageUrl: null,
  price: 100,
  discount: null,
  ...overrides
});

const items = [
  companion("10-tongs"),
  companion("20-coal", { name: "Вугілля", category: "coal", discount: 10 }),
  companion("30-swipe"),
  companion("40-bowl"),
  companion("50-hose")
];

const ids = (list) => list.map(({ compositeId }) => compositeId);

const loadStrip = () => createLoader({})(resolve(src, "lib/cartStrip.ts"));

afterEach(() => {
  delete globalThis.IntersectionObserver;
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
function loadCart(
  queryPublicGraphql = async () => ({ products: { data: [] } })
) {
  const helpers = {
    ...createLoader({})(
      resolve(src, "utils/helpers/calculeteAmountWithDiscount.ts")
    ),
    ...createLoader({})(resolve(src, "utils/helpers/stock.ts")),
    getLocale: ({ locale }) => locale
  };
  const { Cart } = createLoader({
    "@/lib/publicGraphql": { queryPublicGraphql },
    "@/query/schema": { GET_PRODUCTS_BY_COMPOSITE_ID_QUERY: "query" },
    "@/utils/helpers": helpers,
    "@/utils/variables": {
      cookiesKeys: {},
      localStorageKeys: { cart: "cart" },
      modalNames: {}
    }
  })(resolve(src, "stores/cart.ts"));
  return new Cart({ localization: { locale: "uk" }, modal: {} });
}

function mountStrip({
  fetchAnswer,
  narrow = true,
  page = false,
  queryPublicGraphql
}) {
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
  const observed = [];
  if (page) {
    globalThis.IntersectionObserver = function () {};
  }
  globalThis.fetch = async (url) => {
    sent.push(["fetch", url]);
    if (typeof fetchAnswer === "function") {
      return { ok: true, json: async () => ({ items: fetchAnswer(url) }) };
    }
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
    "@/hooks": {
      useStores: () => ({ cart }),
      useMediaQuery: (query) => {
        assert.equal(query, "(max-width: 767px)");
        return narrow;
      }
    },
    "@/lib/publicGraphql": {
      queryPublicGraphql: async () => ({ products: { data: [] } })
    },
    "@/query/schema": { GET_PRODUCTS_BY_COMPOSITE_ID_QUERY: "query" },
    "@/lib/storefrontAnalytics": {
      trackCommerceEvent: (event, data) => sent.push([event, data]),
      trackPartList: (event, list, listName, options) =>
        sent.push([event, { items: list, item_list_id: listName, options }])
    },
    "@/componets/organisms/CompatibleParts/observePartRows": {
      observePartRows: (element, onVisible) => {
        observed.push({ element, onVisible });
        return () => {};
      }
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
  cart = loadCart(queryPublicGraphql);
  const { CartCompanionStrip, CartPageCompanions } = load(
    resolve(src, "componets/molecules/CartCompanionStrip/index.tsx")
  );

  const render = () => {
    cursor = 0;
    const tree = page
      ? CartPageCompanions()
      : CartCompanionStrip({ compositeId: "1-hookah" });
    for (const { type, props } of walk(tree)) {
      if (type === "ul" && props.ref && !props.ref.current) {
        props.ref.current = { list: true };
      }
    }
    const pending = effects;
    effects = [];
    pending.forEach((effect) => effect());
    return tree;
  };
  const settle = async () => {
    render();
    await setImmediate();
    await setImmediate();
    return render();
  };
  return { cart, sent, timers, observed, render, settle };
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
      item_category: "coal",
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

test("a companion addition waits for the checked price of the new line and retains its list context", async () => {
  const strip = mountStrip({
    fetchAnswer: { status: 200, body: { items } },
    queryPublicGraphql: async ({ variables }) => ({
      products: {
        data: variables.compositeIds.map((compositeId) => ({
          attributes: {
            compositeId,
            name: compositeId,
            numberOf: 5,
            price: 100,
            discount: 10,
            category: { data: { attributes: { name: "coal" } } }
          }
        }))
      }
    })
  });
  const tree = await strip.settle();
  const { cart } = strip;
  cart.addProductToCart(row("1-hookah", 100));
  await cart.refetchProductsInTheCart();
  const disconnect = cart.promo.connect();
  globalThis.fetch = async (_, init) => {
    const { items } = JSON.parse(init.body);
    return Response.json({
      name: "WINTER",
      quoteId: "a".repeat(64),
      mode: "cost",
      lines: items.map((item) => ({
        ...item,
        status: "cost",
        unitKop: 7654,
        totalKop: 7654
      })),
      goodsKop: items.length * 7654,
      regularKop: items.length * 9000,
      packingKop: 0,
      totalKop: items.length * 7654
    });
  };
  cart.promo.edit("WINTER");
  cart.promo.apply();
  await setImmediate();
  assert.equal(cart.amountWithDiscount, 76.54);
  addButton(tree, "Вугілля").onClick();
  const additions = () => strip.sent.filter(([name]) => name === "add_to_cart");
  assert.equal(additions().length, 0);
  await setImmediate();
  assert.equal(additions().length, 1);
  const [, event] = additions()[0];
  assert.equal(event.value, 76.54);
  assert.equal(event.items[0].price, 76.54);
  assert.equal(event.items[0].index, 1);
  assert.equal(event.item_list_id, "companions_cart");
  assert.equal(event.add_surface, "mini_cart");
  disconnect();
});

test("the scroller is a keyboard stop only where it scrolls", async () => {
  const region = async (narrow) => {
    const strip = mountStrip({
      fetchAnswer: { status: 200, body: { items } },
      narrow
    });
    const tree = await strip.settle();
    return walk(tree).find(({ props }) => props.className?.includes("snap-x"))
      .props;
  };
  const narrow = await region(true);
  assert.equal(narrow.tabIndex, 0);
  assert.equal(narrow.role, "region");
  assert.equal(narrow["aria-labelledby"], "strip");
  const wide = await region(false);
  assert.equal(wide.tabIndex, undefined);
  assert.equal(wide.role, undefined);
});

const row = (compositeId, price) => ({
  id: compositeId,
  attributes: { compositeId, name: compositeId, price, discount: 0 }
});

test("an older refetch success survives a newer failure", async () => {
  const answers = [];
  const cart = loadCart(
    () => new Promise((resolve, reject) => answers.push({ resolve, reject }))
  );
  const older = cart.refetchProductsInTheCart();
  const newer = cart.refetchProductsInTheCart({ quiet: true });
  answers[0].resolve({ products: { data: [row("1-a", 100)] } });
  assert.equal(await older, true);
  answers[1].reject(new Error("offline"));
  assert.equal(await newer, false);
  assert.deepEqual(
    cart.cart.map(({ attributes }) => attributes.compositeId),
    ["1-a"]
  );
  assert.equal(cart.loading, false);
});

test("a refetch answered after a newer one is dropped", async () => {
  const answers = [];
  const cart = loadCart(
    () => new Promise((resolve, reject) => answers.push({ resolve, reject }))
  );
  const older = cart.refetchProductsInTheCart();
  const newer = cart.refetchProductsInTheCart({ quiet: true });
  answers[1].resolve({ products: { data: [row("2-b", 50)] } });
  assert.equal(await newer, true);
  answers[0].resolve({ products: { data: [row("1-a", 100)] } });
  assert.equal(await older, false);
  assert.deepEqual(
    cart.cart.map(({ attributes }) => attributes.compositeId),
    ["2-b"]
  );
  assert.equal(cart.loading, false);
});

test("totals skip catalog rows no longer in the cart", () => {
  const cart = loadCart();
  cart.addProductToCart({ attributes: { compositeId: "1-a" } });
  cart.incrementNumberOfProductInCart("1-a");
  cart.setProductsToCart([row("1-a", 100), row("2-gone", 70)]);
  assert.equal(cart.amount, 200);
  assert.equal(cart.amountWithDiscount, 200);
});

const hookahRow = (compositeId, category, slugType) => ({
  attributes: {
    compositeId,
    name: compositeId,
    price: 1000,
    discount: 0,
    category: { data: { attributes: { name: category } } },
    ...(slugType && { type: { data: { attributes: { slugType } } } })
  }
});

const typed = (compositeId, category, type, overrides = {}) =>
  companion(compositeId, {
    category,
    href: `/uk/${category}/${type}/brand/${compositeId}`,
    ...overrides
  });

const kalaud = typed("61-kaloud", "accessory", "kalaudi");
const kalaud2 = typed("62-kaloud-b", "accessory", "kalaudi");
const coconut = typed("71-coco", "coal", "kokosove");
const tongs = typed("81-tongs", "accessory", "shhipczi");
const bowl = typed("91-bowl", "accessory", "chasha");
const hose = typed("92-hose", "accessory", "shlangi");
const mix = companion("101-swipe", {
  category: "tobacco",
  href: "/uk/tobacco/swipe/101-swipe"
});

const lines = (...rows) =>
  rows.map(([compositeId, category, type]) => ({
    compositeId,
    category,
    type
  }));

test("cart page picks essentials first, then the rules in order", () => {
  const { pickCartPageItems } = loadStrip();
  const pool = [bowl, hose, mix, tongs, coconut, kalaud, kalaud2];
  assert.deepEqual(
    ids(pickCartPageItems(pool, lines(["1-hookah", "hookah"]))),
    ["61-kaloud", "71-coco", "81-tongs", "91-bowl"]
  );
  assert.deepEqual(
    ids(pickCartPageItems(pool, lines(["101-swipe", "tobacco"]))),
    ["61-kaloud", "71-coco", "91-bowl", "92-hose"],
    "a mix alone does not ask for tongs first"
  );
  assert.deepEqual(
    ids(pickCartPageItems(pool, lines(["91-bowl", "accessory", "chasha"]))),
    ["92-hose", "81-tongs", "71-coco", "61-kaloud"],
    "without a hookah or a mix the rule order stays"
  );
});

test("cart page drops what the cart already covers", () => {
  const { pickCartPageItems } = loadStrip();
  const pool = [kalaud, coconut, tongs, bowl, hose];
  assert.deepEqual(
    ids(
      pickCartPageItems(
        pool,
        lines(
          ["1-hookah", "hookah"],
          ["5-other-coal", "coal", "gorihove"],
          ["6-kaloud", "accessory", "kalaudi"],
          ["92-hose", "accessory", "shlangi"]
        )
      )
    ),
    ["81-tongs", "91-bowl"]
  );
  assert.deepEqual(
    ids(
      pickCartPageItems(
        pool,
        lines(["1-hookah", "hookah"], ["7-t", "accessory", "shhipczi"])
      )
    ),
    ["61-kaloud", "71-coco", "91-bowl", "92-hose"]
  );
});

test("cart page never shows mixes, dear items or doubles, and stops at four", () => {
  const { pickCartPageItems, CART_PAGE_MAX_PRICE } = loadStrip();
  assert.equal(CART_PAGE_MAX_PRICE, 300);
  const pool = [
    mix,
    typed("93-dear", "accessory", "chasha", { price: 301 }),
    typed("94-sale", "accessory", "chasha", { price: 400, discount: 25 }),
    typed("95-free", "accessory", "chasha", { price: 0 }),
    bowl,
    bowl,
    hose,
    typed("96-a", "accessory", "kolbi"),
    typed("97-b", "accessory", "kolbi")
  ];
  assert.deepEqual(
    ids(pickCartPageItems(pool, lines(["2-other", "accessory", "sitky"]))),
    ["94-sale", "91-bowl", "92-hose", "96-a"]
  );
});

test("cart lines read the catalog, then the saved cart, then the companions", () => {
  const { cartLinesOf } = loadStrip();
  const cart = {
    cart: [hookahRow("1-hookah", "hookah")],
    selectedProducts: {
      "1-hookah": { quantity: 1 },
      "6-k": {
        attributes: hookahRow("6-k", "accessory", "kalaudi").attributes
      },
      "71-coco": { quantity: 1 },
      "9-unknown": { quantity: 1 }
    }
  };
  assert.deepEqual(
    cartLinesOf(cart, ["1-hookah", "6-k", "71-coco", "9-unknown"], [coconut]),
    [
      { compositeId: "1-hookah", category: "hookah", type: undefined },
      { compositeId: "6-k", category: "accessory", type: "kalaudi" },
      { compositeId: "71-coco", category: "coal", type: "kokosove" },
      { compositeId: "9-unknown" }
    ]
  );
});

test("cart page block merges every cart item and reports as cart_page", async () => {
  const answers = {
    "/api/companions/uk/1-hookah": [kalaud, bowl, mix, coconut],
    "/api/companions/uk/101-swipe": [coconut, tongs, hose]
  };
  const strip = mountStrip({
    page: true,
    fetchAnswer: (url) => answers[url] ?? []
  });
  strip.cart.addProductToCart({
    attributes: hookahRow("1-hookah", "hookah").attributes
  });
  strip.cart.addProductToCart({
    attributes: {
      ...mix,
      attributes: undefined,
      compositeId: "101-swipe",
      name: "Swipe",
      price: 250,
      category: { data: { attributes: { name: "tobacco" } } }
    }
  });
  let tree = await strip.settle();
  assert.deepEqual(
    strip.sent.filter(([event]) => event === "fetch").map(([, url]) => url),
    ["/api/companions/uk/101-swipe", "/api/companions/uk/1-hookah"],
    "newest cart item first, as the cart lists them"
  );
  assert.deepEqual(cards(tree), [
    "61-kaloud",
    "71-coco",
    "81-tongs",
    "92-hose"
  ]);

  assert.equal(
    strip.sent.filter(([event]) => event === "view_item_list").length,
    0,
    "no impression before the block is seen"
  );
  assert.equal(strip.observed.length, 1);
  strip.observed[0].onVisible();
  const [[, impression]] = strip.sent.filter(([e]) => e === "view_item_list");
  assert.equal(impression.item_list_id, "companions_cart_page");
  assert.deepEqual(impression.options, { posthog: true });
  assert.deepEqual(
    impression.items.map(({ item_id }) => item_id),
    ["61-kaloud", "71-coco", "81-tongs", "92-hose"]
  );

  const link = walk(tree).find(({ props }) => props.href === kalaud.href).props;
  link.onClick({ button: 0 });
  const [, selected] = strip.sent.find(([event]) => event === "select_item");
  assert.equal(selected.item_list_id, "companions_cart_page");
  assert.deepEqual(selected.options, { posthog: true });

  addButton(tree, coconut.name).onClick();
  assert.equal(strip.cart.selectedProducts["71-coco"].quantity, 1);
  const [, added] = strip.sent.find(([event]) => event === "add_to_cart");
  assert.equal(added.add_surface, "cart_page");
  assert.equal(added.item_list_id, "companions_cart_page");
  assert.equal(added.items[0].item_id, "71-coco");

  tree = await strip.settle();
  assert.deepEqual(
    cards(tree),
    ["61-kaloud", "71-coco", "81-tongs", "92-hose"],
    "the added card stays while it says added"
  );
  strip.timers.forEach((callback) => callback());
  tree = strip.render();
  assert.deepEqual(cards(tree), [
    "61-kaloud",
    "81-tongs",
    "92-hose",
    "91-bowl"
  ]);
});
