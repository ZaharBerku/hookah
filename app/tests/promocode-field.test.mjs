import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, test } from "node:test";
import { setImmediate } from "node:timers/promises";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { runInAction } = appRequire("mobx");
const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
  delete globalThis.window;
  delete globalThis.localStorage;
});

const row = (id, price = 399, numberOf = 5, category = "coal") => ({
  id,
  attributes: {
    compositeId: id,
    name: "Item " + id,
    price,
    numberOf,
    discount: 0,
    category: { data: { attributes: { name: category } } }
  }
});
const cost = (name = "WINTER", quantity = 2, unitKop = 12345) => ({
  mode: "cost",
  name,
  quoteId: "a".repeat(64),
  lines: [
    {
      compositeId: "101-x",
      quantity,
      unitKop,
      totalKop: quantity * unitKop,
      status: "cost"
    }
  ],
  goodsKop: quantity * unitKop,
  packingKop: 2000,
  totalKop: quantity * unitKop + 2000,
  regularKop: 39900 * quantity
});
const percent = (name = "WINTER") => ({
  mode: "percent",
  promocode: {
    name,
    discount: 12,
    numberOfUses: 1,
    minAmount: 100,
    dateStart: "2000-01-01",
    dateEnd: "2999-01-01",
    categories: { data: [{ attributes: { name: "coal" } }] }
  }
});

const fixture = ({
  cookie = "WINTER",
  rows = [row("101-x")],
  onValidatorLoad
} = {}) => {
  const previews = [];
  const refreshes = [];
  const writes = [];
  const persisted = new Map();
  let field;
  let cart;
  let apply;
  let remove;
  const helpers = {};
  const load = createLoader({
    get zod() {
      onValidatorLoad?.();
      return appRequire("zod");
    },
    "@/componets/atoms": {
      Field: (props) => {
        field = props;
        return props.sideElements.right;
      },
      Button: (props) => {
        if (props.children === "text") apply = props.onClick;
        if (props.children === "remove") remove = props.onClick;
        return React.createElement(
          "button",
          { disabled: props.disabled },
          props.children
        );
      }
    },
    "@/hooks": { useStores: () => ({ cart }) },
    "react-hot-toast": { success: () => {} },
    "@/lib/publicGraphql": {
      queryPublicGraphql: ({ variables }) =>
        new Promise((resolve, reject) =>
          refreshes.push({
            variables,
            answer: (data = rows) => resolve({ products: { data } }),
            reject
          })
        )
    },
    "@/query/schema": { GET_PRODUCTS_BY_COMPOSITE_ID_QUERY: "query" },
    "@/utils/helpers": helpers,
    "@/utils/variables": {
      cookiesKeys: { promocode: "promocode" },
      localStorageKeys: { cart: "cart" },
      modalNames: {}
    },
    "next-intl": {
      useTranslations: () => (key, params) =>
        params ? key + " " + params.amount : key,
      useLocale: () => "uk"
    },
    "cookies-next": {
      getCookie: () => cookie,
      deleteCookie: () => {
        cookie = "";
        writes.push(null);
      },
      setCookie: (_key, value, opts) => {
        cookie = value;
        writes.push({ value, opts });
      }
    }
  });
  Object.assign(
    helpers,
    load(resolve(src, "utils/helpers/calculeteAmountWithDiscount.ts")),
    load(resolve(src, "utils/helpers/stock.ts")),
    { getLocale: ({ locale }) => locale }
  );
  globalThis.window = new EventTarget();
  globalThis.localStorage = {
    getItem: (key) => persisted.get(key),
    setItem: (key, value) => persisted.set(key, value)
  };
  globalThis.fetch = (url, init) =>
    new Promise((resolve, reject) =>
      previews.push({
        url,
        init,
        body: JSON.parse(init.body),
        answer: (data, status = 200) =>
          resolve(Response.json(data, { status })),
        reject
      })
    );
  const { Cart } = load(resolve(src, "stores/cart.ts"));
  const { PromocodeField } = load(
    resolve(src, "componets/organisms/PromocodeField/index.tsx")
  );
  cart = new Cart({ localization: { locale: "uk" } });
  for (const product of rows) cart.addProductToCart(product);
  cart.incrementNumberOfProductInCart("101-x");
  const refresh = cart.refetchProductsInTheCart();
  assert.ok(cart.promo, "cart must own the promo decision");
  const disconnect = cart.promo.connect();
  const render = (props) =>
    renderToStaticMarkup(React.createElement(PromocodeField, props));
  return {
    cart,
    previews,
    refreshes,
    refresh,
    writes,
    persisted,
    disconnect,
    render,
    cookie: () => cookie,
    setCookie: (value, focus = true) => {
      cookie = value;
      if (focus) window.dispatchEvent(new Event("focus"));
    },
    edit(value) {
      render();
      field.onChange({ target: { value } });
    },
    submit() {
      render();
      apply();
    },
    remove() {
      render();
      assert.ok(remove);
      remove();
    },
    field() {
      render();
      return field;
    }
  };
};

