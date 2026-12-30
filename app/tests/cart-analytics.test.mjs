import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";

import { load } from "./helpers/load-ts.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const pricingStore = load(resolve(src, "stores/cartPricing.ts"));
const { renderToStaticMarkup } = appRequire("react-dom/server");

const product = (compositeId, name, category, price, discount, numberOf) => ({
  id: compositeId.split("-")[0],
  attributes: {
    compositeId,
    odId: Number(compositeId.split("-")[0]),
    name,
    price,
    discount,
    numberOf,
    category: { data: { id: "1", attributes: { name: category } } },
    brand: { data: { attributes: { slug: "fixture-brand" } } }
  }
});
const tobacco = product("101-blend", "Тютюн Blend", "tobacco", 300, 10, 3);
const coal = product("202-coco", "Вугілля Coco", "coal", 100, 0, 5);
const catalog = [tobacco, coal];

const memoryStorage = (initial = {}) => {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (key) => (data.has(key) ? data.get(key) : null),
    setItem: (key, value) => data.set(key, String(value)),
    removeItem: (key) => data.delete(key)
  };
};

const walk = (node, found = []) => {
  if (Array.isArray(node)) node.forEach((child) => walk(child, found));
  else if (node && typeof node === "object" && node.props) {
    found.push(node);
    walk(node.props.children, found);
  }
  return found;
};
const find = (tree, match) => {
  const element = walk(tree).find(({ props }) => match(props));
  assert.ok(element, "element not found");
  return element.props;
};

const stubComponent = () => () => null;

const values = {
  name: "Ivan",
  lastName: "Petrenko",
  city: "Kyiv",
  phone: "+380 67 123 45 67",
  warehouses: "Branch 1"
};

const openDocuments = [];

afterEach(() => {
  // A page left mounted keeps its timers, and its late promo check would reach the next test's fetch.
  for (const unmount of openDocuments.splice(0)) unmount();
  delete globalThis.window;
  delete globalThis.localStorage;
  delete globalThis.fetch;
});

/** One browser document: the real cart store, real cart components and a recording sender. */
function openDocument({
  storage = memoryStorage(),
  path = "/uk/tobacco",
  catalogAvailable = true,
  products = catalog,
  locale = "uk",
  promoCookie = "",
  preview,
  place,
  send
} = {}) {
  const sent = [];
  const effects = [];
  const cleanups = [];
  const runEffects = (mounted) => {
    for (const effect of mounted) {
      const cleanup = effect();
      if (typeof cleanup === "function") cleanups.push(cleanup);
    }
  };
  openDocuments.push(() => {
    for (const cleanup of cleanups.splice(0)) cleanup();
  });
  const toasts = [];
  const toastIds = [];
  const notify = (message, options) => {
    toastIds.push(options?.id);
    toasts.push(message);
  };
  const addedToasts = [];
  const pushes = [];
  const requests = [];
  const answers = [];
  let formik;
  // Set while a mounted component re-renders, so its refs survive between renders.
  let refSlots;
  globalThis.window = {
    localStorage: storage,
    sessionStorage: memoryStorage(),
    location: { pathname: path },
    crypto: globalThis.crypto
  };
  globalThis.localStorage = storage;
  globalThis.fetch = async (url, init) => {
    if (url === "/api/promocode") return preview(JSON.parse(init.body));
    requests.push(JSON.parse(init.body));
    const answer = place ? await place(requests.at(-1)) : answers.shift();
    if (answer instanceof Error) throw answer;
    return {
      ok: answer.status >= 200 && answer.status < 300,
      status: answer.status,
      json: async () => {
        if (answer.body instanceof Error) throw answer.body;
        return answer.body;
      }
    };
  };

  const helpers = {};
  const modal = {
    data: null,
    opened: [],
    showSpinner: () => {},
    hideSpinner: () => {},
    openModal: (name, data) => {
      modal.opened.push(name);
      if (name === "completed") modal.data = { completed: data };
    }
  };
  let cart;
  const Button = stubComponent();
  const Modal = Object.assign(stubComponent(), {
    Header: stubComponent(),
    Body: stubComponent(),
    Footer: stubComponent()
  });
  const List = Object.assign(stubComponent(), { Item: stubComponent() });
  const load = createLoader({
    "./cartPricing": pricingStore,
    react: {
      ...React,
      useEffect: (effect) => effects.push(effect),
      useId: () => "id",
      useRef: (current) => {
        if (!refSlots) return { current };
        const slot = refSlots.next++;
        return (refSlots.list[slot] ??= { current });
      },
      useState: (initial) => [
        typeof initial === "function" ? initial() : initial,
        () => {}
      ]
    },
    "@/componets/atoms": {
      Button,
      Field: stubComponent(),
      Icon: stubComponent(),
      List,
      Modal,
      Typography: stubComponent()
    },
    "@/componets/organisms": {
      CartCard: stubComponent(),
      ContactForm: stubComponent(),
      ListCartCardSkeleton: stubComponent(),
      OrderAmountSkeleton: stubComponent()
    },
    "@/componets/molecules": { Counter: stubComponent() },
    "@/hooks": { useStores: () => ({ cart, modal }) },
    "@/lib/publicGraphql": {
      queryPublicGraphql: async ({ variables }) => {
        if (!catalogAvailable) throw new Error("Catalog unavailable");
        return {
          products: {
            data: products.filter(({ attributes }) =>
              variables.compositeIds.includes(attributes.compositeId)
            )
          }
        };
      }
    },
    "@/lib/storefrontAnalytics": {
      trackCommerceEvent: (event, data) => {
        sent.push([event, structuredClone(data)]);
        send?.(event, data, cart);
      }
    },
    "@/query/schema": { GET_PRODUCTS_BY_COMPOSITE_ID_QUERY: "query" },
    "@/utils/helpers": helpers,
    "@/utils/navigation": {
      useRouter: () => ({ push: (href) => pushes.push(href) })
    },
    "@/utils/seo/productPath": { getProductHref: () => undefined },
    "@/utils/variables": {
      cookiesKeys: { promocode: "promocode" },
      localStorageKeys: { cart: "cart" },
      modalNames: {
        ModalCompletionOrder: "completed",
        ModalDeleteProductFromCart: "delete",
        ModalProductAddToCart: "added"
      }
    },
    "cookies-next": {
      deleteCookie: () => {
        promoCookie = "";
      },
      getCookie: () => promoCookie,
      setCookie: (key, name) => {
        promoCookie = name;
      }
    },
    formik: {
      useFormik: (options) => (formik = { ...options, handleSubmit: () => {} })
    },
    "mobx-react": { observer: (component) => component },
    "mobx-react-lite": { observer: (component) => component },
    "next-intl": {
      useLocale: () => locale,
      useTranslations: () => (key, params) => {
        if (key === "CheckOut.unavailable") return params.names;
        if (key !== "CheckOut.earlierOrder") return key;
        return appRequire(`./messages/${locale}.json`)
          .CheckOut.earlierOrder.replace("{orderId}", params.orderId)
          .replace("{total}", params.total);
      }
    },
    "next/dynamic": () => stubComponent(),
    "react-hot-toast": {
      success: () => addedToasts.push("added"),
      toast: Object.assign(notify, { error: notify })
    }
  });
  Object.assign(
    helpers,
    load(resolve(src, "utils/helpers/calculeteAmountWithDiscount.ts")),
    load(resolve(src, "utils/helpers/stock.ts")),
    load(resolve(src, "utils/helpers/pendingOrder.ts")),
    load(resolve(src, "utils/helpers/shouldKeepIdempotencyKey.ts")),
    { getLocale: ({ locale }) => locale }
  );
  const { Cart } = load(resolve(src, "stores/cart.ts"));
  cart = new Cart({ localization: { locale: "uk" }, modal });
  const component = (file, name) => load(resolve(src, file))[name];
  const BuyButton = component(
    "componets/molecules/BuyButton/index.tsx",
    "BuyButton"
  );
  const Counter = component("componets/molecules/Counter/index.tsx", "Counter");

  return {
    cart,
    cookie: () => promoCookie,
    changeCookie(name) {
      promoCookie = name;
    },
    expireCookie() {
      promoCookie = "";
    },
    sent,
    toasts,
    toastIds,
    addedToasts,
    pushes,
    requests,
    answers,
    modal,
    confirmation() {
      assert.equal(modal.opened.at(-1), "completed");
      const Completion = component(
        "componets/molecules/Modals/ModalCompletionOrder/index.tsx",
        "ModalCompletionOrder"
      );
      const tree = Completion({
        open: true,
        data: modal.data?.completed,
        onClose() {}
      });
      return walk(tree)
        .flatMap(({ props }) => React.Children.toArray(props.children))
        .filter((child) => typeof child === "string")
        .join(" ");
    },
    events: (name) =>
      sent.filter(([event]) => event === name).map(([, data]) => data),
    buy(attributes, addSurface) {
      const button = BuyButton({ data: attributes, id: "1", addSurface });
      button.props.onClick({ preventDefault() {} });
    },
    counter(compositeId, addSurface) {
      const quantity = cart.selectedProducts[compositeId].quantity;
      const available = helpers.getAvailableQuantity(
        catalog.find(({ attributes }) => attributes.compositeId === compositeId)
          .attributes.numberOf
      );
      const tree = Counter({
        compositeId,
        initialValue: quantity,
        availabilityQuantity: available,
        addSurface
      });
      const control = (label) =>
        find(tree, (props) => props["aria-label"] === label);
      return {
        increase: () => control("increase").onClick(),
        decrease: () => control("decrease").onClick(),
        edit: (value) => control("quantity").onChange({ target: { value } }),
        blur: () => control("quantity").onBlur(),
        type: (...keystrokes) => {
          for (const value of keystrokes) {
            control("quantity").onChange({ target: { value } });
          }
          control("quantity").onBlur();
        }
      };
    },
    miniCart(onClose = () => {}) {
      const { ModalProductAddToCart } = load(
        resolve(
          src,
          "componets/molecules/Modals/ModalProductAddToCart/index.tsx"
        )
      );
      return ModalProductAddToCart({ open: true, onClose, data: {} });
    },
    cartPage() {
      const { CartPage } = load(resolve(src, "componets/pages/CartPage.tsx"));
      return CartPage({});
    },
    listCartCard(props) {
      return component(
        "componets/organisms/ListCartCard/index.tsx",
        "default"
      )(props);
    },
    cartCard(props) {
      return component(
        "componets/organisms/CartCard/index.tsx",
        "CartCard"
      )(props);
    },
    async openCheckout({ strictMode = false, portal = false } = {}) {
      const { CheckoutPage } = load(
        resolve(src, "componets/pages/CheckoutPage.tsx")
      );
      effects.length = 0;
      renderToStaticMarkup(
        React.createElement(CheckoutPage, {
          portal,
          notices: appRequire(`./messages/${locale}.json`).CheckoutReview
        })
      );
      const mounted = effects.splice(0);
      runEffects(mounted);
      if (strictMode) runEffects(mounted);
      await setImmediate();
    },
    submit: (overrides) => formik.onSubmit({ ...values, ...overrides }),
    /** One mounted product page; each render runs its effects like React does on changed deps. */
    productPage() {
      const { WrapperProduct } = load(
        resolve(src, "componets/organisms/WrapperProduct/index.tsx")
      );
      const slots = { list: [] };
      return {
        render(attributes, { strictMode = false } = {}) {
          effects.length = 0;
          refSlots = Object.assign(slots, { next: 0 });
          try {
            WrapperProduct({ data: { id: "1", attributes } });
          } finally {
            refSlots = undefined;
          }
          const mounted = effects.splice(0);
          runEffects(mounted);
          if (strictMode) runEffects(mounted);
        }
      };
    },
    viewProduct(attributes) {
      this.productPage().render(attributes);
    }
  };
}

const plainClick = { button: 0 };

