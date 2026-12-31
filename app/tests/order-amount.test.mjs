import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createHookRunner, deferred, flush } from "./support/hook-runner.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const checkout = appRequire("./messages/checkout-read.json");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { prerender } = appRequire("react-dom/static");

let cart;
const load = createLoader({
  "@/hooks": { useStores: () => ({ cart }) },
  "next-intl": { useTranslations: () => (key) => key, useLocale: () => "uk" },
  "@/componets/organisms": { PromocodeField: () => null },
  "@/componets/atoms": {
    Typography: ({ text }) => React.createElement("h3", null, text),
    Button: ({ children, disabled, "aria-describedby": describedBy }) =>
      React.createElement(
        "button",
        { disabled, "aria-describedby": describedBy },
        children
      )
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

test("a manual checkout retry describes the outage on the order button after an uncertain lookup", () => {
  cart = cartWith(false);
  const props = {
    showItems: true,
    hasPendingOrder: true,
    manualDeliveryHint: "Check this address"
  };
  const html = render(props);
  const hint = html.match(/id="([^"]+)"[^>]*>Check this address/);
  assert.ok(hint);
  assert.ok(html.includes(`aria-describedby="${hint[1]}">Order`));
  assert.doesNotMatch(
    render({ ...props, lookupOnly: true }),
    /Check this address/
  );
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

function checkoutStockFocus(t, locale = "uk") {
  const runner = createHookRunner();
  const local = createLoader({
    react: runner.react,
    "mobx-react-lite": { observer: (component) => component },
    "@/hooks": { useStores: () => ({ cart }) },
    "next-intl": {
      useTranslations: () => (key) => key,
      useLocale: () => locale
    },
    "@/componets/organisms": { PromocodeField: () => null },
    "@/componets/atoms": { Typography: "h3", Button: "button" }
  });
  const amount = local(
    resolve(src, "componets/organisms/OrderAmount/index.tsx")
  ).default;
  const { CartRefreshNotice } = local(
    resolve(src, "componets/molecules/CartRefreshNotice.tsx")
  );
  const { CustomerAmount } = local(
    resolve(src, "componets/organisms/OrderAmount/CustomerAmount.tsx")
  );
  const body = {};
  globalThis.document = { body, activeElement: body };
  t.after(() => {
    delete globalThis.document;
  });
  const events = [];
  const target = {
    focus: ({ preventScroll }) => {
      document.activeElement = target;
      events.push(preventScroll);
    },
    scrollIntoView: ({ block }) => events.push(block)
  };
  const update = (isSubmitting, props) => {
    const view = runner.render(() =>
      amount({ showItems: true, isSubmitting, ...props })
    );
    const notice = view.props.children.find(
      (node) => node?.type === CartRefreshNotice
    );
    const customer = view.props.children.find(
      (node) => node?.type === CustomerAmount
    );
    const details = customer && CustomerAmount(customer.props);
    const correction = notice
      ? CartRefreshNotice(notice.props).props.children.at(-1)
      : view.props.children.find((node) => node?.props?.href === "/cart") ??
        details?.props.children.find?.((node) => node?.type === "button");
    if (correction?.props.ref) correction.props.ref.current = target;
    return (
      correction && {
        ...correction.props,
        message: details?.props.children.find?.(
          (node) => node?.props?.role === "alert"
        )?.props
      }
    );
  };
  return { update, events, target };
}

for (const locale of ["uk", "ru"]) {
  test(`failed checkout price refresh focuses the enabled, described retry once in ${locale}`, (t) => {
    const { update, events, target } = checkoutStockFocus(t, locale);
    cart = {
      ...cartWith(false),
      personal: {
        active: true,
        blocked: true,
        retry: () => events.push("retry")
      }
    };
    update(true);
    cart.personal.error = "UNAVAILABLE";
    assert.equal(update(true).disabled, true);
    assert.deepEqual(events, []);
    const retry = update(false);
    assert.equal(document.activeElement, target);
    assert.equal(retry.disabled, false);
    assert.equal(retry.type, "button");
    assert.equal(retry.children, checkout[locale].retry);
    assert.equal(retry.message.children, checkout[locale].pricingError);
    assert.ok(retry.message.id);
    assert.equal(retry["aria-describedby"], retry.message.id);
    retry.onClick();
    document.activeElement = document.body;
    update(false);
    assert.deepEqual(events, [true, "center", "retry"]);
    update(true);
    document.activeElement = {};
    update(false);
    document.activeElement = document.body;
    update(true, { hasPendingOrder: true });
    update(false, { hasPendingOrder: true });
    update(false);
    assert.deepEqual(events, [true, "center", "retry"]);
  });
}

test("a checkout stock refusal focuses the cart correction once without stealing another focus", (t) => {
  const { update, events } = checkoutStockFocus(t);
  cart = cartWith(true);
  update(false);
  update(false);
  cart = cartWith(false);
  update(true);
  cart = cartWith(true);
  update(true);
  assert.deepEqual(events, []);
  update(false);
  update(false);
  assert.deepEqual(events, [true, "center"]);
  update(true);
  document.activeElement = {};
  update(false);
  assert.deepEqual(events, [true, "center"]);
});

test("a failed checkout refresh moves lost focus to the enabled retry after submission", (t) => {
  const { update, events } = checkoutStockFocus(t);
  cart = {
    ...cartWith(false),
    loading: false,
    refetchProductsInTheCart: () => events.push("retry")
  };
  update(true);
  cart.refreshFailed = true;
  assert.equal(update(true).disabled, true);
  assert.deepEqual(events, []);
  const ready = update(false);
  assert.equal(ready.disabled, false);
  ready.onClick();
  update(false);
  assert.deepEqual(events, [true, "center", "retry"]);
  update(true);
  document.activeElement = {};
  update(false);
  assert.deepEqual(events, [true, "center", "retry"]);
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
    selectedProducts: Object.fromEntries(
      lines.map(({ compositeId, quantity }) => [compositeId, { quantity }])
    ),
    cart: lines.map(({ compositeId, unitKop }) => ({
      id: compositeId,
      attributes: {
        compositeId,
        name: "Product " + compositeId,
        price: unitKop / 100,
        numberOf: 5
      }
    })),
    promo: { cost, quote: cost, changed: true },
    amount: regularKop / 100,
    amountWithDiscount: cost.totalKop / 100
  };
};

function localizedPages(locale) {
  const messages = appRequire(`./messages/${locale}.json`);
  const organisms = { ContactForm: () => null, PromocodeField: () => null };
  const atoms = { Icon: () => null, Typography: ({ text }) => text };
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
    "next/dynamic": React.lazy,
    "react-hot-toast": { toast: () => {} },
    "@/utils/navigation": {
      locales: ["uk", "ru"],
      useRouter: () => ({}),
      Link: ({ href, children }) => React.createElement("a", { href }, children)
    },
    "@/componets/molecules": {
      CartPageCompanions: () => null,
      Counter: () => null
    },
    "@/componets/organisms": organisms,
    "@/componets/atoms": atoms
  });
  atoms.Button = localized(
    resolve(src, "componets/atoms/Button/index.tsx")
  ).Button;
  atoms.List = localized(resolve(src, "componets/atoms/List/index.tsx")).List;
  organisms.CartCard = localized(
    resolve(src, "componets/organisms/CartCard/index.tsx")
  ).CartCard;
  const renderPage = async (name) => {
    const Page = localized(resolve(src, `componets/pages/${name}.tsx`))[name];
    const { prelude } = await prerender(
      React.createElement(Page, { notices: messages.CheckoutReview })
    );
    return (await new Response(prelude).text()).replaceAll("<!-- -->", "");
  };
  return { messages, renderPage };
}

test("cost checkout shows fractional line totals, a named fallback, separate packing and changed terms in both locales", async () => {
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
    const { messages, renderPage } = localizedPages(locale);
    const html = await renderPage("CheckoutPage");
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
    const basket = await renderPage("CartPage");
    assert.equal(basket.replace(/<[^>]+>/g, "").split("Product X").length, 2);
    assert.equal(basket.split("₴246,90").length, 2);
    assert.equal(basket.split(warning).length, 2);
    assert.ok(basket.includes(messages.OrderAmount.labels.packing));
  }
});

test("checkout offers a cart edit for unavailable stock in both locales", async () => {
  cart = cartWith(true);
  for (const locale of ["uk", "ru"]) {
    const { messages, renderPage } = localizedPages(locale);
    const blocked = await renderPage("CheckoutPage");
    assert.ok(blocked.includes(messages.Cart.checkoutBlocked));
    assert.ok(blocked.includes(`href="/cart">${messages.Cart.adjust}</a>`));
    assert.match(blocked, /<button[^>]* disabled=""/);
  }
});

test("checkout explains a pending lookup even with unavailable stock in both locales", async (t) => {
  const pendingOrder = JSON.stringify({ key: "v2." + "k".repeat(43) });
  globalThis.window = {
    sessionStorage: {
      getItem: (key) => (key === "pendingOrderKey" ? pendingOrder : null)
    }
  };
  t.after(() => {
    delete globalThis.window;
  });
  cart = cartWith(true);
  for (const locale of ["uk", "ru"]) {
    const { messages, renderPage } = localizedPages(locale);
    const pending = await renderPage("CheckoutPage");
    assert.match(pending, /<p role="status"/);
    assert.ok(pending.includes(checkout[locale].pendingCheck));
    assert.ok(pending.includes(checkout[locale].checkOrder));
    assert.ok(!pending.includes(messages.Button.Order.text));
    cart.promo = { error: "OUT_OF_STOCK", input: "LAST", blocked: true };
    const withPromo = await renderPage("CheckoutPage");
    assert.ok(withPromo.includes(checkout[locale].checkOrder));
    assert.ok(!withPromo.includes(messages.Cart.adjust));
    cart.promo = { blocked: false };
    assert.ok(!pending.includes(messages.Cart.checkoutBlocked));
    assert.doesNotMatch(pending, /<button[^>]* disabled=""/);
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

test("actual customer prices replace public totals in cart and checkout in both locales", async () => {
  const lines = [
    {
      compositeId: "X",
      lineId: 1,
      quantity: 2,
      unitKop: 30025,
      lineKop: 60050,
      benefitLabel: "code",
      notice: null
    },
    {
      compositeId: "Y",
      lineId: 2,
      quantity: 1,
      unitKop: 19405,
      lineKop: 19405,
      benefitLabel: "personal",
      notice: "adjusted"
    }
  ];
  const ordinary = {
    choice: "ordinary",
    goodsKop: 96000,
    packingKop: 0,
    totalKop: 96000,
    lines
  };
  const quote = {
    lines,
    choice: "personal",
    goodsKop: 79455,
    savingsKop: 20345,
    personalSavingsKop: 595,
    packingKop: 2000,
    totalKop: 81455,
    canSubmit: true,
    regularKop: 95405,
    alternatives: [ordinary]
  };
  for (const locale of ["uk", "ru"]) {
    const { renderPage } = localizedPages(locale);
    cart = quoted(
      lines.map((line) => ({ ...line, totalKop: 999 })),
      96000,
      2000
    );
    cart.personal = { active: true, quote };
    for (const page of ["CartPage", "CheckoutPage"]) {
      const html = await renderPage(page);
      for (const amount of [
        "300,25",
        "600,50",
        "194,05",
        "794,55",
        "814,55",
        "5,95"
      ])
        assert.ok(html.includes("₴" + amount), html);
      assert.ok(html.includes(checkout[locale].adjusted));
      assert.doesNotMatch(html, /₴9,99/);
    }
    cart.personal = {
      active: true,
      blocked: true,
      quote: {
        ...quote,
        packingState: "unknown",
        packingKop: null,
        totalKop: null,
        canSubmit: false,
        lines: [
          { ...lines[0], benefitLabel: "at_cost" },
          { ...lines[1], notice: "ordinary" }
        ],
        alternatives: [{ ...quote, choice: "code" }, ordinary]
      }
    };
    const html = await renderPage("CheckoutPage");
    for (const key of [
      "unknownPacking",
      "ordinaryLine",
      "codePrice",
      "personalPrice",
      "chooseOther"
    ])
      assert.ok(html.includes(checkout[locale][key]), key);
    assert.match(html, /<button[^>]* disabled=""/);
    assert.doesNotMatch(html, /₴0\b|NaN/);
  }
});

test("opening the cart checks the active buyer without emitting login or reviving a late profile", async () => {
  const runner = createHookRunner();
  const events = [];
  let update;
  const late = deferred();
  const buyer = {
    sessionVersion: "A",
    profile: { benefit: { mode: "percent" } }
  };
  let answer = buyer;
  const local = createLoader({
    react: runner.react,
    "@/hooks": { useStores: () => ({ cart }) },
    "@/lib/accountChanges": {
      subscribeAccountChange: (listener) => {
        update = listener;
        return () => {};
      },
      applyAccountChange: (type) => events.push(type)
    },
    "@/lib/accountClient": { requestAccount: async () => answer }
  });
  cart = {
    personal: {
      connect: (session, delivery) => {
        events.push([session, delivery]);
        return () => events.push("released");
      }
    }
  };
  const { CartAccount } = local(
    resolve(src, "componets/organisms/OrderAmount/CartAccount.tsx")
  );
  runner.render(CartAccount);
  await flush();
  runner.render(CartAccount);
  assert.deepEqual(events, [["A", null]]);
  answer = late.promise;
  update("refresh");
  update("logout");
  late.resolve(buyer);
  await flush();
  runner.unmount();
  assert.deepEqual(events, [["A", null], "released"]);
});

test("checkout brings a changed price into view once after a submit, never on background updates", (t) => {
  const body = {};
  globalThis.document = { body, activeElement: body };
  t.after(() => {
    delete globalThis.document;
  });
  const runner = createHookRunner();
  const events = [];
  const local = createLoader({
    react: runner.react,
    "mobx-react-lite": { observer: (component) => component },
    "@/hooks": { useStores: () => ({ cart }) },
    "next-intl": { useTranslations: () => (key) => key, useLocale: () => "uk" }
  });
  const { CustomerAmount } = local(
    resolve(src, "componets/organisms/OrderAmount/CustomerAmount.tsx")
  );
  const quote = {
    lines: [],
    choice: "ordinary",
    goodsKop: 122200,
    canSubmit: true,
    alternatives: [],
    packingKop: 0
  };
  let submitted = false;
  cart = {
    ...cartWith(false),
    personal: {
      quote,
      changed: true,
      takeReviewFocus() {
        const focus = submitted;
        submitted = false;
        return focus;
      }
    }
  };
  const update = (showItems) => {
    const output = runner.render(() => CustomerAmount({ showItems }));
    const status = output.props.children.find(
      (node) => node?.props?.role === "status"
    );
    assert.equal(status.props.tabIndex, -1);
    status.props.ref?.({
      focus: ({ preventScroll }) => events.push(preventScroll),
      scrollIntoView: ({ block }) => events.push(block)
    });
  };
  update(true);
  submitted = true;
  update(false);
  assert.deepEqual(events, []);
  update(true);
  update(true);
  assert.deepEqual(events, [true, "center"]);
  submitted = true;
  document.activeElement = {};
  update(true);
  document.activeElement = body;
  update(true);
  assert.deepEqual(events, [true, "center"]);
});