test("a whitespace edit keeps checkout blocked until the buyer removes the code", async () => {
  const f = fixture();
  f.refreshes[0].answer();
  await f.refresh;
  f.previews[0].answer(cost());
  await setImmediate();
  f.edit(" ");
  assert.equal(f.cart.promo.blocked, true);
  f.remove();
  assert.equal(f.cart.promo.blocked, false);
});

test("a remembered promo waits for refreshed stock and restores only the code", async () => {
  const f = fixture();
  assert.equal(f.cart.promo.blocked, true);
  assert.equal(f.previews.length, 0);
  f.refreshes[0].answer();
  await f.refresh;
  assert.equal(f.previews.length, 1);
  const check = f.previews[0];
  assert.equal(check.url, "/api/promocode");
  assert.equal(check.init.method, "POST");
  assert.equal(check.init.cache, "no-store");
  assert.deepEqual(check.body, {
    name: "WINTER",
    items: [{ compositeId: "101-x", quantity: 2 }]
  });
  check.answer(cost());
  await setImmediate();
  assert.equal(f.cart.promo.blocked, false);
  assert.equal(f.cart.amountWithDiscount, 266.9);
  assert.equal(f.field().value, "WINTER");
  assert.equal(f.cookie(), "WINTER");
  assert.doesNotMatch(
    f.persisted.get("cart"),
    /12345|123\.45|266\.9|WINTER|purchasePrice|quoteId|packing|promoPricing/
  );
  assert.equal(f.render().includes("remove"), true);
  f.remove();
  assert.equal(f.cart.promo.quote, null);
  assert.equal(f.cart.amountWithDiscount, 798);
  assert.equal(f.field().value, "");
  assert.equal(f.cookie(), "");
  f.disconnect();
});

test("a missing cookie on focus keeps the code for an explicit choice and only a rejection marks it invalid", async () => {
  const f = fixture();
  f.refreshes[0].answer();
  await f.refresh;
  f.previews[0].answer(cost());
  await setImmediate();
  assert.equal(f.cart.amountWithDiscount, 266.9);
  f.setCookie("");
  assert.equal(f.field().value, "WINTER");
  assert.equal(f.field().isError, false);
  assert.ok(
    f
      .render()
      .includes(appRequire("./messages/checkout-read.json").uk.applyOrRemove)
  );
  assert.equal(f.cart.promo.quote, null);
  assert.equal(f.cart.promo.blocked, true);
  assert.equal(f.cookie(), "");
  assert.equal(f.previews.length, 1);
  f.submit();
  assert.equal(f.previews[1].body.name, "WINTER");
  f.previews[1].answer({ error: "PROMOCODE_INVALID" }, 400);
  await setImmediate();
  assert.equal(f.field().helperText, "invalid");
  assert.equal(f.cart.promo.blocked, true);
  f.disconnect();
});