test("the mini-cart opens on Buy until the shopper closes it, then a toast confirms", () => {
  const doc = openDocument();
  doc.buy(tobacco.attributes);
  doc.buy(coal.attributes);
  assert.deepEqual(doc.modal.opened, ["added", "added"]);
  assert.deepEqual(doc.addedToasts, []);
  assert.deepEqual(doc.modal.data.added, { compositeId: "202-coco" });

  let closed = 0;
  find(
    doc.miniCart(() => closed++),
    (props) => props.labelledBy === "id"
  ).onClose();
  assert.equal(closed, 1);
  doc.buy(tobacco.attributes);
  assert.deepEqual(doc.modal.opened, ["added", "added"]);
  assert.deepEqual(doc.addedToasts, ["added"]);
  assert.equal(
    globalThis.window.sessionStorage.getItem("mini-cart-dismissed"),
    "1"
  );
});

const addMixedBasket = (doc) => {
  doc.buy(tobacco.attributes);
  doc.counter("101-blend", "mini_cart").increase();
  doc.buy(coal.attributes);
};

test("list, search, product page and both cart counters report only the units actually added", async () => {
  const doc = openDocument();
  doc.buy(tobacco.attributes);
  doc.buy(tobacco.attributes, "product_page");
  globalThis.window.location.pathname = "/uk/search";
  doc.buy(coal.attributes);
  await doc.cart.refetchProductsInTheCart();

  doc.counter("101-blend", "cart_page").increase();
  doc.counter("101-blend", "cart_page").increase();
  doc.counter("101-blend", "mini_cart").type("2");
  doc.counter("101-blend", "mini_cart").decrease();
  doc.counter("101-blend", "cart_page").type("3");
  doc.counter("202-coco", "mini_cart").type("4");
  doc.counter("202-coco", "mini_cart").type("4");

  assert.deepEqual(
    doc
      .events("add_to_cart")
      .map(({ add_surface, value, items }) => [
        add_surface,
        items[0].item_id,
        items[0].quantity,
        value
      ]),
    [
      ["catalog_list", "101-blend", 1, 270],
      ["product_page", "101-blend", 1, 270],
      ["search_results", "202-coco", 1, 100],
      ["cart_page", "101-blend", 1, 270],
      ["cart_page", "101-blend", 2, 540],
      ["mini_cart", "202-coco", 3, 300]
    ]
  );
  assert.deepEqual(doc.events("add_to_cart")[0], {
    currency: "UAH",
    value: 270,
    items: [
      {
        item_id: "101-blend",
        item_name: "Тютюн Blend",
        item_category: "tobacco",
        price: 270,
        quantity: 1
      }
    ],
    add_surface: "catalog_list"
  });
  assert.equal(doc.cart.selectedProducts["101-blend"].quantity, 3);
  assert.equal(doc.cart.selectedProducts["202-coco"].quantity, 4);
});

test("a saved code keeps catalog, product and search additions at the displayed card price", async () => {
  const doc = openDocument({
    promoCookie: "WINTER",
    preview: () => Response.json(pricedLine(1))
  });
  doc.buy(tobacco.attributes);
  await doc.cart.refetchProductsInTheCart();
  const disconnect = doc.cart.promo.connect();
  await setImmediate();
  assert.equal(doc.cart.promo.cost?.goodsKop, 12345);
  disconnect();

  doc.buy(tobacco.attributes, "product_page");
  globalThis.window.location.pathname = "/uk/search";
  doc.buy(coal.attributes);
  assert.deepEqual(
    doc
      .events("add_to_cart")
      .map(({ add_surface, value }) => [add_surface, value]),
    [
      ["catalog_list", 270],
      ["product_page", 270],
      ["search_results", 100]
    ]
  );
  assert.equal(doc.cookie(), "WINTER");
});

for (const surface of ["cart_page", "mini_cart"]) {
  test(`a typed addition in ${surface} never falls back to retail after the cart unmounts`, async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    for (const product of [tobacco, coal]) {
      const doc = openDocument({
        promoCookie: "WINTER",
        preview: ({ items }) =>
          Response.json(
            product === tobacco ? pricedLine(items[0].quantity) : ordinary()
          )
      });
      doc.buy(product.attributes);
      await doc.cart.refetchProductsInTheCart();
      const disconnect = doc.cart.promo.connect();
      await setImmediate();
      doc.sent.length = 0;
      const counter = doc.counter(product.attributes.compositeId, surface);
      counter.edit("3");
      t.mock.timers.tick(300);
      await setImmediate();
      assert.equal(
        doc.cart.promo.quote?.mode,
        product === tobacco ? "cost" : "percent"
      );
      disconnect();
      counter.blur();
      assert.deepEqual(doc.events("add_to_cart"), []);
    }
  });
}

test("the quantity cap, an unchanged quantity and a decrease to the removal prompt add nothing", async () => {
  const doc = openDocument();
  for (let i = 0; i < 22; i++) doc.buy(coal.attributes);
  assert.equal(doc.cart.selectedProducts["202-coco"].quantity, 20);
  assert.equal(doc.events("add_to_cart").length, 20);

  doc.buy(tobacco.attributes);
  await doc.cart.refetchProductsInTheCart();
  doc.counter("101-blend", "cart_page").type("3");
  doc.counter("101-blend", "cart_page").increase();
  doc.counter("101-blend", "cart_page").type("9");
  doc.counter("101-blend", "cart_page").type("1");
  assert.equal(doc.cart.selectedProducts["101-blend"].quantity, 1);
  doc.counter("101-blend", "cart_page").decrease();
  assert.deepEqual(doc.modal.opened.at(-1), "delete");
  assert.deepEqual(
    doc
      .events("add_to_cart")
      .slice(20)
      .map(({ items }) => items[0].quantity),
    [1, 2]
  );
});

test("a typed quantity reports its net addition once the buyer leaves the field", async () => {
  const doc = openDocument();
  for (let i = 0; i < 3; i++) doc.buy(coal.attributes);
  await doc.cart.refetchProductsInTheCart();
  doc.counter("202-coco", "cart_page").type("1", "5");
  doc.counter("202-coco", "cart_page").type("5", "1");
  assert.equal(doc.cart.selectedProducts["202-coco"].quantity, 1);
  assert.deepEqual(
    doc
      .events("add_to_cart")
      .slice(3)
      .map(({ value, items }) => [items[0].quantity, value]),
    [[2, 200]]
  );
});

test("cart counters on the cart page and in the mini-cart keep their own surface", () => {
  const doc = openDocument();
  doc.buy(tobacco.attributes);
  doc.cart.setProductsToCart(catalog.slice(0, 1));
  const card = (tree) =>
    find(tree, (props) => props.compositeId === "101-blend");
  assert.equal(card(doc.listCartCard({})).addSurface, "cart_page");
  assert.equal(
    card(doc.listCartCard({ addSurface: "mini_cart" })).addSurface,
    "mini_cart"
  );
  const counter = doc.cartCard({
    ...card(doc.listCartCard({ addSurface: "mini_cart" }))
  });
  assert.equal(
    find(counter, (props) => props.availabilityQuantity === 3).addSurface,
    "mini_cart"
  );
  assert.equal(
    find(doc.miniCart(), (props) => "isHideButtonReturnToShopping" in props)
      .addSurface,
    "mini_cart"
  );
});

test("a mixed basket enters checkout once from the mini-cart with current catalog facts", async () => {
  const doc = openDocument();
  addMixedBasket(doc);
  const link = find(doc.miniCart(), (props) => props.href === "/cart/checkout");
  link.onClick(plainClick);
  await doc.openCheckout({ strictMode: true });

  assert.deepEqual(doc.events("begin_checkout"), [
    {
      currency: "UAH",
      value: 640,
      items: [
        {
          item_id: "202-coco",
          item_name: "Вугілля Coco",
          item_category: "coal",
          price: 100,
          quantity: 1
        },
        {
          item_id: "101-blend",
          item_name: "Тютюн Blend",
          item_category: "tobacco",
          price: 270,
          quantity: 2
        }
      ],
      checkout_entry: "mini_cart"
    }
  ]);
  assert.equal(doc.cart.amountWithDiscount, 640);
});

test("cart page, direct, reload, new tab and stale markers each label the entry by how checkout was reached", async () => {
  const storage = memoryStorage();
  const doc = openDocument({ storage });
  doc.buy(tobacco.attributes);
  const page = doc.cartPage();
  find(page, (props) => "handleCheckout" in props).handleCheckout();
  assert.deepEqual(doc.pushes, ["/cart/checkout"]);
  await doc.openCheckout();
  await doc.openCheckout();

  const link = find(doc.miniCart(), (props) => props.href === "/cart/checkout");
  link.onClick({ button: 0, ctrlKey: true });
  await doc.openCheckout();

  const realNow = Date.now;
  link.onClick(plainClick);
  Date.now = () => realNow() + 61_000;
  try {
    await doc.openCheckout();
  } finally {
    Date.now = realNow;
  }

  const reloaded = openDocument({ storage });
  await reloaded.openCheckout();

  assert.deepEqual(
    [...doc.events("begin_checkout"), ...reloaded.events("begin_checkout")].map(
      ({ checkout_entry, value }) => [checkout_entry, value]
    ),
    [
      ["cart_page", 270],
      ["direct", 270],
      ["direct", 270],
      ["direct", 270],
      ["direct", 270]
    ]
  );
});

test("an empty checkout sends nothing", async () => {
  const doc = openDocument();
  find(doc.miniCart(), (props) => props.href === "/cart/checkout").onClick(
    plainClick
  );
  await doc.openCheckout();
  assert.deepEqual(doc.sent, []);
});

test("an older persisted cart still enters checkout, enriched by the catalog or kept as saved", async () => {
  const saved = JSON.stringify({
    "101-blend": {
      id: "1",
      quantity: 2,
      attributes: { price: 300, discount: 10, odId: 101, name: "Blend (saved)" }
    }
  });
  const restored = openDocument({ storage: memoryStorage({ cart: saved }) });
  await restored.openCheckout();
  const offline = openDocument({
    storage: memoryStorage({ cart: saved }),
    catalogAvailable: false
  });
  await offline.openCheckout();

  assert.deepEqual(restored.events("begin_checkout")[0].items, [
    {
      item_id: "101-blend",
      item_name: "Тютюн Blend",
      item_category: "tobacco",
      price: 270,
      quantity: 2
    }
  ]);
  assert.deepEqual(offline.events("begin_checkout"), [
    {
      currency: "UAH",
      value: 540,
      items: [
        {
          item_id: "101-blend",
          item_name: "Blend (saved)",
          price: 270,
          quantity: 2
        }
      ],
      checkout_entry: "direct"
    }
  ]);
});

test("a promocode prices checkout like the cart total, including per-line rounding", async () => {
  const doc = openDocument({
    promoCookie: "SALE",
    preview: ({ name }) =>
      Response.json({
        mode: "percent",
        promocode: {
          name,
          discount: 15,
          minAmount: 0,
          numberOfUses: 1,
          dateStart: "2020-01-01",
          dateEnd: "2099-01-01",
          categories: { data: [{ attributes: { name: "coal" } }] }
        }
      })
  });
  doc.buy({ ...tobacco.attributes, price: 333, discount: 7 });
  doc.buy(coal.attributes);
  doc.buy(coal.attributes);
  catalog[0] = product("101-blend", "Тютюн Blend", "tobacco", 333, 7, 3);
  try {
    await doc.openCheckout();
  } finally {
    catalog[0] = tobacco;
  }
  const [begin] = doc.events("begin_checkout");
  assert.equal(begin.value, doc.cart.amountWithDiscount);
  assert.deepEqual(
    begin.items.map(({ item_id, price, quantity }) => [
      item_id,
      price,
      quantity
    ]),
    [
      ["202-coco", 85, 2],
      ["101-blend", 309, 1]
    ]
  );
  assert.equal(begin.value, 479);
});

