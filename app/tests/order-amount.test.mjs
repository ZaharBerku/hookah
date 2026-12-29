import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const checkout = appRequire("./messages/checkout-read.json");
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
  promo: { blocked: false },
  missingItems: [],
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

test("a failed refresh never asks for confirmation of an unavailable amount", () => {
  cart = {
    ...cartWith(false),
    promo: { blocked: true, changed: true },
    refreshFailed: true
  };
  const html = render();
  assert.ok(html.includes(checkout.uk.cart));
  assert.ok(!html.includes(checkout.uk.promocodeChanged));
  assert.doesNotMatch(html, /₴/);
});

test("a submitted order shows a busy, disabled button until the answer comes", () => {
  cart = cartWith(false);
  const html = render({ isSubmitting: true, pendingText: "Placing" });
  assert.match(html, /<button disabled="">.*Placing.*<\/button>/);
  assert.doesNotMatch(html, />Order</);
});

test("unconfirmed prices are hidden and blocked except when checking a pending order", () => {
  cart = { ...cartWith(false), promo: { blocked: true } };
  assert.doesNotMatch(render(), /₴/);
  assert.match(render(), /<button disabled="">Order/);
  assert.match(render({ hasPendingOrder: true }), /<button>Order/);
});

const quoted = (lines, regularKop, packingKop) => {
  const goodsKop = lines.reduce((sum, line) => sum + line.totalKop, 0);
  const cost = {
    mode: "cost",
    name: "WINTER",
    lines,
    regularKop,
    goodsKop,
    packingKop,
    totalKop: goodsKop + packingKop
  };
  return {
    ...cartWith(false),
    cart: lines.map(({ compositeId }) => ({
      attributes: { compositeId, name: "Product " + compositeId }
    })),
    promo: { cost, quote: cost, changed: true },
    amount: regularKop / 100,
    amountWithDiscount: cost.totalKop / 100
  };
};

test("cost checkout shows fractional line totals, a named fallback, separate packing and changed terms in both locales", () => {
  cart = quoted(
    [
      {
        compositeId: "X",
        quantity: 2,
        status: "cost",
        unitKop: 12345,
        totalKop: 24690
      },
      {
        compositeId: "Y",
        quantity: 1,
        status: "fallback",
        unitKop: 9000,
        totalKop: 9000
      },
      {
        compositeId: "Z",
        quantity: 1,
        status: "regular",
        unitKop: 5000,
        totalKop: 5000
      }
    ],
    74000,
    2000
  );
  for (const locale of ["uk", "ru"]) {
    const messages = appRequire("./messages/" + locale + ".json");
    const localized = createLoader({
      "@/hooks": { useStores: () => ({ cart }) },
      "next-intl": {
        useLocale: () => locale,
        useTranslations: (namespace) => (key) =>
          [namespace, key]
            .filter(Boolean)
            .join(".")
            .split(".")
            .reduce((value, k) => value[k], messages)
      },
      "@/componets/organisms": { PromocodeField: () => null },
      "@/componets/atoms": { Typography: () => null, Button: () => null }
    })(resolve(src, "componets/organisms/OrderAmount/index.tsx")).default;
    const html = renderToStaticMarkup(
      React.createElement(localized, { showItems: true })
    );
    assert.match(html, /Product X.*123,45.*246,90/);
    assert.match(html, /Product Y.*90.*Product Z/);
    const warning = messages.OrderAmount.fallback;
    assert.ok(warning);
    assert.equal(html.split(warning).length, 2);
    assert.ok(
      html.indexOf(warning) > html.indexOf("Product Y") &&
        html.indexOf(warning) < html.indexOf("Product Z")
    );
    assert.ok(html.includes(messages.OrderAmount.labels.packing));
    assert.ok(html.includes(checkout[locale].promocodeChanged));
    for (const amount of ["386,90", "353,10", "406,90"])
      assert.ok(html.includes("₴" + amount), html);
    assert.equal(html.match(/₴20/g).length, 1);
    assert.doesNotMatch(html.replace(/<[^>]+>/g, ""), /0%/);
  }
});

test("cost checkout compares 100 plus 20 to 110 and never claims savings at or above the ordinary total", () => {
  for (const regular of [11000, 12000]) {
    cart = quoted(
      [
        {
          compositeId: "X",
          quantity: 1,
          status: "cost",
          unitKop: 10000,
          totalKop: 10000
        }
      ],
      regular,
      2000
    );
    const html = render({ showItems: true });
    assert.match(html, new RegExp("labels.withoutCode.*₴" + regular / 100));
    assert.match(html, /labels.packing.*₴20/);
    assert.match(html, /labels.withCode.*₴120/);
    assert.ok(html.includes(checkout.uk.packingOffset));
    assert.doesNotMatch(html.replace(/<[^>]+>/g, ""), /discount|savings|0%/);
  }
});

test("fallback-only quotes show no reduction, discount or packing", () => {
  cart = quoted(
    [
      {
        compositeId: "X",
        quantity: 1,
        status: "fallback",
        unitKop: 10000,
        totalKop: 10000
      }
    ],
    10000,
    0
  );
  const html = render({ showItems: true });
  assert.ok(html.includes(checkout.uk.noReduction));
  assert.doesNotMatch(
    html.replace(/<[^>]+>/g, ""),
    /labels.packing|discount|savings|0%/
  );
});