test("edits, removal and leaving checkout cancel slow checks and never restore the previous code", async () => {
  const f = fixture();
  f.refreshes[0].answer();
  await f.refresh;
  f.edit("SECOND");
  assert.equal(f.cookie(), "");
  assert.equal(f.cart.promo.blocked, true);
  f.submit();
  assert.equal(f.previews[0].init.signal.aborted, true);
  f.previews[1].answer(percent("SECOND"));
  await setImmediate();
  f.previews[0].answer(cost());
  await setImmediate();
  assert.equal(f.cart.promocode.name, "SECOND");
  assert.equal(f.cart.amountWithDiscount, 702);
  assert.equal(f.cookie(), "SECOND");
  assert.equal(f.writes.at(-1).opts.maxAge, 3600);
  f.edit("THIRD");
  f.submit();
  f.remove();
  f.previews[2].answer(cost("THIRD"));
  await setImmediate();
  assert.equal(f.cart.promo.quote, null);
  assert.equal(f.cart.promo.blocked, false);
  assert.equal(f.cookie(), "");
  f.edit("NEW");
  f.submit();
  f.disconnect();
  f.previews[3].answer(cost("NEW"));
  await setImmediate();
  assert.equal(f.cart.promo.quote, null);
  assert.equal(f.cookie(), "");
});

test("edits and lost cookies during validator loading cannot restore a stale quote", async () => {
  for (const edit of [true, false]) {
    let duringLoad;
    const f = fixture({ onValidatorLoad: () => duringLoad?.() });
    f.refreshes[0].answer();
    await f.refresh;
    duringLoad = () => (edit ? f.edit("SECOND") : f.setCookie("", false));
    f.previews[0].answer(cost());
    await setImmediate();
    assert.equal(f.cart.promo.input, edit ? "SECOND" : "WINTER");
    assert.equal(f.cart.promo.quote, null);
    assert.equal(f.cart.promo.blocked, true);
    assert.equal(f.cart.promo.checking, false);
    assert.equal(f.cart.promo.error, null);
    assert.equal(f.cookie(), "");
    assert.equal(f.previews.length, 1);
    f.disconnect();
  }
});

test("quantity, price, quiet refresh, locale and a cookie swap invalidate stale totals immediately", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  f.refreshes[0].answer();
  await f.refresh;
  f.previews[0].answer(cost());
  await setImmediate();
  f.cart.incrementNumberOfProductInCart("101-x");
  assert.equal(f.cart.promo.blocked, true);
  assert.equal(f.cart.promo.quote, null);
  t.mock.timers.tick(300);
  await setImmediate();
  f.previews[1].answer(cost("WINTER", 3));
  await setImmediate();
  assert.equal(f.cart.amountWithDiscount, 390.35);
  runInAction(() => {
    f.cart.cart[0].attributes.price = 400;
  });
  assert.equal(f.cart.promo.quote, null);
  const refresh = f.cart.refetchProductsInTheCart({ quiet: true });
  f.previews[2].answer(cost("WINTER", 3, 15100));
  await setImmediate();
  assert.equal(f.cart.promo.quote, null);
  f.refreshes[1].answer();
  await refresh;
  const russian = f.cart.refetchProductsInTheCart({ locale: "ru" });
  assert.equal(f.refreshes[2].variables.locale, "ru");
  f.refreshes[2].answer();
  await russian;
  f.setCookie("OTHER");
  f.previews.at(-1).answer(cost("OTHER", 3, 10000));
  f.previews[3].answer(cost("WINTER", 3, 12000));
  f.previews[4].answer(cost("WINTER", 3, 13500));
  await setImmediate();
  assert.equal(f.cart.amountWithDiscount, 320);
  assert.equal(f.cookie(), "OTHER");
  f.setCookie("");
  assert.equal(f.cart.promo.quote, null);
  assert.equal(f.cart.promo.blocked, true);
  f.remove();
  assert.equal(f.cart.promo.blocked, false);
  f.disconnect();
});