const receipt = {
  transaction_id: "74",
  currency: "UAH",
  value: 640,
  items: [
    {
      item_id: "101-blend",
      item_name: "Тютюн Blend",
      price: 270,
      quantity: 2
    },
    {
      item_id: "202-coco",
      item_name: "Вугілля Coco",
      item_category: "coal",
      price: 100,
      quantity: 1
    }
  ]
};

const checkoutWithBasket = async (options) => {
  const doc = openDocument(options);
  addMixedBasket(doc);
  await doc.openCheckout();
  doc.sent.length = 0;
  return doc;
};

test("an accepted order reports its server receipt once, before the cart clears, with a known category filled in", async () => {
  const linesWhenSent = [];
  const doc = await checkoutWithBasket({
    send: (event, data, cart) =>
      linesWhenSent.push(Object.keys(cart.selectedProducts).length)
  });
  linesWhenSent.length = 0;
  doc.answers.push({
    status: 200,
    body: {
      ok: true,
      notified: false,
      receipt: { ...receipt, phone: values.phone, idempotencyKey: "secret" }
    }
  });
  await doc.submit();

  assert.deepEqual(doc.sent, [
    [
      "purchase",
      {
        ...receipt,
        items: [
          { ...receipt.items[0], item_category: "tobacco" },
          receipt.items[1]
        ]
      }
    ]
  ]);
  assert.deepEqual(linesWhenSent, [2]);
  assert.deepEqual(doc.cart.selectedProducts, {});
  assert.deepEqual(doc.modal.opened, ["added", "added", "completed"]);
  assert.match(doc.confirmation(), /accepted .*managerContact/);
});

test("a lost response, a UI retry and a reload replay report one purchase", async () => {
  const storage = memoryStorage();
  const doc = await checkoutWithBasket({ storage });
  doc.answers.push(new TypeError("Failed to fetch"));
  await doc.submit();
  assert.deepEqual(doc.sent, []);
  assert.deepEqual(doc.toasts, ["CheckOut.maybeAccepted"]);

  doc.answers.push({
    status: 200,
    body: { ok: true, notified: true, receipt }
  });
  await doc.submit();
  assert.equal(doc.requests[0].idempotencyKey, doc.requests[1].idempotencyKey);
  assert.equal(doc.events("purchase").length, 1);

  const reloaded = await checkoutWithBasket({ storage });
  reloaded.answers.push({
    status: 200,
    body: { ok: true, notified: true, receipt }
  });
  await reloaded.submit();
  assert.deepEqual(reloaded.sent, []);
  assert.deepEqual(reloaded.modal.opened.at(-1), "completed");

  const next = await checkoutWithBasket({ storage });
  next.answers.push({
    status: 200,
    body: {
      ok: true,
      notified: true,
      receipt: { ...receipt, transaction_id: "75" }
    }
  });
  await next.submit();
  assert.deepEqual(
    next.events("purchase").map(({ transaction_id }) => transaction_id),
    ["75"]
  );
});

test("checkout can recover an order in memory when browser storage is blocked from the start", async () => {
  const denied = () => {
    throw new Error("Storage denied");
  };
  const storage = { getItem: denied, setItem: denied, removeItem: denied };
  const doc = await checkoutWithBasket({ storage });
  window.sessionStorage = storage;
  doc.answers.push(new TypeError("Lost response"), {
    status: 200,
    body: { ok: true, receipt }
  });
  await doc.submit();
  await doc.submit();
  assert.equal(doc.modal.opened.at(-1), "completed");
  assert.equal(doc.requests.length, 2);
  assert.equal(doc.requests[0].idempotencyKey, doc.requests[1].idempotencyKey);
  assert.deepEqual(doc.cart.selectedProducts, {});
});

test("without storage a document still remembers its purchases and completes the order", async () => {
  const blocked = {
    getItem() {
      throw new Error("Storage denied");
    },
    setItem() {
      throw new Error("Storage denied");
    },
    removeItem() {}
  };
  const doc = await checkoutWithBasket({ storage: memoryStorage() });
  globalThis.window.localStorage = blocked;
  globalThis.localStorage = blocked;
  globalThis.window.sessionStorage = blocked;
  for (let i = 0; i < 2; i++) {
    if (i) {
      addMixedBasket(doc);
      await doc.cart.refetchProductsInTheCart();
    }
    doc.answers.push({
      status: 200,
      body: { ok: true, notified: true, receipt }
    });
    await doc.submit();
    assert.equal(doc.modal.opened.at(-1), "completed");
    assert.deepEqual(doc.cart.selectedProducts, {});
  }
  assert.equal(doc.requests.length, 2);
  assert.deepEqual(doc.requests[1].items, doc.requests[0].items);
  assert.equal(doc.events("purchase").length, 1);
});

test("missing, legacy, malformed or unreadable receipts keep the success flow without a purchase", async () => {
  const bodies = [
    { ok: true, notified: true },
    { ok: true, notified: false, receipt: null },
    { ok: true, receipt: { ...receipt, currency: "USD" } },
    { ok: true, receipt: { ...receipt, transaction_id: "" } },
    { ok: true, receipt: { ...receipt, items: [] } },
    { ok: true, receipt: { ...receipt, value: "640" } },
    {
      ok: true,
      receipt: { ...receipt, items: [{ ...receipt.items[0], quantity: 0 }] }
    },
    new SyntaxError("Unexpected end of JSON input"),
    null
  ];
  for (const body of bodies) {
    const doc = await checkoutWithBasket();
    doc.answers.push({ status: 200, body });
    await doc.submit();
    assert.deepEqual(doc.sent, [], JSON.stringify(body));
    assert.deepEqual(doc.cart.selectedProducts, {});
    assert.equal(doc.modal.opened.at(-1), "completed");
    assert.deepEqual(doc.toasts, []);
  }
});

test("rejections and a failing sender never report or block an order", async () => {
  const doc = await checkoutWithBasket();
  doc.answers.push({
    status: 409,
    body: { error: "OUT_OF_STOCK", items: [], receipt }
  });
  doc.answers.push({ status: 500, body: { receipt } });
  await doc.submit();
  await doc.submit();
  assert.deepEqual(doc.sent, []);
  assert.equal(Object.keys(doc.cart.selectedProducts).length, 2);

  const failing = await checkoutWithBasket({
    send: () => {
      throw new Error("Tag failed");
    }
  });
  failing.answers.push({
    status: 200,
    body: { ok: true, notified: true, receipt }
  });
  await failing.submit();
  assert.deepEqual(failing.cart.selectedProducts, {});
  assert.equal(failing.modal.opened.at(-1), "completed");
  assert.deepEqual(failing.toasts, []);
});

test("through the real sender, a mixed basket after two banners carries the latest banner to the order lines", async () => {
  const id = "G-LOCALTEST";
  const shared = new Map();
  const win = Object.assign(new EventTarget(), {
    location: new URL("https://hookahstore.com.ua/uk"),
    setTimeout,
    clearTimeout,
    localStorage: {
      getItem: (key) => shared.get(key) ?? null,
      setItem: (key, value) => shared.set(key, String(value)),
      removeItem: (key) => shared.delete(key)
    }
  });
  const context = createContext({
    window: win,
    document: { referrer: "", title: "Cart" },
    URL,
    Date,
    setTimeout,
    clearTimeout,
    process: { env: { NEXT_PUBLIC_MEASUREMENT_ID: id } }
  });
  const load = createLoader({}, (source, options) =>
    runInContext(source, context, options)
  );
  const analytics = load(resolve(src, "lib/storefrontAnalytics.ts"));
  const cartAnalytics = load(resolve(src, "lib/cartAnalytics.ts"));
  const calls = () =>
    Array.from(win.dataLayer ?? [], (args) => Array.from(args));
  const answerSessions = () => {
    for (const [command, , , callback] of calls().splice(0))
      if (command === "get" && !callback.answered) {
        callback.answered = true;
        callback("1733390000");
      }
  };

  analytics.trackPromotionClick("home_hookah");
  answerSessions();
  analytics.trackPromotionClick("home_hookah_gift");
  answerSessions();
  await setImmediate();

  const cart = { cart: catalog, selectedProducts: {}, promocode: null };
  const add = (row, surface) =>
    cartAnalytics.changeCartQuantity(
      cart,
      row.attributes.compositeId,
      () => {
        const line = (cart.selectedProducts[row.attributes.compositeId] ??= {
          quantity: 0,
          attributes: row.attributes
        });
        line.quantity++;
      },
      surface,
      row.attributes
    );
  add(tobacco, "catalog_list");
  add(tobacco, "mini_cart");
  add(coal, "catalog_list");
  cartAnalytics.markCheckoutEntry("mini_cart", plainClick);
  cartAnalytics.trackCheckoutEntry(cart, cartAnalytics.takeCheckoutEntry());
  cartAnalytics.trackPurchase(receipt, cart);
  cartAnalytics.trackPurchase(receipt, cart);
  win.location.pathname = "/uk/complete";
  answerSessions();
  await setImmediate();

  const events = calls()
    .filter(([command, name]) => command === "event" && name !== "page_view")
    .map(([, name, data]) => [name, JSON.parse(JSON.stringify(data))]);
  assert.deepEqual(
    events.map(([name, data]) => [name, data.banner_id]),
    [
      ["select_promotion", "home_hookah"],
      ["select_promotion", "home_hookah_gift"],
      ["add_to_cart", "home_hookah_gift"],
      ["add_to_cart", "home_hookah_gift"],
      ["add_to_cart", "home_hookah_gift"],
      ["begin_checkout", "home_hookah_gift"],
      ["purchase", "home_hookah_gift"]
    ]
  );
  const [, purchase] = events.at(-1);
  assert.equal(purchase.transaction_id, "74");
  assert.equal(purchase.value, 640);
  assert.equal(purchase.page_location, "https://hookahstore.com.ua/uk");
  assert.equal(events[5][1].page_location, "https://hookahstore.com.ua/uk");
  assert.deepEqual(
    purchase.items.map(({ item_id, item_category, quantity, promotion_id }) => [
      item_id,
      item_category,
      quantity,
      promotion_id
    ]),
    [
      ["101-blend", "tobacco", 2, "home_hookah_gift"],
      ["202-coco", "coal", 1, "home_hookah_gift"]
    ]
  );
  assert.equal(events[5][1].checkout_entry, "mini_cart");
  assert.equal(events[5][1].value, 640);
});

const branded = (row, brand, extra = {}) => ({
  ...row,
  attributes: {
    ...row.attributes,
    brand: { data: { attributes: { name: brand, slug: "fixture-brand" } } },
    ...extra
  }
});
const blackHookah = branded(
  product("303-alpha-black", "Кальян Alpha X", "hookah", 9000, 5, 2),
  "Alpha Hookah",
  {
    additionalInfo: [
      { colors: { data: [{ attributes: { name: "Black", color: "#000" } }] } }
    ]
  }
);
const { withPackWeightVariant } = createLoader({})(
  resolve(src, "utils/catalog/packWeightVariant.ts")
);
const sizes = (...grams) => ({
  data: grams.map((size) => ({ attributes: { size } }))
});
// The product page query lists the brand line's weights; the page resolves this pack's own.
const brandedTobacco = withPackWeightVariant(
  branded(tobacco, "Darkside", {
    product: [
      {
        tobacco: { data: { id: "7", attributes: { weights: sizes(50, 100) } } }
      }
    ]
  }),
  100
);

