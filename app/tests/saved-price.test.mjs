import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const mount = (
  t,
  { search = "", saved, phone = true, blocked = false, enabled = true }
) => {
  let narrow = phone;
  const store = new Map(saved ? [["listingPrice::/hookah", saved]] : []);
  const replaced = [];
  const fetched = [];
  const location = { pathname: "/uk/hookah", search, hash: "" };
  const previous = globalThis.window;
  globalThis.window = {
    location,
    matchMedia: () => ({ matches: narrow }),
    history: {
      replaceState: (_state, _title, url) => {
        replaced.push(url);
        location.search = url.slice(url.indexOf("?"));
      }
    },
    get sessionStorage() {
      if (blocked) throw new Error("blocked");
      return {
        getItem: (key) => store.get(key) ?? null,
        setItem: (key, value) => store.set(key, value),
        removeItem: (key) => store.delete(key)
      };
    }
  };
  t.after(() => (globalThis.window = previous));
  t.mock.timers.enable({ apis: ["setTimeout"] });

  const ref = { current: null };
  let effect;
  const { useSavedPrice } = createLoader({
    react: { useRef: () => ref, useEffect: (run) => (effect = run) },
    "next/navigation": {
      useSearchParams: () => new URLSearchParams(location.search)
    },
    "@/utils/navigation": { usePathname: () => "/hookah" }
  })(resolve(src, "hooks/useSavedPrice.ts"));
  const render = (filterReady = true) => {
    useSavedPrice({
      enabled,
      filterReady,
      fetchFilterProduct: (values) => fetched.push(values)
    });
    effect();
    t.mock.timers.tick(1);
  };
  return {
    render,
    replaced,
    fetched,
    stored: () => store.get("listingPrice::/hookah"),
    go: (next) => (location.search = next),
    turn: (next) => (narrow = next)
  };
};

const PRICE = "price.between=0%2C1933";

test("a listing reopened without parameters gets the saved price back", (t) => {
  const { render, replaced, fetched, stored } = mount(t, { saved: PRICE });
  render();
  render();
  assert.deepEqual(replaced, [`/uk/hookah?${PRICE}`]);
  assert.deepEqual(fetched, []);
  assert.equal(stored(), PRICE);
});

test("the list is fetched directly while the filter form is not on the page", (t) => {
  const { render, fetched } = mount(t, { saved: PRICE });
  render(false);
  assert.deepEqual(fetched, [{ price: { between: [0, 1933] } }]);
});

test("only the price is saved, and clearing it forgets it", (t) => {
  const { render, replaced, stored, go } = mount(t, {
    search: `?sort=cheap&page=2&brand.slug.in=hornet&${PRICE}`
  });
  render();
  assert.equal(stored(), PRICE);
  go("?sort=cheap");
  render();
  assert.equal(stored(), undefined);
  go("");
  render();
  assert.deepEqual(replaced, []);
});

test("an address with its own parameters is left alone", (t) => {
  for (const search of ["?sort=new", "?page=2", "?brand.slug.in=hornet"]) {
    const { render, replaced, stored } = mount(t, { search, saved: PRICE });
    render();
    assert.deepEqual(replaced, []);
    assert.equal(stored(), PRICE);
    t.mock.timers.reset();
  }
});

test("a broken price is neither saved nor restored", (t) => {
  const broken = mount(t, { search: "?price.between=x" });
  broken.render();
  assert.equal(broken.stored(), undefined);
  broken.go("?price.between=x&price.gte=500");
  broken.render();
  assert.equal(broken.stored(), "price.gte=500");
  t.mock.timers.reset();
  const { render, replaced } = mount(t, { saved: "price.between=x" });
  render();
  assert.deepEqual(replaced, []);
});