test("a failed check, failed cart refresh or mismatched quote never opens ordinary checkout", async () => {
  const f = fixture();
  f.refreshes[0].answer();
  await f.refresh;
  f.previews[0].reject(new Error("offline"));
  await setImmediate();
  assert.equal(f.cart.promo.blocked, true);
  assert.equal(f.cookie(), "WINTER");
  assert.equal(f.field().isError, true);
  f.submit();
  f.previews[1].answer(cost("OTHER"));
  await setImmediate();
  assert.equal(f.cart.promo.blocked, true);
  assert.equal(f.cart.promo.quote, null);
  f.submit();
  f.previews[2].answer(cost());
  await setImmediate();
  assert.equal(f.cart.promo.blocked, false);
  const refresh = f.cart.refetchProductsInTheCart();
  f.refreshes[1].reject(new Error("offline"));
  await refresh;
  assert.equal(f.cart.promo.quote, null);
  assert.equal(f.cart.promo.blocked, true);
  f.disconnect();
});

test("insufficient stock keeps the promo cookie, refreshes once and rechecks after a quantity change", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const f = fixture();
  f.refreshes[0].answer();
  await f.refresh;
  f.previews[0].answer({ error: "OUT_OF_STOCK" }, 400);
  await setImmediate();
  assert.equal(f.refreshes.length, 2);
  assert.equal(f.cookie(), "WINTER");
  f.refreshes[1].answer([row("101-x", 399, 1)]);
  await setImmediate();
  assert.equal(f.cart.hasUnavailableItems, true);
  assert.equal(f.previews.length, 1);
  assert.equal(f.cart.promo.blocked, true);
  assert.equal(f.field().isError, false);
  f.cart.decrementNumberOfProductInCart("101-x");
  t.mock.timers.tick(300);
  await setImmediate();
  assert.equal(f.previews[1].body.items[0].quantity, 1);
  f.previews[1].answer(cost("WINTER", 1));
  await setImmediate();
  assert.equal(f.cart.amountWithDiscount, 143.45);
  assert.equal(f.cookie(), "WINTER");
  f.disconnect();
});

test("a rejected code or minimum is distinct from stock, retains the typed value and requires a decision", async () => {
  for (const error of ["PROMOCODE_INVALID", "PROMOCODE_MIN_AMOUNT"]) {
    const f = fixture({ rows: [row("101-x"), row("pod", 1000, 1, "pod")] });
    f.refreshes[0].answer();
    await f.refresh;
    assert.equal(f.cart.promocodeAmount, 798);
    f.previews[0].answer({ error, minAmount: 1000 }, 400);
    await setImmediate();
    assert.equal(f.field().value, "WINTER");
    assert.equal(f.field().isError, true);
    assert.equal(
      f.field().helperText,
      error === "PROMOCODE_INVALID" ? "invalid" : "minAmount 1000"
    );
    assert.equal(f.cart.promo.blocked, true);
    assert.equal(f.cart.promo.quote, null);
    assert.equal(f.cookie(), "");
    f.disconnect();
  }
});

test("leaving checkout while the cart refreshes cancels the pending promo decision", async () => {
  const f = fixture();
  f.disconnect();
  f.refreshes[0].answer();
  await f.refresh;
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.previews, []);
});

test("a quiet refresh finishing ahead of the page refresh cannot leave the cart loading or restore the old locale", async () => {
  const f = fixture();
  const latest = f.cart.refetchProductsInTheCart({ quiet: true, locale: "ru" });
  f.refreshes[1].answer([row("101-x", 450)]);
  await latest;
  f.refreshes[0].answer([row("101-x", 250)]);
  assert.equal(await f.refresh, false);
  assert.equal(f.cart.loading, false);
  assert.equal(f.cart.amount, 900);
  assert.equal(f.previews.length, 1);
  f.disconnect();
});

async function changeDuringRefresh(cookie = "") {
  const f = fixture({ cookie });
  f.refreshes[0].answer();
  await f.refresh;
  if (cookie) {
    f.previews[0].answer(cost());
    await setImmediate();
  }
  f.cart.addProductToCart(row("202-b", 198, 20));
  const pending = f.cart.refetchProductsInTheCart({ quiet: true });
  f.cart.removeProductFromCart("101-x");
  assert.equal(f.cart.promo.quote, null);
  assert.equal(f.cart.pricingContext, null);
  assert.equal(f.cart.loading, false);
  return { f, pending };
}