test("a product page reports one view_item with brand, category, variant and shelf price", async () => {
  const doc = openDocument({
    path: "/uk/hookah/alpha/303-alpha-black",
    products: [blackHookah],
    promoCookie: "HALF",
    preview: () =>
      Response.json({
        mode: "percent",
        promocode: {
          ...ordinary(50).promocode,
          name: "HALF",
          categories: { data: [{ attributes: { name: "hookah" } }] }
        }
      })
  });
  doc.buy(blackHookah.attributes);
  await doc.openCheckout();
  assert.equal(doc.cart.promocode?.discount, 50);
  doc.viewProduct(blackHookah.attributes);
  doc.viewProduct(brandedTobacco.attributes);
  doc.viewProduct({ ...coal.attributes, name: "" });
  assert.deepEqual(doc.events("view_item"), [
    {
      currency: "UAH",
      value: 8550,
      items: [
        {
          item_id: "303-alpha-black",
          item_name: "Кальян Alpha X",
          item_brand: "Alpha Hookah",
          item_category: "hookah",
          item_variant: "Black",
          price: 8550,
          quantity: 1
        }
      ]
    },
    {
      currency: "UAH",
      value: 270,
      items: [
        {
          item_id: "101-blend",
          item_name: "Тютюн Blend",
          item_brand: "Darkside",
          item_category: "tobacco",
          item_variant: "100g",
          price: 270,
          quantity: 1
        }
      ]
    }
  ]);
});

test("a mounted product page sends view_item once per product across re-renders", () => {
  const doc = openDocument({ path: "/uk/hookah/alpha/303-alpha-black" });
  const page = doc.productPage();
  page.render(blackHookah.attributes, { strictMode: true });
  page.render({ ...blackHookah.attributes });
  page.render({ ...blackHookah.attributes, numberOf: 1 });
  assert.deepEqual(
    doc.events("view_item").map(({ items }) => items[0].item_id),
    ["303-alpha-black"]
  );

  page.render(brandedTobacco.attributes);
  page.render({ ...brandedTobacco.attributes });
  assert.deepEqual(
    doc.events("view_item").map(({ items }) => items[0].item_id),
    ["303-alpha-black", "101-blend"]
  );
});

const cartRow = ({ attributes }) => {
  const row = { ...attributes };
  delete row.additionalInfo;
  delete row.product;
  return { attributes: row };
};

test("brand and variant follow a product from add_to_cart through begin_checkout to purchase", async () => {
  const doc = openDocument({
    products: [blackHookah, brandedTobacco].map(cartRow)
  });
  doc.buy(blackHookah.attributes, "product_page");
  doc.buy(brandedTobacco.attributes, "product_page");
  const expected = {
    "303-alpha-black": {
      item_brand: "Alpha Hookah",
      item_category: "hookah",
      item_variant: "Black"
    },
    "101-blend": {
      item_brand: "Darkside",
      item_category: "tobacco",
      item_variant: "100g"
    }
  };
  const fields = (items) =>
    Object.fromEntries(
      items.map(({ item_id, item_brand, item_category, item_variant }) => [
        item_id,
        { item_brand, item_category, item_variant }
      ])
    );
  assert.deepEqual(
    fields(doc.events("add_to_cart").flatMap(({ items }) => items)),
    expected
  );
  assert.equal(
    doc.cart.selectedProducts["303-alpha-black"].attributes.itemVariant,
    "Black"
  );

  await doc.openCheckout();
  const [begin] = doc.events("begin_checkout");
  assert.deepEqual(fields(begin.items), expected);

  doc.answers.push({
    status: 200,
    body: {
      ok: true,
      notified: true,
      receipt: {
        transaction_id: "91",
        currency: "UAH",
        value: 8820,
        items: [
          {
            item_id: "303-alpha-black",
            item_name: "Кальян Alpha X",
            item_category: "hookah",
            price: 8550,
            quantity: 1
          },
          {
            item_id: "101-blend",
            item_name: "Тютюн Blend",
            item_category: "tobacco",
            price: 270,
            quantity: 1
          }
        ]
      }
    }
  });
  await doc.submit();
  const [purchase] = doc.events("purchase");
  assert.equal(purchase.transaction_id, "91");
  assert.equal(purchase.value, 8820);
  assert.deepEqual(fields(purchase.items), expected);
});

test("a delayed purchase claim keeps the submitted brand and variant after the cart clears", async () => {
  const doc = openDocument({ products: [cartRow(blackHookah)] });
  doc.buy(blackHookah.attributes, "product_page");
  await doc.openCheckout({ portal: true });
  const purchaseId = "p".repeat(43);
  const claim = Promise.withResolvers();
  doc.answers.push(
    { status: 200, body: { idempotencyKey: "v2." + "k".repeat(43) } },
    {
      status: 200,
      body: {
        ok: true,
        ref: "r".repeat(43),
        receipt: {
          transaction_id: "92",
          purchaseId,
          currency: "UAH",
          value: 8550,
          items: [
            {
              item_id: "303-alpha-black",
              item_name: "Alpha X",
              price: 8550,
              quantity: 1
            }
          ]
        }
      }
    },
    { status: 200, body: claim.promise }
  );
  await doc.submit();
  assert.equal(doc.requests.at(-1).command.kind, "claimPurchase");
  assert.deepEqual(doc.cart.orderItems, []);
  assert.deepEqual(doc.events("purchase"), []);
  claim.resolve({ purchase: true });
  await setImmediate();
  const [purchase] = doc.events("purchase");
  assert.equal(purchase.transaction_id, purchaseId);
  assert.equal(purchase.items[0].item_brand, "Alpha Hookah");
  assert.equal(purchase.items[0].item_variant, "Black");
});

const offer = (quoteId = "a".repeat(64)) => ({
  name: "WINTER",
  quoteId,
  mode: "cost",
  lines: [
    {
      compositeId: "101-blend",
      quantity: 2,
      unitKop: 12345,
      totalKop: 24690,
      status: "cost"
    },
    {
      compositeId: "202-coco",
      quantity: 1,
      unitKop: 10000,
      totalKop: 10000,
      status: "fallback"
    }
  ],
  goodsKop: 34690,
  regularKop: 64000,
  packingKop: 2000,
  totalKop: 36690
});

test("a quoted quantity edit reports just the added units even after a preview finishes before blur", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const doc = openDocument({
    promoCookie: "WINTER",
    preview: () => Response.json(offer())
  });
  doc.buy(tobacco.attributes);
  doc.buy(coal.attributes);
  await doc.openCheckout();
  const counter = doc.counter("101-blend", "cart_page");
  counter.edit("2");
  t.mock.timers.tick(300);
  await setImmediate();
  assert.equal(doc.cart.promo.cost?.goodsKop, 34690);
  counter.blur();
  const added = doc.events("add_to_cart").at(-1);
  assert.equal(added.items[0].quantity, 1);
  assert.equal(added.value, 123.45);
});

function pricedLine(quantity, unitKop = 12345) {
  const totalKop = unitKop * quantity;
  return {
    ...offer(),
    lines: [{ ...offer().lines[0], quantity, unitKop, totalKop }],
    regularKop: 27000 * quantity,
    goodsKop: totalKop,
    totalKop: totalKop + 2000
  };
}

async function personalCounter(t, surface, promo = false, connectPromo = true) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const quotes = [];
  const code = Promise.withResolvers();
  let first = true;
  const doc = openDocument({
    promoCookie: promo ? "WINTER" : "",
    preview() {
      if (!first) return code.promise;
      first = false;
      return Response.json(ordinary());
    },
    place({ lines }) {
      const answer = Promise.withResolvers();
      quotes.push((status = 200, items = lines) =>
        answer.resolve({
          status,
          body: {
            issuedAt: 1,
            expiresAt: 60001,
            canSubmit: true,
            lines: items.map((line) => ({
              ...line,
              unitKop: 6537,
              lineKop: line.quantity * 6537
            }))
          }
        })
      );
      return answer.promise;
    }
  });
  window.addEventListener = window.removeEventListener = () => {};
  doc.buy(coal.attributes);
  await doc.cart.refetchProductsInTheCart();
  if (connectPromo) openDocuments.push(doc.cart.promo.connect());
  await setImmediate();
  const disconnect = doc.cart.personal.connect("buyer", null);
  openDocuments.push(disconnect);
  await setImmediate();
  quotes[0]();
  await setImmediate();
  assert.equal(doc.cart.personal.blocked, false);
  doc.sent.length = 0;
  return {
    doc,
    quotes,
    disconnect,
    counter: () => doc.counter("202-coco", surface),
    events: () => doc.events("add_to_cart"),
    async advance(ms) {
      t.mock.timers.tick(ms);
      await setImmediate();
    },
    async confirmPromo() {
      code.resolve(Response.json(ordinary()));
      await setImmediate();
    }
  };
}

test("personal additions without a code only need the personal price subscription", async (t) => {
  const { counter, advance, quotes, events } = await personalCounter(
    t,
    "cart_page",
    false,
    false
  );
  counter().increase();
  await advance(180);
  assert.deepEqual(events(), []);
  quotes[1]();
  await setImmediate();
  assert.deepEqual(
    events().map(({ value }) => value),
    [65.37]
  );
});

for (const [surface, promo] of [
  ["cart_page", false],
  ["mini_cart", true]
]) {
  for (const edits of ["++", "+-+"]) {
    test(`personal additions on ${surface} retain ${edits} at the current price`, async (t) => {
      const { quotes, counter, events, advance, confirmPromo } =
        await personalCounter(t, surface, promo);
      for (const edit of edits) {
        if (edit === "+") counter().increase();
        else counter().decrease();
      }
      await advance(300);
      if (promo) await confirmPromo();
      assert.deepEqual(events(), []);
      assert.equal(quotes.length, 2);
      quotes[1]();
      await setImmediate();
      assert.deepEqual(
        events().map(({ items, value, add_surface }) => [
          items[0].quantity,
          items[0].price,
          value,
          add_surface
        ]),
        Array(edits === "++" ? 2 : 1).fill([1, 65.37, 65.37, surface])
      );
    });
  }
}

for (const change of [
  "logout",
  "switch",
  "reset",
  "error",
  "missing",
  "late"
]) {
  test(`personal additions are discarded on ${change}`, async (t) => {
    const { doc, quotes, counter, events, advance, confirmPromo, disconnect } =
      await personalCounter(t, "cart_page", change === "late");
    counter().increase();
    await advance(4000);
    if (change === "late") {
      await confirmPromo();
      await advance(3001);
    }
    assert.equal(quotes.length, 2);
    if (change === "logout") disconnect();
    if (change === "switch")
      openDocuments.push(doc.cart.personal.connect("another", null));
    if (change === "reset") doc.cart.clearCart({ keepPromo: true });
    if (change === "error") {
      quotes[1](503);
      await setImmediate();
      doc.cart.personal.retry();
    }
    await advance(180);
    quotes.at(-1)(200, change === "missing" ? [] : undefined);
    await setImmediate();
    assert.deepEqual(events(), []);
  });
}

async function counterWithPromo(first = pricedLine(1), product = tobacco) {
  const checks = [];
  const doc = openDocument({
    promoCookie: "WINTER",
    preview: (request) => {
      if (!checks.length) {
        checks.push({ request });
        return Response.json(first);
      }
      const next = Promise.withResolvers();
      checks.push({
        request,
        answer: (body, status = 200) =>
          next.resolve(Response.json(body, { status }))
      });
      return next.promise;
    }
  });
  doc.buy(product.attributes);
  await doc.openCheckout();
  assert.ok(doc.cart.promo.quote);
  doc.sent.length = 0;
  const counter = () =>
    doc.counter(product.attributes.compositeId, "cart_page");
  return { doc, checks, counter };
}

test("a confirmed click defers only the added unit until its matching sale price arrives", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { doc, checks, counter } = await counterWithPromo();
  counter().increase();
  assert.equal(doc.cart.totalProductsQuantity, 2);
  assert.equal(doc.cart.promo.quote, null);
  assert.equal(doc.cart.promo.checking, true);
  assert.deepEqual(doc.sent, []);
  await doc.submit();
  assert.deepEqual(doc.requests, []);
  t.mock.timers.tick(300);
  await setImmediate();
  checks[1].answer(pricedLine(2));
  await setImmediate();
  const [added] = doc.events("add_to_cart");
  assert.equal(doc.sent.length, 1);
  assert.equal(added.add_surface, "cart_page");
  assert.equal(added.value, 123.45);
  assert.equal(added.items[0].price, 123.45);
  assert.equal(added.items[0].quantity, 1);
  assert.doesNotMatch(
    JSON.stringify(added),
    /Kop|purchasePrice|promo|packing|WINTER/i
  );
});

