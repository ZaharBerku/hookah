import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");

let cart;
const load = createLoader({
  "@/hooks": { useStores: () => ({ cart }) },
  "next-intl": { useTranslations: () => (key) => key, useLocale: () => "uk" },
  "@/componets/organisms": { PromocodeField: () => null },
  "@/componets/atoms": {
    Typography: ({ text }) => React.createElement("h3", null, text),
    Button: ({ children, disabled }) =>
      React.createElement("button", { disabled }, children)
  }
});
const OrderAmount = load(
  resolve(src, "componets/organisms/OrderAmount/index.tsx")
).default;

const render = (props = {}) =>
  renderToStaticMarkup(
    React.createElement(OrderAmount, {
      title: "Total",
      textButton: "Order",
      handleCheckout: () => {},
      ...props
    })
  );

const cartWith = (hasUnavailableItems) => ({
  selectedProducts: { "10-bamboo": { quantity: 2 } },
  cart: [{ attributes: { compositeId: "10-bamboo" } }],
  refreshFailed: false,
  amount: 600,
  amountWithDiscount: 600,
  hasUnavailableItems
});

test("unavailable items block a new order and explain why", () => {
  cart = cartWith(true);
  const html = render();
  assert.match(html, /<button disabled="">Order<\/button>/);
  assert.match(html, /checkoutBlocked/);
});

test("a pending order can be resent even if it used up the stock itself", () => {
  cart = cartWith(true);
  const html = render({ hasPendingOrder: true });
  assert.match(html, /<button>Order<\/button>/);
  assert.doesNotMatch(html, /checkoutBlocked/);
});

test("a cart with available items is never blocked", () => {
  cart = cartWith(false);
  assert.match(render(), /<button>Order<\/button>/);
});

test("a failed first cart refresh keeps the saved items and offers a retry", () => {
  cart = {
    ...cartWith(false),
    refreshFailed: true,
    cart: [],
    amount: 0,
    amountWithDiscount: 0
  };
  const html = render();
  assert.match(html, /role="status"/);
  assert.match(html, /10-bamboo/);
  assert.doesNotMatch(html, /₴|>Order<\/button>/);
});

test("a pending order can be retried without presenting a missing total as zero", () => {
  cart = {
    ...cartWith(true),
    refreshFailed: true,
    cart: [],
    amount: 0,
    amountWithDiscount: 0
  };
  const html = render({ hasPendingOrder: true });
  assert.match(html, /role="status"/);
  assert.match(html, /<button>Order<\/button>/);
  assert.doesNotMatch(html, /₴/);
});

test("a submitted order shows a busy, disabled button until the answer comes", () => {
  cart = cartWith(false);
  const html = render({ isSubmitting: true, pendingText: "Placing" });
  assert.match(html, /<button disabled="">.*Placing.*<\/button>/);
  assert.doesNotMatch(html, />Order</);
});