test("a quiet read for the old basket cannot mark a new item missing", async () => {
  const f = fixture();
  f.refreshes[0].answer();
  await f.refresh;
  f.previews[0].answer(cost());
  await setImmediate();
  f.cart.addProductToCart(row("202-b", 198, 20));
  assert.deepEqual(f.cart.missingItems, []);
  assert.equal(f.cart.promo.quote, null);
  assert.equal(f.previews.length, 1);
  f.disconnect();
});

for (const [cookie, fallback] of [
  ["", false],
  ["WINTER", true]
]) {
  test(`a quiet read discarded after removing a line checks the remaining item (${cookie || "regular"})`, async () => {
    const { f, pending } = await changeDuringRefresh(cookie);
    f.refreshes[1].answer([row("101-x"), row("202-b", 100, 0)]);
    assert.equal(await pending, false);
    assert.equal(f.cart.refreshing, true);
    assert.equal(f.cart.loading, false);
    assert.equal(f.cart.pricingContext, null);
    assert.deepEqual(f.cart.missingItems, []);
    assert.deepEqual(f.refreshes[2].variables, {
      locale: "uk",
      compositeIds: ["202-b"]
    });
    const available = row("202-b", 198, 20);
    if (fallback) {
      f.refreshes[2].answer([]);
      await setImmediate();
      assert.deepEqual(f.refreshes[3].variables, {
        locale: "ru",
        compositeIds: ["202-b"]
      });
      assert.equal(f.cart.refreshing, true);
      f.refreshes[3].answer([available]);
    } else f.refreshes[2].answer([available]);
    await setImmediate();
    if (cookie) {
      const quote = cost(cookie, 1);
      quote.lines[0].compositeId = "202-b";
      quote.regularKop = 19800;
      f.previews.at(-1).answer(quote);
      await setImmediate();
    }
    assert.equal(f.cart.amountWithDiscount, cookie ? 143.45 : 198);
    assert.equal(f.cart.promo.blocked, false);
    assert.equal(f.cart.hasUnavailableItems, false);
    assert.equal(f.cart.refreshedWithin(60_000), true);
    assert.equal(f.refreshes.length, fallback ? 4 : 3);
    f.disconnect();
  });
}

test("a second read distinguishes a truly absent item from a failed refresh and allows a manual retry", async () => {
  const { f, pending } = await changeDuringRefresh();
  f.refreshes[1].answer([]);
  await pending;
  assert.equal(f.refreshes.length, 3);
  f.refreshes[2].reject(new Error("offline"));
  await setImmediate();
  assert.equal(f.cart.refreshFailed, true);
  assert.equal(f.cart.pricingContext, null);
  assert.equal(f.refreshes.length, 3);
  assert.deepEqual(f.cart.missingItems, []);
  const retry = f.cart.refetchProductsInTheCart();
  f.refreshes[3].answer([]);
  await setImmediate();
  f.refreshes[4].answer([]);
  assert.equal(await retry, true);
  assert.equal(f.refreshes.length, 5);
  assert.equal(f.cart.refreshFailed, false);
  assert.equal(f.cart.hasUnavailableItems, true);
  assert.deepEqual(f.cart.missingItems, [
    { compositeId: "202-b", name: "Item 202-b", available: 0 }
  ]);
  f.cart.removeProductFromCart("202-b");
  assert.equal(f.cart.hasUnavailableItems, false);
  f.disconnect();
});

test("a quiet read rechecks the latest selection even if the first locale already answered", async () => {
  const f = fixture({ cookie: "" });
  f.refreshes[0].answer();
  await f.refresh;
  f.cart.addProductToCart(row("202-b", 198, 20));
  const pending = f.cart.refetchProductsInTheCart({
    quiet: true,
    locale: "ru"
  });
  f.refreshes[1].answer([row("101-x")]);
  await setImmediate();
  f.cart.removeProductFromCart("101-x");
  f.refreshes[2].answer([]);
  assert.equal(await pending, false);
  assert.deepEqual(f.refreshes[3].variables, {
    locale: "ru",
    compositeIds: ["202-b"]
  });
  f.refreshes[3].answer([row("202-b", 198, 20)]);
  await setImmediate();
  assert.equal(f.cart.amountWithDiscount, 198);
  f.cart.removeProductFromCart("202-b");
  f.cart.addProductToCart(row("202-b", 198, 20));
  assert.deepEqual(f.cart.missingItems, []);
  assert.equal(f.cart.refreshedWithin(60_000), false);
  f.disconnect();
});