test("a confirmed typed edit before the preview reports the net increase once on the new terms", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { doc, checks, counter } = await counterWithPromo();
  const field = counter();
  field.type("2", "3");
  field.blur();
  assert.deepEqual(doc.sent, []);
  t.mock.timers.tick(300);
  await setImmediate();
  assert.equal(checks.length, 2);
  checks[1].answer(pricedLine(3, 12099));
  await setImmediate();
  assert.deepEqual(
    doc
      .events("add_to_cart")
      .map(({ value, items }) => [value, items[0].price, items[0].quantity]),
    [[241.98, 120.99, 2]]
  );
});

test("a typed increase partially undone before the quote counts each retained unit once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { doc, checks, counter } = await counterWithPromo();
  counter().type("3");
  counter().decrease();
  counter().increase();
  t.mock.timers.tick(300);
  await setImmediate();
  checks[1].answer(pricedLine(3));
  await setImmediate();
  const events = doc.events("add_to_cart");
  assert.equal(
    events.reduce((sum, event) => sum + event.value, 0),
    246.9
  );
  assert.equal(
    events
      .flatMap(({ items }) => items)
      .reduce((sum, item) => sum + item.quantity, 0),
    2
  );
});

test("a confirmed burst uses one current percentage check even if an increment is undone", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { doc, checks, counter } = await counterWithPromo(ordinary(), coal);
  counter().increase();
  counter().increase();
  counter().decrease();
  counter().increase();
  counter().increase();
  t.mock.timers.tick(299);
  assert.equal(checks.length, 1);
  assert.equal(doc.cart.promo.blocked, true);
  t.mock.timers.tick(1);
  await setImmediate();
  assert.equal(checks.length, 2);
  assert.deepEqual(checks[1].request.items, [
    { compositeId: "202-coco", quantity: 4 }
  ]);
  checks[1].answer(ordinary(20));
  await setImmediate();
  const events = doc.events("add_to_cart");
  assert.equal(
    events.reduce((sum, event) => sum + event.value, 0),
    240
  );
  assert.equal(
    events
      .flatMap(({ items }) => items)
      .reduce((sum, item) => sum + item.quantity, 0),
    3
  );
  assert.ok(events.every(({ items }) => items[0].price === 80));
});

test("a confirmed burst ignores superseded cost prices and drops refused, removed or edited additions", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const change of ["superseded", "rejected", "removed", "edited"]) {
    const { doc, checks, counter } = await counterWithPromo();
    counter().increase();
    t.mock.timers.tick(300);
    await setImmediate();
    if (change === "superseded") counter().increase();
    if (change === "removed") doc.cart.removeProductFromCart("101-blend");
    if (change === "edited") doc.cart.promo.edit("SPRING");
    if (change === "rejected")
      checks[1].answer({ error: "PROMOCODE_MIN_AMOUNT", minAmount: 9999 }, 400);
    else checks[1].answer(pricedLine(2, 10000));
    await setImmediate();
    assert.deepEqual(doc.events("add_to_cart"), [], change);
    if (change === "superseded") {
      t.mock.timers.tick(300);
      await setImmediate();
      checks[2].answer(pricedLine(3, 12099));
      await setImmediate();
      assert.equal(
        doc.events("add_to_cart").reduce((sum, event) => sum + event.value, 0),
        241.98
      );
    } else if (change === "rejected") {
      doc.cart.promo.apply();
      checks[2].answer(pricedLine(2));
      await setImmediate();
      assert.deepEqual(doc.events("add_to_cart"), []);
    }
  }
});

test("quoted checkout and purchase track exact sale prices once without packing attributes or promo terms", async () => {
  const doc = openDocument({
    promoCookie: "WINTER",
    preview: () => Response.json(offer())
  });
  addMixedBasket(doc);
  await doc.openCheckout({ strictMode: true });
  assert.equal(doc.events("begin_checkout").length, 1);
  const [begin] = doc.events("begin_checkout");
  assert.equal(begin.value, 366.9);
  assert.equal(
    begin.items.find(({ item_id }) => item_id === "101-blend").price,
    123.45
  );
  const card = find(
    doc.listCartCard({}),
    (props) => props.compositeId === "101-blend"
  );
  assert.equal(card.line.totalKop, 24690);
  const accepted = {
    ...receipt,
    value: 366.9,
    packing: 20,
    promoTerms: {},
    purchasePrice: 1,
    items: [
      {
        ...receipt.items[0],
        price: 123.45,
        promoPricing: {},
        purchasePrice: 1
      },
      receipt.items[1]
    ]
  };
  doc.answers.push({ status: 200, body: { ok: true, receipt: accepted } });
  await doc.submit();
  assert.equal(doc.requests[0].promocode, "WINTER");
  assert.equal(doc.requests[0].promoQuoteId, offer().quoteId);
  assert.doesNotMatch(
    JSON.stringify(doc.requests[0]),
    /price|packing|status|Kop/i
  );
  const [purchase] = doc.events("purchase");
  assert.equal(purchase.value, 366.9);
  assert.equal(purchase.items.length, 2);
  assert.equal(purchase.items[0].price, 123.45);
  assert.doesNotMatch(
    JSON.stringify([purchase, begin]),
    /packing|purchasePrice|promo|Kop|WINTER/i
  );
  assert.equal(doc.cart.promo.quote, null);
  assert.equal(doc.cookie(), "");
});

test("quoted checkout changes require a second buyer action on the refreshed amount", async () => {
  let current = offer();
  const doc = openDocument({
    promoCookie: "WINTER",
    preview: () => Response.json(current)
  });
  addMixedBasket(doc);
  await doc.openCheckout();
  current = offer("b".repeat(64));
  current.packingKop = 3000;
  current.totalKop = 37690;
  doc.answers.push({ status: 409, body: { error: "PROMOCODE_CHANGED" } });
  await doc.submit();
  await setImmediate();
  assert.equal(doc.requests.length, 1);
  assert.equal(doc.cart.promo.changed, true);
  assert.equal(doc.cart.amountWithDiscount, 376.9);
  assert.equal(doc.cookie(), "WINTER");
  assert.equal(window.sessionStorage.getItem("pendingOrderKey"), null);
  doc.answers.push({ status: 200, body: { ok: true } });
  await doc.submit();
  assert.equal(doc.requests[1].promoQuoteId, current.quoteId);
  assert.notEqual(
    doc.requests[0].idempotencyKey,
    doc.requests[1].idempotencyKey
  );
});

test("a changed quote notice survives automatic refresh until acknowledgement or a different code", async () => {
  for (const replace of [false, true]) {
    const doc = await checkoutWithBasket({
      promoCookie: "WINTER",
      preview: () => Response.json(offer())
    });
    doc.answers.push({ status: 409, body: { error: "PROMOCODE_CHANGED" } });
    await doc.submit();
    await doc.cart.refetchProductsInTheCart();
    await setImmediate();
    assert.equal(doc.cart.promo.changed, true);
    if (replace) {
      doc.expireCookie();
      doc.cart.promo.syncCookie();
    } else {
      doc.answers.push({ status: 429, body: { error: "RATE_LIMITED" } });
      await doc.submit();
    }
    assert.equal(doc.cart.promo.changed, false);
  }
});

test("quoted checkout keeps the accepted identity on a lost response even after a reload, a changed quote or missing stock", async () => {
  const storage = memoryStorage();
  const doc = openDocument({
    storage,
    promoCookie: "WINTER",
    preview: () => Response.json(offer())
  });
  addMixedBasket(doc);
  await doc.openCheckout();
  doc.answers.push(new TypeError("Failed to fetch"));
  await doc.submit();
  const session = window.sessionStorage;
  const saved = JSON.parse(session.getItem("pendingOrderKey"));
  assert.equal(Number.isSafeInteger(saved.startedAt), true);
  assert.deepEqual(Object.keys(saved).sort(), ["identity", "key", "startedAt"]);
  assert.doesNotMatch(
    JSON.stringify(saved.identity),
    /12345|123\.45|Kop|packing|purchasePrice|phone|Ivan|Petrenko|Branch/
  );
  assert.doesNotMatch(
    storage.getItem("cart"),
    /Kop|packing|purchasePrice|promoQuoteId/
  );
  const reloaded = openDocument({
    storage,
    promoCookie: "OTHER",
    preview: () => Response.json({ error: "OUT_OF_STOCK" }, { status: 400 })
  });
  window.sessionStorage = session;
  await reloaded.openCheckout();
  reloaded.cart.decrementNumberOfProductInCart("101-blend");
  reloaded.answers.push({ status: 200, body: { ok: true, receipt } });
  await reloaded.submit();
  assert.deepEqual(reloaded.requests[0], {
    ...doc.requests[0],
    replayOnly: true
  });
  assert.equal(reloaded.requests[0].promoQuoteId, offer().quoteId);
  assert.equal(session.getItem("pendingOrderKey"), null);
  assert.equal(reloaded.events("purchase").length, 1);
});

const timedOut = { status: 502, body: { error: "UPSTREAM_ERROR" } };
const missingOrder = { status: 409, body: { error: "ORDER_NOT_FOUND" } };
const pendingOrder = () =>
  JSON.parse(window.sessionStorage.getItem("pendingOrderKey"));

