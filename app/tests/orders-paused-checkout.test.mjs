import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(readFileSync(resolve(src, `../messages/${locale}.json`), "utf8"))
  ])
);

let formik;
let toasts;
let cart;
let modal;
let savedCode;
const formikStub = {
  useFormik: (options) => {
    formik = { ...options, resets: 0, handleSubmit: () => {} };
    formik.resetForm = () => {
      formik.resets += 1;
    };
    return formik;
  }
};
const helpers = {};
const load = createLoader({
  "@/componets/atoms": {
    Typography: ({ text }) => React.createElement("h1", null, text)
  },
  "@/componets/organisms": {
    ContactForm: () => null,
    OrderAmountSkeleton: () => null
  },
  "@/hooks": { useStores: () => ({ cart, modal }) },
  "@/utils/helpers": helpers,
  "@/utils/variables": {
    modalNames: { ModalCompletionOrder: "completed" },
    cookiesKeys: { promocode: "promocode" }
  },
  "cookies-next": { deleteCookie: () => {}, getCookie: () => savedCode },
  formik: formikStub,
  "mobx-react-lite": { observer: (component) => component },
  "next-intl": {
    useLocale: () => "uk",
    useTranslations: () => (key) => key
  },
  "next/dynamic": () => () => null,
  "react-hot-toast": {
    toast: { error: (message, options) => toasts.push({ message, options }) }
  }
});
Object.assign(
  helpers,
  load(resolve(src, "utils/helpers/pendingOrder.ts")),
  load(resolve(src, "utils/helpers/shouldKeepIdempotencyKey.ts")),
  { getLocale: ({ locale }) => locale }
);
const { CheckoutPage } = load(resolve(src, "componets/pages/CheckoutPage.tsx"));

const values = {
  name: "Ivan",
  lastName: "Petrenko",
  city: "Kyiv",
  phone: "+380 67 123 45 67",
  warehouses: "Branch 1"
};

let storage;
let requests;
let answers;
beforeEach(() => {
  const stored = new Map();
  storage = {
    getItem: (key) => (stored.has(key) ? stored.get(key) : null),
    setItem: (key, value) => stored.set(key, String(value)),
    removeItem: (key) => stored.delete(key)
  };
  globalThis.window = { sessionStorage: storage, crypto: globalThis.crypto };
  requests = [];
  answers = [];
  savedCode = undefined;
  globalThis.fetch = async (url, init) => {
    requests.push({ url, body: JSON.parse(init.body) });
    const { status, body } = answers.shift();
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => body
    };
  };
  toasts = [];
  cart = {
    cleared: 0,
    orderItems: [{ compositeId: "10-bamboo", quantity: 2 }],
    promocode: null,
    hasUnavailableItems: false,
    unavailableItems: [],
    selectedProducts: {
      "10-bamboo": { quantity: 2, attributes: { compositeId: "10-bamboo" } }
    },
    refetchProductsInTheCart: async () => {},
    refreshedWithin: () => false,
    clearCart() {
      this.cleared += 1;
      this.selectedProducts = {};
    }
  };
  const { CartPromo } = load(resolve(src, "stores/cartPromo.ts"));
  cart.promo = new CartPromo(cart);
  modal = {
    opened: [],
    showSpinner: () => {},
    hideSpinner: () => {},
    openModal: (name) => modal.opened.push(name)
  };
});
afterEach(() => {
  delete globalThis.window;
  delete globalThis.fetch;
});

const render = (props) =>
  renderToStaticMarkup(React.createElement(CheckoutPage, props));

test("checkout waits for a remembered promo to be priced before sending an order", async () => {
  savedCode = "SPRING";
  render({});
  answers.push({ status: 200, body: {} });
  await formik.onSubmit(values);
  assert.equal(requests.length, 0);
  assert.equal(helpers.readPendingOrderKey(), null);
  assert.equal(cart.promo.input, "SPRING");
  assert.equal(cart.promo.blocked, true);
});

test("the checkout warns up front only while orders are paused", () => {
  assert.match(
    render({ ordersPaused: true }),
    /<p role="status"[^>]*>CheckOut\.ordersPaused<\/p>/
  );
  assert.doesNotMatch(render({ ordersPaused: false }), /ordersPaused/);
  assert.doesNotMatch(render({}), /ordersPaused|role="status"/);
});

test("a paused answer keeps the key, the cart and the form for a later retry", async () => {
  render({});
  answers.push({ status: 503, body: { error: "ORDERS_PAUSED" } });
  await formik.onSubmit(values);

  assert.deepEqual(
    toasts.map(({ message }) => message),
    ["CheckOut.ordersPaused"]
  );
  assert.ok(toasts[0].options.duration >= 10_000);
  assert.equal(cart.cleared, 0);
  assert.equal(Object.keys(cart.selectedProducts).length, 1);
  assert.deepEqual(modal.opened, []);
  assert.equal(formik.resets, 0);
  const key = requests[0].body.idempotencyKey;
  assert.equal(helpers.readPendingOrderKey(), key);

  answers.push({ status: 200, body: {} });
  await formik.onSubmit(values);
  assert.equal(requests[1].body.idempotencyKey, key);
  assert.equal(cart.cleared, 1);
  assert.deepEqual(modal.opened, ["completed"]);
  assert.equal(helpers.readPendingOrderKey(), null);
});