test("a discarded quiet read never supersedes a newer request or loops on clear, empty or failure", async () => {
  for (const reason of ["clear", "empty", "superseded", "failure"]) {
    const { f, pending } = await changeDuringRefresh();
    if (reason === "clear") f.cart.clearCart();
    if (reason === "empty") f.cart.removeProductFromCart("202-b");
    const latest =
      reason === "superseded"
        ? f.cart.refetchProductsInTheCart({ locale: "ru" })
        : null;
    if (reason === "failure") f.refreshes[1].reject(new Error("offline"));
    else f.refreshes[1].answer([row("101-x")]);
    assert.equal(await pending, false);
    assert.equal(f.refreshes.length, latest ? 3 : 2);
    if (latest) {
      assert.equal(f.cart.refreshing, true);
      f.refreshes[2].answer([row("202-b", 155, 10)]);
      assert.equal(await latest, true);
      assert.equal(f.cart.amountWithDiscount, 155);
    }
    assert.equal(f.cart.refreshing, false);
    assert.equal(f.cart.refreshFailed, reason === "failure");
    f.disconnect();
  }
});

test("a delisted line cannot disappear from the checkout total and leave the buyer unable to adjust it", async () => {
  const f = fixture({ rows: [row("101-x"), row("missing")] });
  f.refreshes[0].answer();
  await f.refresh;
  f.previews[0].answer({ error: "OUT_OF_STOCK" }, 400);
  await setImmediate();
  f.refreshes[1].answer([row("101-x")]);
  await setImmediate();
  if (f.refreshes[2]) {
    assert.deepEqual(f.refreshes[2].variables.compositeIds, ["missing"]);
    f.refreshes[2].answer([]);
    await setImmediate();
  }
  assert.equal(f.cart.hasUnavailableItems, true);
  assert.deepEqual(f.cart.missingItems, [
    { compositeId: "missing", name: "Item missing", available: 0 }
  ]);
  assert.equal(f.cart.promo.blocked, true);
  assert.equal(f.cookie(), "WINTER");
  f.cart.removeProductFromCart("missing");
  f.previews[1].answer(cost());
  await setImmediate();
  assert.equal(f.cart.amountWithDiscount, 266.9);
  f.disconnect();
});

test("a stock refresh after changing locale uses the same locale as the visible prices", async () => {
  const f = fixture();
  f.refreshes[0].answer();
  await f.refresh;
  const refresh = f.cart.refetchProductsInTheCart({ locale: "ru" });
  f.refreshes[1].answer();
  await refresh;
  f.previews[1].answer({ error: "OUT_OF_STOCK" }, 400);
  await setImmediate();
  assert.equal(f.refreshes[2].variables.locale, "ru");
  f.disconnect();
});

test("a promo preview that no longer belongs to this tab cannot overwrite the cookie even without a focus event", async () => {
  const f = fixture();
  f.refreshes[0].answer();
  await f.refresh;
  f.setCookie("SECOND", false);
  f.previews[0].answer(cost());
  await setImmediate();
  assert.equal(f.cart.promo.quote, null);
  assert.equal(f.cookie(), "SECOND");
  assert.equal(f.previews.at(-1).body.name, "SECOND");
  f.disconnect();
});

test("pending lookup suppresses contradictory stock and code guidance while allowing correction", async () => {
  const f = fixture();
  const messages = appRequire("./messages/checkout-read.json").uk;
  f.refreshes[0].answer([row("101-x", 399, 1)]);
  await f.refresh;
  assert.ok(f.render().includes(messages.stock));
  assert.ok(!f.render({ lookup: true }).includes(messages.stock));
  f.edit("LAST");
  assert.ok(!f.render({ lookup: true }).includes(messages.applyOrRemove));
  assert.equal(f.field().disabled, false);
  f.disconnect();
});