for (const portal of [false, true]) {
  for (const cookie of ["WINTER", "", "FRESH"]) {
    test(`a delayed acceptance with an emptied basket keeps only a new code (${portal ? "V2" : "V1"}, ${cookie || "removed"})`, async () => {
      const storage = memoryStorage();
      const doc = openDocument({
        storage,
        promoCookie: "WINTER",
        preview: () => Response.json(ordinary())
      });
      addMixedBasket(doc);
      await doc.openCheckout({ portal });
      if (portal)
        doc.answers.push({
          status: 200,
          body: { idempotencyKey: "v2." + "p".repeat(43) }
        });
      const reply = Promise.withResolvers();
      doc.answers.push({ status: 200, body: reply.promise });
      const submitting = doc.submit();
      await setImmediate();
      assert.equal(doc.requests.at(-1).promocode, "WINTER");
      storage.setItem("cart", "{}");
      doc.changeCookie(cookie);
      reply.resolve({ ok: true, receipt });
      await submitting;
      assert.deepEqual(doc.cart.orderItems, []);
      const expected = cookie === "FRESH" ? cookie : "";
      assert.equal(doc.cookie(), expected);
      assert.equal(doc.cart.promo.input, expected);
      assert.equal(pendingOrder(), null);
    });
  }

  test(`a delayed acceptance keeps a different basket and code from another tab (${portal ? "V2" : "V1"})`, async () => {
    const storage = memoryStorage();
    const doc = openDocument({
      storage,
      preview: () => Response.json(ordinary())
    });
    addMixedBasket(doc);
    await doc.openCheckout({ portal });
    if (portal)
      doc.answers.push({
        status: 200,
        body: { idempotencyKey: "v2." + "p".repeat(43) }
      });
    const reply = Promise.withResolvers();
    doc.answers.push({ status: 200, body: reply.promise });
    const submitting = doc.submit();
    await setImmediate();
    assert.equal(doc.requests.at(-1).items.length, 2);
    const changed = { "202-coco": { ...coal, quantity: 3 } };
    storage.setItem("cart", JSON.stringify(changed));
    doc.changeCookie("WINTER");
    await doc.cart.refetchProductsInTheCart();
    reply.resolve({ ok: true, receipt });
    await submitting;
    assert.deepEqual(JSON.parse(storage.getItem("cart")), changed);
    assert.deepEqual(doc.cart.orderItems, [
      { compositeId: "202-coco", quantity: 3 }
    ]);
    assert.equal(doc.cookie(), "WINTER");
    assert.equal(doc.modal.data.completed.basketChanged, true);
    assert.equal(doc.events("purchase").length, 1);
    assert.equal(pendingOrder(), null);
  });

  for (const change of ["unchanged", "edited", "replaced"]) {
    test(`a delayed stock refusal removes all missing lines only from the submitted selection (${portal ? "V2" : "V1"}, ${change})`, async () => {
      const bowl = product("303-bowl", "Bowl", "accessory", 150, 0, 5);
      const hose = product("404-hose", "Hose", "accessory", 80, 0, 5);
      const products = [...structuredClone(catalog), bowl, hose];
      const doc = openDocument({ products });
      addMixedBasket(doc);
      doc.cart.addProductToCart(bowl);
      doc.cart.addProductToCart(hose);
      await doc.openCheckout({ portal });
      if (portal)
        doc.answers.push({
          status: 200,
          body: {
            idempotencyKey: "v2." + "p".repeat(43),
            expiresAt: Date.now() + 60000
          }
        });
      const reply = Promise.withResolvers();
      doc.answers.push({ status: 409, body: reply.promise });
      const original = doc.cart.orderItems;
      const submitting = doc.submit();
      await setImmediate();
      assert.equal(doc.requests.at(-1).version, portal ? 2 : undefined);
      assert.deepEqual(doc.requests.at(-1).items, original);
      if (change === "edited")
        doc.cart.incrementNumberOfProductInCart("303-bowl");
      if (change === "replaced") {
        doc.cart.removeProductFromCart("404-hose");
        doc.cart.addProductToCart({
          ...hose,
          attributes: { ...hose.attributes, name: "New hose" }
        });
        assert.deepEqual(doc.cart.orderItems, original);
      }
      const current = doc.cart.orderItems;
      products.splice(2);
      products[0].attributes.numberOf = 1;
      reply.resolve({
        error: "OUT_OF_STOCK",
        items: [
          { compositeId: "101-blend", available: 1 },
          { compositeId: "303-bowl", available: 0, missing: true },
          { compositeId: "404-hose", available: 0, missing: true }
        ]
      });
      await submitting;
      const retained = [
        { compositeId: "202-coco", quantity: 1 },
        { compositeId: "101-blend", quantity: 2 }
      ];
      assert.deepEqual(
        doc.cart.orderItems,
        change === "unchanged" ? retained : current
      );
      assert.equal(
        doc.cart.missingItems.length,
        change === "unchanged" ? 0 : 2
      );
      assert.equal(doc.toasts.at(-1), `${tobacco.attributes.name}, Bowl, Hose`);
      assert.equal(pendingOrder(), null);
      assert.deepEqual(doc.events("purchase"), []);
    });
  }
}

async function quotedTimeout(storage) {
  const doc = await checkoutWithBasket({
    storage,
    promoCookie: "WINTER",
    preview: () => Response.json(offer())
  });
  doc.answers.push(timedOut);
  await doc.submit();
  assert.equal(doc.requests[0].promoQuoteId, offer().quoteId);
  return doc;
}

const checkingBranch = {
  mapCheck: { ref: "branch-22", status: "checking" },
  warehouses: "Map branch 22"
};

for (const [reason, reply] of [
  ["not found", missingOrder],
  ["unavailable", timedOut],
  ["interrupted", new TypeError("Failed to fetch")]
]) {
  test(`a guest can explicitly retry the same order after a temporary map lookup (${reason})`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const doc = await checkoutWithBasket();
    doc.answers.push(timedOut, reply);
    await doc.submit();
    const original = pendingOrder();
    t.mock.timers.tick(10_000);
    await doc.submit(checkingBranch);
    assert.equal(doc.requests.length, 2);
    assert.deepEqual(doc.requests[1], {
      ...doc.requests[0],
      warehouses: checkingBranch.warehouses,
      replayOnly: true
    });
    const afterLookup = pendingOrder();
    assert.deepEqual(doc.events("purchase"), []);

    doc.answers.push({ status: 200, body: { ok: true, receipt } });
    await doc.submit({ warehouses: "Branch 22" });
    assert.deepEqual(doc.requests[2], {
      ...doc.requests[0],
      warehouses: "Branch 22"
    });
    assert.deepEqual(afterLookup, original);
    assert.equal(doc.events("purchase").length, 1);
    assert.equal(pendingOrder(), null);
  });
}

test("a temporary map lookup reports a prior sale at a different address and leaves the cart intact", async () => {
  const doc = await checkoutWithBasket();
  const items = doc.cart.orderItems;
  doc.answers.push(timedOut, {
    status: 409,
    body: { error: "IDEMPOTENCY_CONFLICT", orderId: 74 }
  });
  await doc.submit();
  await doc.submit(checkingBranch);
  assert.equal(doc.requests.length, 2);
  assert.equal(doc.requests[1].idempotencyKey, doc.requests[0].idempotencyKey);
  assert.equal(doc.requests[1].replayOnly, true);
  assert.equal(doc.toasts.at(-1), "CheckOut.alreadyAccepted");
  assert.deepEqual(doc.cart.orderItems, items);
  assert.deepEqual(doc.events("purchase"), []);
  assert.equal(pendingOrder(), null);
});

test("a temporary map lookup preserves the original reservation window even while awaiting the response", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const doc = await quotedTimeout();
  const original = pendingOrder();
  const lookup = Promise.withResolvers();
  doc.answers.push({ status: 409, body: lookup.promise }, missingOrder);
  t.mock.timers.tick(120_000);
  const checking = doc.submit(checkingBranch);
  await setImmediate();
  const inFlight = pendingOrder();
  t.mock.timers.tick(1);
  lookup.resolve(missingOrder.body);
  await checking;
  assert.deepEqual(inFlight, original);
  assert.deepEqual(pendingOrder(), original);
  await doc.submit(checkingBranch);
  assert.equal(pendingOrder(), null);
  assert.equal(doc.requests.length, 3);
  for (const request of doc.requests.slice(1)) {
    assert.equal(request.replayOnly, true);
    assert.equal(request.idempotencyKey, original.key);
    assert.equal(request.promoQuoteId, original.identity.promoQuoteId);
  }
});

for (const reason of [
  "quantity",
  "code",
  "stock",
  "prior refusal",
  "rate",
  "pause"
]) {
  test(`map verification preserves a separate lookup requirement (${reason})`, async () => {
    const products = structuredClone(catalog);
    const doc = await checkoutWithBasket({ products });
    doc.answers.push(timedOut);
    await doc.submit();
    const original = pendingOrder();
    if (reason === "quantity")
      doc.cart.decrementNumberOfProductInCart("101-blend");
    if (reason === "code") doc.cart.promo.edit("UNCONFIRMED");
    if (reason === "stock") {
      products[0].attributes.numberOf = 0;
      await doc.cart.refetchProductsInTheCart();
    }
    if (reason === "prior refusal") {
      doc.answers.push(
        { status: 409, body: { error: "OUT_OF_STOCK" } },
        missingOrder
      );
      await doc.submit();
    }
    const reply =
      reason === "rate"
        ? { status: 429, body: { error: "RATE_LIMITED" } }
        : reason === "pause"
          ? { status: 503, body: { error: "ORDERS_PAUSED" } }
          : missingOrder;
    doc.answers.push(reply, missingOrder);
    await doc.submit(checkingBranch);
    assert.equal(doc.requests.at(-1).replayOnly, true);
    assert.deepEqual(pendingOrder(), { ...original, replayOnly: true });
    if (reason === "quantity")
      doc.cart.incrementNumberOfProductInCart("101-blend");
    if (reason === "code") doc.cart.promo.edit("");
    if (reason === "stock") {
      products[0].attributes.numberOf = 3;
      await doc.cart.refetchProductsInTheCart();
    }
    await doc.submit();
    assert.deepEqual(doc.requests.at(-1), {
      ...doc.requests[0],
      replayOnly: true
    });
  });
}

function delayedOrder(refusal, status) {
  const { placeOrder } = load(resolve(src, "lib/placeOrder.ts"));
  let first;
  let committed;
  let slots = 0;
  const calls = [];
  const deps = {
    rateLimit: () => {
      slots++;
      return { allowed: true, release: () => slots-- };
    },
    graphql: async (query, variables) => {
      const op = query.definitions[0].name.value;
      calls.push(op);
      if (op === "GetOrderByKey")
        return { data: { orders: { data: committed ? [committed] : [] } } };
      if (op === "GetOrderProducts" && (!first || refusal !== "MISSING"))
        return { data: { products: { data: catalog } } };
      if (!first) {
        first = variables.data;
        throw new Error("Timed out during reservation");
      }
      committed = {
        id: "74",
        attributes: {
          ...first,
          createdAt: first.publishedAt,
          notifiedAt: first.publishedAt,
          stockReserved: true,
          status,
          order: [
            {
              ...tobacco.attributes,
              price: 123.45,
              quantity: 2,
              discount: 0,
              promoPricing: { status: "cost", packingKop: 2000 }
            },
            {
              ...coal.attributes,
              quantity: 1,
              promoPricing: { status: "fallback", packingKop: 0 }
            }
          ]
        }
      };
      if (op === "GetOrderProducts")
        return { data: { products: { data: [] } } };
      const details = {
        code: refusal,
        items: [{ compositeId: "101-blend", missing: true }]
      };
      return { errors: [{ extensions: { error: { details } } }] };
    }
  };
  return {
    place: (input) => placeOrder(input, deps),
    slots: () => slots,
    calls
  };
}

for (const refusal of [
  "PROMOCODE_CHANGED",
  "PROMOCODE_INVALID",
  "OUT_OF_STOCK",
  "MISSING",
  "INVALID_ORDER"
]) {
  test(`a refused retry recovers the original receipt without another reservation (${refusal})`, async () => {
    const cms = delayedOrder(refusal);
    const doc = await checkoutWithBasket({
      promoCookie: "WINTER",
      preview: () => Response.json(offer()),
      place: cms.place
    });
    await doc.submit();
    assert.equal(doc.toasts.at(-1), "CheckOut.maybeAccepted");
    await doc.submit();
    const [original] = doc.requests;
    assert.deepEqual(doc.requests, [
      original,
      original,
      { ...original, replayOnly: true }
    ]);
    assert.equal(
      cms.calls.filter((op) => op === "CreateOrder").length,
      refusal === "MISSING" ? 1 : 2
    );
    assert.equal(cms.calls.at(-1), "GetOrderByKey");
    assert.equal(cms.slots(), 0);
    assert.deepEqual(
      doc
        .events("purchase")
        .map(({ transaction_id, value }) => [transaction_id, value]),
      [["74", 366.9]]
    );
    assert.equal(doc.modal.opened.at(-1), "completed");
    assert.equal(pendingOrder(), null);
  });
}

test("a refused retry checks the prior status and changed contact before returning a receipt", async () => {
  for (const [status, expected] of [
    ["Skasovano", "previousCancelled"],
    ["Vikonano", "previousCompleted"],
    [undefined, "alreadyAccepted"]
  ]) {
    const doc = await checkoutWithBasket({
      place: delayedOrder("MISSING", status).place
    });
    await doc.submit();
    await doc.submit({ name: "Alex" });
    assert.equal(doc.requests[2]?.replayOnly, true);
    assert.equal(doc.toasts.at(-1), "CheckOut." + expected);
    assert.deepEqual(doc.events("purchase"), []);
    assert.equal(doc.cart.totalProductsQuantity, 3);
    assert.equal(pendingOrder(), null);
  }
});