test("an order above the phone limit names the time and keeps the key, the cart and the form", async () => {
  render({});
  answers.push({
    status: 429,
    body: { error: "ORDER_LIMIT", retryAfterSeconds: 1500 }
  });
  await formik.onSubmit(values);
  assert.deepEqual(
    toasts.map(({ message }) => message),
    ["CheckOut.orderLimit"]
  );
  assert.ok(toasts[0].options.duration >= 10_000);
  assert.equal(cart.cleared, 0);
  assert.deepEqual(modal.opened, []);
  assert.equal(formik.resets, 0);
  const key = requests[0].body.idempotencyKey;
  assert.equal(helpers.readPendingOrderKey(), key);

  answers.push({ status: 200, body: {} });
  await formik.onSubmit(values);
  assert.equal(requests[1].body.idempotencyKey, key);
  assert.equal(cart.cleared, 1);
});

test("the paused message exists in every locale", () => {
  for (const locale of ["uk", "ru"]) {
    const text = messages[locale].CheckOut.ordersPaused;
    assert.equal(typeof text, "string", locale);
    assert.match(text, /15/, locale);
  }
});

test("the checkout sends the courier address instead of a branch", async () => {
  render({});
  answers.push({ status: 200, body: {} });
  await formik.onSubmit({
    ...values,
    deliveryType: "courier",
    street: "Khreshchatyk",
    house: "22",
    apartment: ""
  });
  const { body } = requests[0];
  assert.equal(body.deliveryType, "courier");
  assert.deepEqual(
    [body.street, body.house, body.apartment, body.warehouses],
    ["Khreshchatyk", "22", null, undefined]
  );
  assert.equal(formik.initialValues.deliveryType, "warehouse");
});

test("a cart refreshed moments ago goes straight to the order without another stock read", async () => {
  let reads = 0;
  cart.refetchProductsInTheCart = async () => {
    reads += 1;
  };
  render({});
  const mountReads = reads;
  cart.refreshedWithin = () => true;
  answers.push({ status: 200, body: {} });
  await formik.onSubmit(values);
  assert.equal(reads, mountReads);
  assert.equal(requests.length, 1);

  cart.refreshedWithin = () => false;
  answers.push({ status: 200, body: {} });
  await formik.onSubmit(values);
  assert.equal(reads, mountReads + 1);
});

test("the checkout and every message above it stay out of session recordings", async () => {
  assert.match(render({}), /^<section class="ph-no-capture /);
  const errors = [
    [503, { error: "ORDERS_PAUSED" }],
    [409, { error: "OUT_OF_STOCK", items: [{ name: "Blend" }] }],
    [400, { error: "PROMOCODE_INVALID" }],
    [400, { error: "INVALID_ORDER", fields: ["phone"] }],
    [429, { error: "ORDER_LIMIT", retryAfterSeconds: 1500 }],
    [429, { error: "RATE_LIMITED" }],
    [409, { error: "ORDER_CANCELLED" }],
    [409, { error: "ORDER_COMPLETED", orderId: 1842 }],
    [409, { error: "ORDER_ALREADY_ACCEPTED", orderId: 1842 }],
    [409, { error: "ORDER_FAILED" }],
    [409, { error: "IDEMPOTENCY_CONFLICT", orderId: 1842 }],
    [409, { error: "STOCK_BUSY" }],
    [500, {}]
  ];
  cart.setPromocode = () => {};
  for (const [status, body] of errors) {
    toasts = [];
    answers.push({ status, body });
    await formik.onSubmit(values);
    assert.deepEqual(
      toasts.map(({ options }) => options.className),
      ["ph-no-capture"],
      body.error
    );
  }
  toasts = [];
  globalThis.fetch = async () => {
    throw new Error("offline");
  };
  await formik.onSubmit(values);
  assert.equal(toasts[0].options.className, "ph-no-capture");
});

test("a stock check cannot submit a quantity that changed after confirmation", async () => {
  let finish;
  cart.refetchProductsInTheCart = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  render({});
  const pending = formik.onSubmit(values);
  cart.orderItems = [{ compositeId: "10-bamboo", quantity: 3 }];
  cart.selectedProducts["10-bamboo"].quantity = 3;
  finish(true);
  await pending;
  assert.equal(requests.length, 0);
  assert.equal(helpers.readPendingOrderKey(), null);
});

test("an older pending key survives a remembered code check even before stock or a preview is ready", async () => {
  helpers.savePendingOrderKey("old-tab-123");
  savedCode = "SPRING";
  cart.hasUnavailableItems = true;
  render({});
  answers.push({ status: 200, body: { ok: true } });
  await formik.onSubmit(values);
  assert.equal(requests[0].body.idempotencyKey, "old-tab-123");
  assert.equal(requests[0].body.promocode, "SPRING");
  assert.equal(requests[0].body.replayOnly, true);
  assert.equal(helpers.readPendingOrderKey(), null);
});
