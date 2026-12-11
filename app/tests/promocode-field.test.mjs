import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const { observable, runInAction } = appRequire("mobx");

function reopenCheckout(minAmount = 100) {
  const code = "SPRING";
  const promo = {
    name: code,
    numberOfUses: 1,
    minAmount,
    dateStart: "2000-01-01",
    dateEnd: "2999-01-01"
  };
  const cart = observable({
    loading: true,
    refreshFailed: false,
    amount: 50,
    promocodeAmount: 50,
    promocode: null,
    setPromocode(value) {
      this.promocode = value;
    }
  });
  const writes = [];
  const effects = [];
  const load = createLoader({
    react: { ...React, useEffect: (effect) => effects.push(effect) },
    "@/componets/atoms": { Field: () => null, Button: () => null },
    "@/hooks": { useStores: () => ({ cart }) },
    "@/query/promocode": { CHECK_PROMOCODE: {} },
    "@/utils/variables": { cookiesKeys: { promocode: "promocode" } },
    "next-intl": { useTranslations: () => (key) => key, useLocale: () => "uk" },
    "cookies-next": {
      getCookie: () => code,
      deleteCookie: () => writes.push(null),
      setCookie: (_key, value) => writes.push(value)
    },
    "@apollo/client": {
      useLazyQuery: () => [
        async ({ variables }) => {
          assert.equal(variables.name, code);
          return { data: { promocodes: { data: [{ attributes: promo }] } } };
        },
        { loading: false }
      ]
    }
  });
  const { PromocodeField } = load(
    resolve(src, "componets/organisms/PromocodeField/index.tsx")
  );
  renderToStaticMarkup(React.createElement(PromocodeField));
  const unmount = effects[0]();
  const settleCart = () =>
    runInAction(() => {
      cart.amount = 250;
      cart.promocodeAmount = 250;
      cart.loading = false;
    });
  return { code, cart, writes, settleCart, unmount };
}

test("a remembered promo waits for the refreshed cart total", async () => {
  const { code, cart, writes, settleCart } = reopenCheckout();
  await setImmediate();
  assert.deepEqual(writes, []);
  settleCart();
  await setImmediate();
  assert.equal(cart.promocode?.name, code);
  assert.deepEqual(writes, [code]);
});

test("leaving checkout while the cart refreshes cancels the pending promo decision", async () => {
  const { cart, writes, settleCart, unmount } = reopenCheckout();
  await setImmediate();
  unmount?.();
  settleCart();
  await setImmediate();
  assert.equal(cart.promocode, null);
  assert.deepEqual(writes, []);
});

test("the promocode minimum is checked against the eligible amount, not the full cart", async () => {
  for (const [promocodeAmount, active] of [
    [600, false],
    [1100, true]
  ]) {
    const { cart, writes } = reopenCheckout(1000);
    runInAction(() => {
      cart.amount = 1500;
      cart.promocodeAmount = promocodeAmount;
      cart.loading = false;
    });
    await setImmediate();
    assert.equal(Boolean(cart.promocode), active);
    assert.deepEqual(writes, active ? ["SPRING"] : [null]);
  }
});