test("a refused retry persists lookup-only before sending and keeps the original deadline through errors and reload", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const storage = memoryStorage();
  const doc = await quotedTimeout(storage);
  const original = pendingOrder();
  const session = window.sessionStorage;
  t.mock.timers.tick(110_000);
  const lookup = Promise.withResolvers();
  doc.answers.push(
    {
      status: 409,
      body: {
        error: "OUT_OF_STOCK",
        items: [{ compositeId: "101-blend", missing: true }]
      }
    },
    { status: 502, body: lookup.promise }
  );
  const attempt = doc.submit();
  await setImmediate();
  assert.deepEqual(pendingOrder(), { ...original, replayOnly: true });
  lookup.resolve({ error: "UPSTREAM_ERROR" });
  await attempt;
  assert.equal(doc.cart.totalProductsQuantity, 3);
  assert.equal(doc.cookie(), "WINTER");
  assert.equal(doc.toasts.at(-1), "CheckOut.maybeAccepted");
  const reloaded = openDocument({
    storage,
    promoCookie: "WINTER",
    preview: () => Response.json(offer())
  });
  window.sessionStorage = session;
  await reloaded.openCheckout();
  reloaded.answers.push(missingOrder, timedOut, missingOrder);
  t.mock.timers.tick(10_000);
  await reloaded.submit();
  assert.equal(pendingOrder().key, original.key);
  t.mock.timers.tick(1);
  await reloaded.submit();
  assert.equal(pendingOrder().key, original.key);
  await reloaded.submit();
  assert.equal(pendingOrder(), null);
  assert.equal(reloaded.toasts.at(-1), "CheckOut.previousFailed");
  assert.equal(reloaded.requests.length, 3);
  assert.ok(reloaded.requests.every(({ replayOnly }) => replayOnly));
});

test("an early lookup miss after a refused retry allows a late commit to be recovered", async () => {
  const doc = await quotedTimeout();
  doc.answers.push(
    { status: 409, body: { error: "PROMOCODE_CHANGED" } },
    missingOrder
  );
  await doc.submit();
  assert.equal(doc.toasts.at(-1), "CheckOut.maybeAccepted");
  assert.ok(doc.toastIds[0]);
  assert.equal(doc.toastIds[0], doc.toastIds[1]);
  assert.equal(doc.cart.promo.changed, false);
  assert.equal(pendingOrder().replayOnly, true);
  doc.answers.push({ status: 200, body: { ok: true, receipt } });
  await doc.submit();
  assert.deepEqual(doc.requests[3], { ...doc.requests[0], replayOnly: true });
  assert.equal(doc.events("purchase").length, 1);
  assert.equal(pendingOrder(), null);
});

for (const [status, error] of [
  [429, "RATE_LIMITED"],
  [429, "ORDER_LIMIT"],
  [503, "ORDERS_PAUSED"]
]) {
  test(`a known refusal allows edits after a first attempt but preserves earlier uncertainty (${error})`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
    const refusal = { status, body: { error, retryAfterSeconds: 60 } };
    const doc = await checkoutWithBasket({
      promoCookie: "WINTER",
      preview: () => Response.json(offer())
    });
    doc.answers.push(refusal, timedOut);
    await doc.submit();
    doc.cart.promo.edit("");
    await doc.submit();
    assert.equal(doc.requests[1].replayOnly, undefined);
    assert.equal(doc.requests[1].promocode, undefined);
    assert.equal(
      doc.requests[1].idempotencyKey,
      doc.requests[0].idempotencyKey
    );
    const original = pendingOrder();
    t.mock.timers.tick(90_000);
    doc.answers.push(refusal);
    await doc.submit();
    assert.equal(pendingOrder().startedAt, original.startedAt);
    doc.cart.decrementNumberOfProductInCart("101-blend");
    doc.answers.push(missingOrder);
    await doc.submit();
    assert.deepEqual(doc.requests.at(-1), {
      ...doc.requests[1],
      replayOnly: true
    });
    assert.equal(pendingOrder().key, original.key);
  });
}

test("a lookup miss after removing the code keeps the original order until its receipt arrives", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const doc = await quotedTimeout();
  const original = doc.requests[0];
  t.mock.timers.tick(3000);
  doc.cart.promo.edit("");
  assert.equal(doc.cart.amountWithDiscount, 640);
  doc.answers.push(missingOrder);
  await doc.submit();
  assert.deepEqual(doc.requests[1], { ...original, replayOnly: true });
  assert.equal(doc.toasts.at(-1), "CheckOut.maybeAccepted");
  assert.equal(pendingOrder().key, original.idempotencyKey);
  assert.equal(doc.events("purchase").length, 0);
  const sold = {
    ...receipt,
    value: 366.9,
    items: [{ ...receipt.items[0], price: 123.45 }, receipt.items[1]]
  };
  t.mock.timers.tick(15_000);
  doc.answers.push({ status: 200, body: { ok: true, receipt: sold } });
  await doc.submit();
  assert.deepEqual(doc.requests[2], doc.requests[1]);
  assert.deepEqual(
    doc.events("purchase").map(({ value }) => value),
    [366.9]
  );
  assert.equal(pendingOrder(), null);
  assert.equal(doc.modal.opened.at(-1), "completed");
  assert.match(doc.confirmation(), /№74.*366,90/);
  assert.deepEqual(doc.cart.selectedProducts, {});
});

for (const [locale, withCode] of [
  ["uk", false],
  ["ru", true]
]) {
  test(`a recovered order shows the accepted amount with packing only once (${locale})`, async () => {
    const products = [
      product("101-blend", "Atlas", "coal", 198, 0, 20),
      product("202-coco", "Birch", "coal", 140, 0, 5)
    ];
    const quote = offer();
    Object.assign(quote.lines[1], { unitKop: 14000, totalKop: 14000 });
    Object.assign(quote, {
      goodsKop: 38690,
      regularKop: 53600,
      totalKop: 40690
    });
    const doc = await checkoutWithBasket({
      products,
      locale,
      promoCookie: withCode ? "WINTER" : "",
      preview: () => Response.json(quote)
    });
    assert.equal(doc.cart.amountWithDiscount, withCode ? 406.9 : 536);
    doc.answers.push(timedOut);
    await doc.submit();
    doc.cart.promo.edit(withCode ? "" : "WINTER");
    if (!withCode) doc.cart.promo.apply();
    await setImmediate();
    assert.equal(doc.cart.amountWithDiscount, withCode ? 536 : 406.9);
    const sold = {
      ...receipt,
      value: withCode ? 406.9 : 536,
      ...(withCode && { packing: 20 }),
      items: [
        { ...receipt.items[0], price: withCode ? 123.45 : 198 },
        { ...receipt.items[1], price: 140 }
      ]
    };
    doc.answers.push({ status: 200, body: { ok: true, receipt: sold } });
    await doc.submit();
    assert.equal(doc.requests.at(-1).replayOnly, true);
    assert.match(doc.confirmation(), withCode ? /№74.*406,90/ : /№74.*536/);
    assert.doesNotMatch(doc.confirmation(), withCode ? /536|426,90/ : /406,90/);
    assert.equal(doc.cart.totalProductsQuantity, 0);
    assert.equal(doc.cookie(), "");
  });
}

test("a matching basket in a different order clears without inventing a missing or invalid receipt", async () => {
  for (const invalid of [
    undefined,
    { ...receipt, items: [] },
    { ...receipt, transaction_id: "unknown" },
    { ...receipt, currency: "USD" }
  ]) {
    const doc = await quotedTimeout();
    doc.cart.promo.edit("");
    doc.cart.removeProductFromCart("101-blend");
    doc.buy(tobacco.attributes);
    doc.cart.incrementNumberOfProductInCart("101-blend");
    assert.notDeepEqual(doc.cart.orderItems, doc.requests[0].items);
    doc.answers.push({ status: 200, body: { ok: true, receipt: invalid } });
    await doc.submit();
    assert.equal(doc.cart.totalProductsQuantity, 0);
    assert.ok(
      doc
        .confirmation()
        .includes(
          appRequire("./messages/checkout-read.json").uk.previousOrderAccepted
        )
    );
    assert.doesNotMatch(doc.confirmation(), /№|640|366|unknown/);
  }
});

test("a delayed acceptance keeps a new basket and promo edits made while checking", async () => {
  const doc = await quotedTimeout();
  const response = Promise.withResolvers();
  doc.answers.push({ status: 200, body: response.promise });
  const submit = doc.submit();
  await setImmediate();
  doc.cart.decrementNumberOfProductInCart("101-blend");
  doc.cart.promo.edit("SPRING");
  response.resolve({ ok: true, receipt });
  await submit;
  assert.equal(doc.cart.promo.input, "SPRING");
  assert.equal(doc.cart.totalProductsQuantity, 2);
  assert.match(doc.confirmation(), /№74.*640/);
  assert.ok(
    doc
      .confirmation()
      .includes(
        appRequire("./messages/checkout-read.json").uk.previousBasketAccepted
      )
  );
});

test("a code edited during a successful request survives clearing the purchased items", async () => {
  const doc = await quotedTimeout();
  const response = Promise.withResolvers();
  doc.answers.push({ status: 200, body: response.promise });
  const submit = doc.submit();
  await setImmediate();
  doc.cart.promo.edit("SPRING");
  response.resolve({ ok: true, receipt });
  await submit;
  assert.equal(doc.cart.totalProductsQuantity, 0);
  assert.equal(doc.cart.promo.input, "SPRING");
});

test("a lookup miss after reload releases a never-created order only after the last possible write and a fresh check", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const storage = memoryStorage();
  const doc = await quotedTimeout(storage);
  const original = doc.requests[0];
  t.mock.timers.tick(110_000);
  doc.answers.push(timedOut);
  await doc.submit();
  assert.deepEqual(doc.requests[1], original);
  doc.cart.promo.edit("");
  t.mock.timers.tick(15_000);
  doc.answers.push(missingOrder);
  await doc.submit();
  assert.equal(doc.toasts.at(-1), "CheckOut.maybeAccepted");
  const session = window.sessionStorage;
  const reloaded = openDocument({ storage });
  window.sessionStorage = session;
  await reloaded.openCheckout();
  t.mock.timers.tick(105_000);
  const delayed = Promise.withResolvers();
  reloaded.answers.push({ status: 409, body: delayed.promise }, missingOrder);
  const check = reloaded.submit();
  await setImmediate();
  t.mock.timers.tick(1);
  delayed.resolve(missingOrder.body);
  await check;
  assert.equal(reloaded.toasts.at(-1), "CheckOut.maybeAccepted");
  assert.equal(pendingOrder().key, original.idempotencyKey);
  await reloaded.submit();
  assert.deepEqual(reloaded.requests, [
    { ...original, replayOnly: true },
    { ...original, replayOnly: true }
  ]);
  assert.equal(reloaded.toasts.at(-1), "CheckOut.previousFailed");
  assert.equal(pendingOrder(), null);
  reloaded.answers.push({ status: 200, body: { ok: true } });
  await reloaded.submit();
  const next = reloaded.requests[2];
  assert.notEqual(next.idempotencyKey, original.idempotencyKey);
  assert.equal(next.replayOnly, undefined);
  assert.equal(next.promocode, undefined);
  assert.equal(next.promoQuoteId, undefined);
});

test("a legacy key-only entry stays lookup-only with a frozen basket across reload until a definitive failure", async () => {
  const storage = memoryStorage();
  const doc = await checkoutWithBasket({ storage });
  const session = window.sessionStorage;
  const key = "old-key-only";
  session.setItem("pendingOrderKey", JSON.stringify({ key }));
  doc.answers.push(missingOrder, missingOrder);
  await doc.submit({ mapCheck: checkingBranch.mapCheck });
  assert.equal(pendingOrder().replayOnly, true);
  await doc.submit();
  const first = doc.requests[0];
  assert.deepEqual(doc.requests[1], first);
  assert.equal(first.idempotencyKey, key);
  assert.equal(first.replayOnly, true);
  assert.equal(doc.toasts.at(-1), "CheckOut.maybeAccepted");
  const reloaded = openDocument({ storage });
  window.sessionStorage = session;
  await reloaded.openCheckout();
  reloaded.answers.push(missingOrder, {
    status: 409,
    body: { error: "ORDER_FAILED" }
  });
  await reloaded.submit();
  assert.deepEqual(reloaded.requests[0], first);
  reloaded.cart.decrementNumberOfProductInCart("101-blend");
  await reloaded.submit();
  assert.deepEqual(reloaded.requests[1], first);
  assert.equal(reloaded.toasts.at(-1), "CheckOut.previousFailed");
  assert.equal(pendingOrder(), null);
});