test("a price the filter could not have written is neither saved nor restored", (t) => {
  for (const price of [
    "price.between=0%2C",
    "price.between=3000%2C1000",
    "price.between=-5%2C1933",
    "price.between=0%2C1000%2C1933",
    "price.between=0%2Ctrue",
    "price.gte=false",
    "price.gte=-5",
    "price.gte=0",
    "price.gte=2239%2C50",
    "price.gte=x%2C500",
    "price.gte=%2C1900",
    "price.between=0%2C1933&price.gte=1500",
    "price.between=0%2C1933&price.gte=x%2C500",
    "price.between=0%2C1933&price.gte=0",
    "price.between=0%2Cx&price.gte=500",
    "price.gte=500&price.lte=1933",
    "price.between=0%2C1933&price.lt=5000",
    "price.lte=1933"
  ]) {
    const opened = mount(t, { search: `?${price}` });
    opened.render();
    assert.equal(opened.stored(), undefined, price);
    t.mock.timers.reset();
    const reopened = mount(t, { saved: price });
    reopened.render();
    assert.deepEqual(reopened.replaced, [], price);
    t.mock.timers.reset();
  }
});

test("an address with a price the filter could not have written keeps the saved one", (t) => {
  for (const search of [
    "?price.between=0%2C",
    "?price.gte=2239%2C50",
    "?price.between=0%2C1933&price.gte=1500",
    "?price.between=0%2C1933&price.gte=x%2C500",
    "?price.gte=500&price.lte=1933"
  ]) {
    const { render, replaced, stored } = mount(t, {
      search,
      saved: "price.gte=950"
    });
    render();
    assert.equal(stored(), "price.gte=950", search);
    assert.deepEqual(replaced, [], search);
    t.mock.timers.reset();
  }
});

test("the price saved is the one the listing reads, whatever else the address names", (t) => {
  for (const [search, saved] of [
    ["?price.between=0%2C1933&price=7&price.gte=600", "price.gte=600"],
    ["?price.gte=600&price=7&price.between=0%2C1933", PRICE],
    ["?price.between=0%2C1933&price=7", undefined]
  ]) {
    const { render, stored } = mount(t, { search });
    render();
    assert.equal(stored(), saved, search);
    t.mock.timers.reset();
  }
});

test("an address that names a price the listing reads as none keeps the saved one", (t) => {
  for (const search of [
    "?price.between=0%2C1933&price=0",
    "?price=false",
    "?price="
  ]) {
    const { render, stored, go } = mount(t, { search: "?price.gte=950" });
    render();
    go(search);
    render();
    assert.equal(stored(), "price.gte=950", search);
    t.mock.timers.reset();
  }
});

test("of a repeated price the last one is saved, the one the listing shows", (t) => {
  const { render, stored } = mount(t, {
    search: "?price.between=0%2C2000&price.between=0%2C3500"
  });
  render();
  assert.equal(stored(), "price.between=0%2C3500");
});

test("a saved price outlives a listing opened with parameters of its own", (t) => {
  const { render, replaced, stored, go } = mount(t, {
    search: "?sort=cheap",
    saved: PRICE
  });
  render();
  go("?sort=expensive");
  render();
  assert.equal(stored(), PRICE);
  assert.deepEqual(replaced, []);
});

test("other parameters survive and the saved value cannot add foreign ones", (t) => {
  const { render, replaced } = mount(t, {
    search: "?utm_source=x",
    saved: `${PRICE}&sort=cheap`
  });
  render();
  assert.deepEqual(replaced, [`/uk/hookah?utm_source=x&${PRICE}`]);
});

test("a price taken away after the screen got narrow stays away", (t) => {
  const { render, replaced, stored, go, turn } = mount(t, {
    search: "?price.gte=950",
    saved: "price.gte=1234",
    phone: false
  });
  render();
  turn(true);
  go("");
  render();
  assert.deepEqual(replaced, []);
  assert.equal(stored(), undefined);
});

test("a wide screen saves and forgets the price too, and brings nothing back", (t) => {
  const { render, replaced, stored, go } = mount(t, {
    search: `?${PRICE}`,
    phone: false
  });
  render();
  assert.equal(stored(), PRICE);
  go("?sort=cheap");
  render();
  assert.equal(stored(), undefined);
  assert.deepEqual(replaced, []);
});

test("wide screens, fixed prices and blocked storage keep the listing as it opened", (t) => {
  for (const options of [
    { phone: false },
    { enabled: false },
    { blocked: true }
  ]) {
    const { render, replaced } = mount(t, { saved: PRICE, ...options });
    render();
    assert.deepEqual(replaced, []);
    t.mock.timers.reset();
  }
});