test("quoted checkout waits for a current preview even on keyboard submit or a failed read", async () => {
  let answer;
  const doc = openDocument({
    promoCookie: "WINTER",
    preview: () =>
      new Promise((resolve) => {
        answer = resolve;
      })
  });
  addMixedBasket(doc);
  await doc.openCheckout();
  assert.equal(doc.events("begin_checkout").length, 0);
  await doc.submit();
  assert.equal(doc.requests.length, 0);
  answer(Response.json({ error: "UPSTREAM_ERROR" }, { status: 502 }));
  await setImmediate();
  await doc.submit();
  assert.equal(doc.requests.length, 0);
  doc.cart.promo.edit("");
  doc.answers.push({ status: 200, body: { ok: true } });
  await doc.submit();
  assert.equal(doc.requests.length, 1);
  assert.equal(doc.requests[0].promocode, undefined);
  assert.equal(doc.requests[0].promoQuoteId, undefined);
});

test("a different basket remains intact after checking an accepted pending attempt", async () => {
  const doc = openDocument({
    promoCookie: "WINTER",
    preview: () => Response.json(offer())
  });
  addMixedBasket(doc);
  await doc.openCheckout();
  doc.answers.push(new TypeError("Failed to fetch"));
  await doc.submit();
  doc.cart.promo.edit("");
  doc.cart.decrementNumberOfProductInCart("101-blend");
  doc.answers.push({ status: 200, body: { ok: true, receipt } });
  await doc.submit();
  assert.equal(doc.requests[1].replayOnly, true);
  assert.equal(doc.cart.selectedProducts["101-blend"]?.quantity, 1);
  assert.equal(doc.cart.selectedProducts["202-coco"]?.quantity, 1);
  assert.equal(window.sessionStorage.getItem("pendingOrderKey"), null);
  assert.equal(doc.events("purchase").length, 1);
  assert.match(doc.confirmation(), /№74.*640/);
  assert.ok(
    doc
      .confirmation()
      .includes(
        appRequire("./messages/checkout-read.json").uk.previousBasketAccepted
      )
  );
});

test("a changed basket during a delayed stock check cannot consume the previous confirmation", async () => {
  const doc = openDocument({
    promoCookie: "WINTER",
    preview: () => Response.json(offer())
  });
  addMixedBasket(doc);
  await doc.openCheckout();
  doc.cart.refreshedWithin = () => false;
  const submit = doc.submit();
  doc.cart.promo.edit("");
  await submit;
  assert.equal(doc.requests.length, 0);
  assert.equal(window.sessionStorage.getItem("pendingOrderKey"), null);
});

const ordinary = (discount = 12) => ({
  mode: "percent",
  promocode: {
    name: "WINTER",
    discount,
    minAmount: 100,
    numberOfUses: 1,
    dateStart: "2020-01-01",
    dateEnd: "2099-01-01",
    categories: { data: [{ attributes: { name: "coal" } }] }
  }
});

test("an expired cookie on submit asks for a choice without reapplying the code or placing an ordinary order", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  let checks = 0;
  const doc = openDocument({
    promoCookie: "WINTER",
    preview: () => {
      checks++;
      return Response.json(ordinary());
    }
  });
  addMixedBasket(doc);
  await doc.openCheckout();
  assert.equal(doc.cart.amountWithDiscount, 628);
  t.mock.timers.tick(3_601_000);
  doc.expireCookie();
  await doc.submit();
  assert.equal(doc.requests.length, 0);
  assert.equal(window.sessionStorage.getItem("pendingOrderKey"), null);
  assert.equal(checks, 1);
  assert.equal(doc.cart.promo.input, "WINTER");
  assert.equal(doc.cart.promo.blocked, true);
  assert.equal(doc.cart.promo.error, null);
  assert.deepEqual(doc.toasts, [
    appRequire("./messages/checkout-read.json").uk.applyOrRemove
  ]);
  doc.cart.promo.edit("");
  doc.answers.push({ status: 200, body: { ok: true } });
  await doc.submit();
  assert.equal(doc.requests.length, 1);
  assert.equal(doc.requests[0].promocode, undefined);
});

async function checkoutAfterIdle(t, quote, changes) {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const products = structuredClone(catalog);
  let checks = 0;
  const doc = openDocument({
    products,
    promoCookie: quote ? "WINTER" : "",
    preview: () => {
      checks++;
      return Response.json(quote);
    }
  });
  addMixedBasket(doc);
  await doc.openCheckout();
  Object.assign(products[1].attributes, changes);
  t.mock.timers.tick(310_000);
  doc.answers.push({ status: 200, body: { ok: true } });
  await doc.submit();
  return { doc, checks };
}

for (const [quote, total] of [
  [null, 640],
  [ordinary(), 628],
  [offer(), 366.9]
]) {
  const mode = quote?.mode ?? "no code";
  test(`a stale stock refresh from five to four still accepts one unit on the first click (${mode})`, async (t) => {
    const { doc, checks } = await checkoutAfterIdle(t, quote, { numberOf: 4 });
    assert.equal(doc.events("begin_checkout")[0].value, total);
    assert.equal(checks, quote ? 2 : 0);
    assert.equal(doc.requests.length, 1);
    assert.equal(doc.requests[0].promocode, quote ? "WINTER" : undefined);
    assert.equal(doc.requests[0].promoQuoteId, quote?.quoteId);
    assert.deepEqual(doc.toasts, []);
  });

  test(`a stale stock refresh still blocks insufficient stock (${mode})`, async (t) => {
    const { doc } = await checkoutAfterIdle(t, quote, { numberOf: 0 });
    assert.equal(doc.cart.hasUnavailableItems, true);
    assert.equal(doc.requests.length, 0);
    assert.equal(window.sessionStorage.getItem("pendingOrderKey"), null);
  });
}

test("a stale stock refresh still requires confirmation when the price changes", async (t) => {
  const { doc } = await checkoutAfterIdle(t, null, { numberOf: 4, price: 110 });
  assert.equal(doc.cart.amountWithDiscount, 650);
  assert.equal(doc.requests.length, 0);
  assert.equal(window.sessionStorage.getItem("pendingOrderKey"), null);
  await doc.submit();
  assert.equal(doc.requests.length, 1);
});

async function staleCheckout(initial) {
  const second = Promise.withResolvers();
  let checks = 0;
  const doc = openDocument({
    promoCookie: "WINTER",
    preview: () => {
      checks++;
      return checks === 1 ? Response.json(initial) : second.promise;
    }
  });
  addMixedBasket(doc);
  await doc.openCheckout();
  doc.cart.refreshedWithin = () => false;
  doc.answers.push({ status: 200, body: { ok: true } });
  const submit = doc.submit();
  await setImmediate();
  assert.equal(checks, 2);
  assert.equal(doc.requests.length, 0);
  return { doc, submit, second };
}

test("a stale stock refresh waits for the matching unchanged percentage or cost check and submits once", async () => {
  for (const initial of [ordinary(), offer()]) {
    const { doc, submit, second } = await staleCheckout(initial);
    second.resolve(Response.json(initial));
    await submit;
    assert.equal(doc.requests.length, 1);
    assert.equal(doc.requests[0].promocode, "WINTER");
    assert.equal(doc.requests[0].promoQuoteId, initial.quoteId);
    assert.deepEqual(doc.toasts, []);
  }
});

test("the checkout route supplies its own form and retry notices for both locales", async () => {
  for (const locale of ["uk", "ru"]) {
    const doc = await checkoutWithBasket({ locale });
    const notices = appRequire(`./messages/${locale}.json`).CheckoutReview;
    assert.ok(notices.invalidContact && notices.rateLimited);
    doc.answers.push(
      { status: 400, body: { error: "INVALID_ORDER", fields: ["phone"] } },
      { status: 429, body: { error: "RATE_LIMITED" } }
    );
    await doc.submit();
    await doc.submit();
    assert.deepEqual(doc.toasts, [notices.invalidContact, notices.rateLimited]);
  }
});

test("a stale stock refresh cannot accept changed terms, an error or a superseding check", async () => {
  for (const [before, after, mutate] of [
    [ordinary(), ordinary(10)],
    [
      ordinary(),
      { ...ordinary(), promocode: { ...ordinary().promocode, minAmount: 200 } }
    ],
    [ordinary(), offer()],
    [offer(), ordinary()],
    [offer(), offer("b".repeat(64))],
    [ordinary(), null],
    [
      ordinary(),
      ordinary(),
      ({ cart }) => {
        cart.promo.edit("SECOND");
        cart.promo.edit("WINTER");
        cart.promo.apply();
      }
    ],
    [
      offer(),
      offer(),
      ({ cart }) => {
        cart.incrementNumberOfProductInCart("101-blend");
        cart.decrementNumberOfProductInCart("101-blend");
      }
    ]
  ]) {
    const { doc, submit, second } = await staleCheckout(before);
    mutate?.(doc);
    second.resolve(
      after
        ? Response.json(after)
        : Response.json({ error: "UPSTREAM_ERROR" }, { status: 502 })
    );
    await submit;
    assert.equal(doc.requests.length, 0);
    assert.equal(window.sessionStorage.getItem("pendingOrderKey"), null);
    assert.equal(doc.cart.totalProductsQuantity, 3);
  }
});

test("a stale stock refresh stops waiting for a stalled check and ignores its late success", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { doc, submit, second } = await staleCheckout(offer());
  t.mock.timers.tick(10000);
  await submit;
  second.resolve(Response.json(offer()));
  await setImmediate();
  assert.equal(doc.requests.length, 0);
  assert.equal(doc.cart.promo.blocked, true);
  assert.equal(doc.cart.promo.checking, false);
  assert.equal(doc.cart.promo.error, "UNAVAILABLE");
  assert.equal(
    doc.toasts.at(-1),
    appRequire("./messages/checkout-read.json").uk.promocode
  );
  assert.equal(window.sessionStorage.getItem("pendingOrderKey"), null);
});

test("confirmed customer lines use actual UAH once without sending private terms or approximating unknown packing", () => {
  const events = [];
  const { trackCheckoutEntry } = createLoader({
    "@/lib/storefrontAnalytics": {
      trackCommerceEvent: (type, fields) => events.push({ type, fields })
    }
  })(resolve(src, "lib/cartAnalytics.ts"));
  const cart = {
    selectedProducts: { "202-coco": { quantity: 2 } },
    cart: [coal],
    personal: { active: true, blocked: true, quote: null }
  };
  trackCheckoutEntry(cart, "direct");
  assert.equal(events.length, 0);
  cart.personal.quote = {
    lines: [
      {
        compositeId: "202-coco",
        unitKop: 9005,
        lineKop: 18010,
        quantity: 2,
        benefitLabel: "personal"
      }
    ],
    totalKop: null,
    quoteId: "secret"
  };
  trackCheckoutEntry(cart, "direct");
  assert.equal(events.length, 0);
  cart.personal.blocked = false;
  cart.personal.quote.totalKop = 20010;
  trackCheckoutEntry(cart, "direct");
  assert.equal(events[0].fields.value, 200.1);
  assert.equal(events[0].fields.items[0].price, 90.05);
  assert.doesNotMatch(
    JSON.stringify(events[0]),
    /secret|benefit|personal|quote/
  );
});
