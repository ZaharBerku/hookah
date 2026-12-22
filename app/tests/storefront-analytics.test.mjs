import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const id = "G-LOCALTEST";
const basket = {
  currency: "UAH",
  value: 640,
  items: [
    {
      item_id: "tb-1",
      item_name: "Blend",
      item_category: "tobacco",
      price: 270,
      quantity: 2
    },
    {
      item_id: "co-2",
      item_name: "Coal",
      item_category: "coal",
      price: 100,
      quantity: 1
    }
  ]
};
const receipt = { transaction_id: "74", ...basket };

const origin = () => ({ data: new Map(), tabs: [] });
const openTab = ({
  shared = origin(),
  env = {},
  blockedStorage = false,
  ssr = false,
  host = "hookahstore.com.ua",
  posthogFailCount = 0,
  recorderFails = false
} = {}) => {
  const win = Object.assign(new EventTarget(), {
    location: new URL(`https://${host}/uk`),
    setTimeout,
    clearTimeout,
    requestIdleCallback: (callback) => callback()
  });
  const change = (key, value) => {
    const oldValue = shared.data.get(key) ?? null;
    if (value === null) shared.data.delete(key);
    else shared.data.set(key, value);
    for (const tab of shared.tabs) {
      if (tab !== win && value !== oldValue) {
        const event = Object.assign(new Event("storage"), {
          key,
          oldValue,
          newValue: value
        });
        queueMicrotask(() => tab.dispatchEvent(event));
      }
    }
  };
  const storage = {
    getItem: (key) => shared.data.get(key) ?? null,
    setItem: (key, value) => change(key, String(value)),
    removeItem: (key) => change(key, null)
  };
  Object.defineProperty(win, "localStorage", {
    get() {
      if (blockedStorage) throw new Error("Storage denied");
      return storage;
    }
  });
  shared.tabs.push(win);
  const posthog = { inits: [], captured: [] };
  const recordings = { started: 0 };
  const posthogFailures = { count: posthogFailCount };
  const context = createContext({
    ...(ssr ? {} : { window: win, document: { readyState: "complete" } }),
    Date,
    URL,
    setTimeout,
    clearTimeout,
    process: { env: { NEXT_PUBLIC_MEASUREMENT_ID: id, ...env } }
  });
  const effects = [];
  const scripts = [];
  const react = appRequire("react");
  const load = createLoader(
    {
      react: { ...react, useEffect: (effect) => effects.push(effect) },
      "next/script": (props) => {
        scripts.push(props);
        return null;
      },
      "posthog-js": {
        __esModule: true,
        default: {
          init: (key, config) => {
            posthog.inits.push({ key, config });
            if (posthogFailures.count > 0) {
              posthogFailures.count--;
              throw new Error("chunk failed");
            }
          },
          capture: (event, properties, options) =>
            posthog.captured.push([
              event,
              structuredClone(properties),
              options?.timestamp
            ]),
          startSessionRecording: () => {
            recordings.started++;
            if (recorderFails) throw new Error("recorder failed");
          }
        }
      }
    },
    (source, options) => runInContext(source, context, options)
  );
  const api = load(resolve(src, "lib/storefrontAnalytics.ts"));
  const calls = () =>
    Array.from(win.dataLayer ?? [], (args) => Array.from(args));
  return {
    ...api,
    win,
    calls,
    scripts,
    session(index, value) {
      const get = calls().filter(([command]) => command === "get")[index];
      assert.deepEqual(get?.slice(0, 3), ["get", id, "session_id"]);
      get[3](value);
    },
    events(name) {
      return calls()
        .filter(([cmd, event]) => cmd === "event" && event === name)
        .map(([, , data]) => structuredClone(data));
    },
    mountTag() {
      const { GoogleAnalytics } = load(
        resolve(src, "componets/molecules/GoogleAnalytics/index.tsx")
      );
      appRequire("react-dom/server").renderToStaticMarkup(
        react.createElement(GoogleAnalytics)
      );
      for (const effect of effects.splice(0)) effect();
    },
    posthog,
    recordings,
    posthogApi: () => load(resolve(src, "lib/posthog.ts")),
    async mountPostHog() {
      const { PostHogAnalytics } = load(
        resolve(src, "componets/molecules/PostHogAnalytics/index.tsx")
      );
      appRequire("react-dom/server").renderToStaticMarkup(
        react.createElement(PostHogAnalytics)
      );
      for (const effect of effects.splice(0)) effect();
      await setImmediate();
    }
  };
};

test("a click before lazy initialization queues one configured page view and a real category selection", () => {
  const tab = openTab();
  tab.trackPromotionClick("home_hookah_gift");
  tab.win.location.pathname = "/uk/tobacco";
  tab.mountTag();
  tab.mountTag();
  assert.deepEqual(
    tab.calls().map(([cmd]) => cmd),
    ["js", "config", "event", "get"]
  );
  assert.ok(
    Array.from(tab.win.dataLayer).every(
      (entry) => Object.prototype.toString.call(entry) === "[object Arguments]"
    )
  );
  assert.equal(tab.calls()[1][1], id);
  assert.equal(tab.calls()[1][2].page_path, "/uk");
  assert.equal(tab.events("select_promotion").length, 1);
  assert.ok(tab.scripts.length > 0);
  assert.ok(
    tab.scripts.every(
      ({ src, strategy }) =>
        src === `https://www.googletagmanager.com/gtag/js?id=${id}` &&
        strategy === "lazyOnload"
    )
  );
});

test("a direct purchase goes straight to the tag, even if the SDK never loads", () => {
  const tab = openTab();
  tab.mountTag();
  tab.trackCommerceEvent("purchase", receipt);
  tab.trackPromotionClick("home_hookah");
  assert.deepEqual(tab.events("purchase"), [{ ...receipt, send_to: id }]);
  assert.equal(tab.calls().filter(([cmd]) => cmd === "config").length, 1);
});

test("a host tag throwing during configuration cannot swallow a direct order or configure twice", () => {
  const tab = openTab();
  tab.win.dataLayer = [];
  tab.win.gtag = function (command) {
    tab.win.dataLayer.push(arguments);
    if (command === "config") throw new Error("Configuration interrupted");
  };
  tab.trackCommerceEvent("purchase", receipt);
  tab.mountTag();
  assert.deepEqual(tab.events("purchase"), [{ ...receipt, send_to: id }]);
  assert.equal(
    tab.calls().filter(([command]) => command === "config").length,
    1
  );
});

test("commerce snapshots its payload and preceding click before differently ordered callbacks", async () => {
  const tab = openTab();
  const input = structuredClone(basket);
  tab.trackPromotionClick("home_hookah");
  tab.trackCommerceEvent("add_to_cart", {
    ...input,
    add_surface: "product_page"
  });
  input.items[0].quantity++;
  tab.trackPromotionClick("home_hookah_gift");
  tab.trackCommerceEvent("begin_checkout", {
    ...basket,
    checkout_entry: "mini_cart"
  });
  tab.trackCommerceEvent("purchase", {
    ...receipt,
    phone: "private",
    items: receipt.items.map((item) => ({ ...item, privateField: true }))
  });
  for (const index of [4, 2, 1, 3, 0])
    tab.session(index, index % 2 ? " 105 " : 105);
  await setImmediate();
  const [add] = tab.events("add_to_cart");
  assert.equal(add.banner_id, "home_hookah");
  assert.equal(add.add_surface, "product_page");
  assert.deepEqual(add.items, basket.items);
  const [begin] = tab.events("begin_checkout");
  assert.equal(begin.banner_id, "home_hookah_gift");
  assert.equal(begin.checkout_entry, "mini_cart");
  const promo = {
    promotion_id: "home_hookah_gift",
    promotion_name: "HOOKAH gift",
    creative_slot: "hero_1"
  };
  assert.deepEqual(tab.events("purchase"), [
    {
      ...receipt,
      send_to: id,
      banner_id: "home_hookah_gift",
      ...promo,
      items: basket.items.map((item) => ({ ...item, ...promo }))
    }
  ]);
});

test("new pages and existing tabs use the latest origin-wide click only in its GA session", async () => {
  const shared = origin();
  const first = openTab({ shared });
  const second = openTab({ shared });
  first.trackPromotionClick("home_hookah");
  second.trackPromotionClick("home_ginger_lemonade");
  second.session(0, "400");
  first.session(0, 400);
  await setImmediate();
  const reloaded = openTab({ shared });
  for (const tab of [first, reloaded])
    tab.trackCommerceEvent("purchase", receipt);
  first.session(1, 400);
  reloaded.session(0, 401);
  await setImmediate();
  assert.equal(first.events("purchase")[0].banner_id, "home_ginger_lemonade");
  assert.deepEqual(reloaded.events("purchase"), [{ ...receipt, send_to: id }]);
});

test("a pending click from another tab survives a later click during an earlier checkout", async () => {
  const shared = origin();
  const source = openTab({ shared });
  const checkout = openTab({ shared });
  source.trackPromotionClick("home_hookah_gift");
  checkout.trackCommerceEvent("begin_checkout", {
    ...basket,
    checkout_entry: "direct"
  });
  checkout.session(0, 44);
  source.trackPromotionClick("home_ginger_lemonade");
  source.session(1, 44);
  source.session(0, 44);
  await setImmediate();
  assert.equal(
    checkout.events("begin_checkout")[0]?.banner_id,
    "home_hookah_gift"
  );
});

test("replacing a confirmed click in another tab while checkout reads it preserves the preceding promotion", async () => {
  const shared = origin();
  const source = openTab({ shared });
  const checkout = openTab({ shared });
  source.trackPromotionClick("home_hookah");
  source.session(0, "000105");
  await setImmediate();
  const storage = checkout.win.localStorage;
  const read = storage.getItem;
  storage.getItem = (key) => {
    const value = read(key);
    storage.getItem = read;
    source.trackPromotionClick("home_hookah_gift");
    return value;
  };
  checkout.trackCommerceEvent("purchase", receipt);
  checkout.session(0, 105);
  await setImmediate();
  assert.equal(checkout.events("purchase")[0]?.banner_id, "home_hookah");
});

test("an unanswered session lookup falls back once, including when leaving the page", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const leaving of [false, true]) {
    const tab = openTab();
    tab.trackPromotionClick("home_hookah");
    tab.trackCommerceEvent("purchase", receipt);
    if (leaving) tab.win.dispatchEvent(new Event("pagehide"));
    else t.mock.timers.tick(2000);
    assert.deepEqual(tab.events("purchase"), [{ ...receipt, send_to: id }]);
    tab.session(0, 113);
    tab.session(1, 113);
    t.mock.timers.tick(2000);
    await setImmediate();
    assert.equal(tab.events("purchase").length, 1);
  }
});

test("a suspended tab cannot apply session confirmations that arrive after the deadline", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100 });
  const tab = openTab();
  tab.trackPromotionClick("home_hookah");
  tab.trackCommerceEvent("purchase", receipt);
  t.mock.timers.setTime(2200);
  tab.session(0, 100);
  tab.session(1, 100);
  await setImmediate();
  assert.deepEqual(tab.events("purchase"), [{ ...receipt, send_to: id }]);
});

test("missing session IDs cannot match and throwing SDK calls leave commerce usable", async () => {
  const tab = openTab();
  tab.trackPromotionClick("home_hookah");
  tab.trackCommerceEvent("purchase", receipt);
  tab.session(0, undefined);
  tab.session(1, " ");
  await setImmediate();
  assert.deepEqual(tab.events("purchase"), [{ ...receipt, send_to: id }]);
  const queue = tab.win.gtag;
  tab.win.gtag = function (...args) {
    if (args[0] === "get") throw new Error("SDK unavailable");
    queue(...args);
  };
  tab.trackCommerceEvent("purchase", { ...receipt, transaction_id: "75" });
  await setImmediate();
  assert.equal(tab.events("purchase")[1]?.transaction_id, "75");
  tab.win.gtag = () => {
    throw new Error("Tag blocked");
  };
  assert.doesNotThrow(() => {
    tab.trackPromotionClick("home_ginger_lemonade");
    tab.trackCommerceEvent("purchase", receipt);
  });
});

test("blocked storage still permits confirmed attribution in the current document", async () => {
  const tab = openTab({ blockedStorage: true });
  tab.trackPromotionClick("home_ginger_lemonade");
  tab.trackCommerceEvent("purchase", receipt);
  tab.session(0, "42");
  tab.session(1, 42);
  await setImmediate();
  assert.equal(tab.events("purchase")[0].banner_id, "home_ginger_lemonade");
});

test("SSR, the development gate and a missing measurement ID safely skip tracking", () => {
  for (const options of [
    { ssr: true },
    { env: { NEXT_PUBLIC_NODE_ENV: "dev" } },
    { env: { NEXT_PUBLIC_MEASUREMENT_ID: "" } }
  ]) {
    const tab = openTab(options);
    tab.trackPromotionClick("home_hookah_gift");
    tab.trackCommerceEvent("purchase", receipt);
    if (!options.ssr) {
      tab.mountTag();
      assert.deepEqual(tab.scripts, []);
    }
    assert.deepEqual(tab.calls(), []);
  }
});

test("part list events share the commerce destination and preserve the SKU and list position", () => {
  const tab = openTab();
  const items = [
    { item_id: "10-small-ring", item_name: "Small ring", index: 0 },
    { item_id: "12-large-ring", item_name: "Large ring", index: 1 }
  ];
  tab.trackPartList("view_item_list", items);
  tab.trackPartList("select_item", [items[1]]);
  for (const [event, expected] of [
    ["view_item_list", items],
    ["select_item", [items[1]]]
  ]) {
    assert.deepEqual(tab.events(event), [
      {
        item_list_id: "compatible_parts",
        items: expected,
        send_to: id
      }
    ]);
  }
});

test("part list events carry a custom list name when one is given", () => {
  const tab = openTab();
  const items = [{ item_id: "706-swipe", item_name: "Swipe", index: 0 }];
  tab.trackPartList("view_item_list", items, "companions_pdp");
  assert.deepEqual(tab.events("view_item_list"), [
    {
      item_list_id: "companions_pdp",
      items,
      send_to: id
    }
  ]);
});

test("part impressions use the visible space between the product bars", () => {
  let barHeight = 76;
  let rowTop = 820;
  const row = {};
  const bars = {
    "[data-store-header]": { getBoundingClientRect: () => ({ height: 81 }) },
    "[data-product-actions]": {
      getBoundingClientRect: () => ({ height: barHeight })
    }
  };
  const document = Object.assign(new EventTarget(), {
    querySelector: (selector) => bars[selector] ?? null
  });
  let observer;
  class IntersectionObserver {
    constructor(callback, { rootMargin }) {
      const [top, , bottom] = rootMargin.split(" ").map(parseFloat);
      this.sample = () => {
        const height =
          Math.min(844 + bottom, rowTop + 60) - Math.max(-top, rowTop);
        callback([{ intersectionRatio: Math.max(0, height) / 60 }], this);
      };
      observer = this;
    }
    observe(target) {
      assert.equal(target, row);
    }
    disconnect() {}
  }
  let reflow;
  class ResizeObserver {
    constructor(callback) {
      reflow = callback;
    }
    observe() {}
    disconnect() {}
  }
  const context = createContext({
    document,
    window: new EventTarget(),
    IntersectionObserver,
    ResizeObserver,
    AbortController
  });
  const load = createLoader({}, (code, options) =>
    runInContext(code, context, options)
  );
  const { observePartRows } = load(
    resolve(src, "componets/organisms/CompatibleParts/observePartRows.ts")
  );
  let impressions = 0;
  const stop = observePartRows({ children: [row] }, () => impressions++);
  observer.sample();
  assert.equal(impressions, 0, "covered by the purchase bar");
  rowTop = 15;
  observer.sample();
  assert.equal(impressions, 0, "covered by the header");

  const previous = observer;
  barHeight = 166;
  rowTop = 678;
  reflow();
  previous.sample();
  observer.sample();
  assert.equal(impressions, 0, "touching the enlarged purchase bar");
  rowTop--;
  observer.sample();
  observer.sample();
  assert.equal(impressions, 1, "one pixel of the first row is exposed");
  stop();
});

test("the production host guard accepts only the storefront domains outside Vercel previews", () => {
  const context = createContext({ process: { env: {} } });
  const load = createLoader({}, (source, options) =>
    runInContext(source, context, options)
  );
  const { isProductionHost } = load(resolve(src, "lib/googleTag.ts"));
  for (const [hostname, vercelEnv, expected] of [
    ["hookahstore.com.ua", undefined, true],
    ["www.hookahstore.com.ua", undefined, true],
    ["HookahStore.com.ua.", undefined, true],
    ["hookahstore.com.ua", "production", true],
    ["hookahstore.com.ua", "preview", false],
    ["hookahstore.com.ua", "development", false],
    ["hookah-git-feature-team.vercel.app", "preview", false],
    ["hookah-abc123-team.vercel.app", "production", false],
    ["localhost", undefined, false],
    ["127.0.0.1", undefined, false],
    ["hookahstore.com.ua.evil.test", undefined, false],
    ["shop.hookahstore.com.ua", undefined, false]
  ]) {
    assert.equal(
      isProductionHost(hostname, vercelEnv),
      expected,
      `${hostname} (${vercelEnv})`
    );
  }
});

test("previews, localhost and deployment URLs never load the tag or queue events", () => {
  for (const options of [
    { host: "localhost" },
    { host: "hookah-git-feature-team.vercel.app" },
    { host: "hookah-abc123-team.vercel.app" },
    { env: { NEXT_PUBLIC_VERCEL_ENV: "preview" } }
  ]) {
    const tab = openTab(options);
    tab.mountTag();
    tab.trackPromotionClick("home_hookah_gift");
    tab.trackSearch("blueberry");
    tab.trackCommerceEvent("purchase", receipt);
    assert.deepEqual(tab.scripts, [], JSON.stringify(options));
    assert.equal(tab.win.dataLayer, undefined, JSON.stringify(options));
  }
  const live = openTab({
    host: "www.hookahstore.com.ua",
    env: { NEXT_PUBLIC_VERCEL_ENV: "production" }
  });
  live.mountTag();
  live.trackCommerceEvent("purchase", receipt);
  assert.equal(live.scripts.length, 1);
  assert.equal(live.events("purchase").length, 1);
});

const posthogEnv = {
  NEXT_PUBLIC_VERCEL_ENV: "production",
  NEXT_PUBLIC_POSTHOG_KEY: "phc_test"
};

test("PostHog loads only on the production storefront host with a key", async () => {
  for (const options of [
    { host: "localhost", env: { NEXT_PUBLIC_POSTHOG_KEY: "phc_test" } },
    {
      host: "hookah-git-feature-team.vercel.app",
      env: { NEXT_PUBLIC_POSTHOG_KEY: "phc_test" }
    },
    { env: { ...posthogEnv, NEXT_PUBLIC_VERCEL_ENV: "preview" } },
    { host: "hookah-abc123-team.vercel.app", env: posthogEnv },
    { env: { ...posthogEnv, NEXT_PUBLIC_NODE_ENV: "dev" } },
    { env: { NEXT_PUBLIC_VERCEL_ENV: "production" } },
    { ssr: true, env: posthogEnv }
  ]) {
    const tab = openTab(options);
    await tab.mountPostHog();
    tab.trackSearch("blueberry");
    assert.deepEqual(
      tab.posthog,
      { inits: [], captured: [] },
      JSON.stringify(options)
    );
  }
  const live = openTab({ host: "www.hookahstore.com.ua", env: posthogEnv });
  await live.mountPostHog();
  await live.mountPostHog();
  assert.equal(live.posthog.inits.length, 1);
  assert.equal(live.posthog.inits[0].key, "phc_test");
  assert.equal(live.posthog.inits[0].config.api_host, "/ingest");
});

test("PostHog skips the surveys bundle and records a session from the first interaction", async () => {
  const tab = openTab({ env: posthogEnv });
  await tab.mountPostHog();
  const [{ config }] = tab.posthog.inits;
  assert.equal(config.disable_surveys, true);
  assert.equal(config.disable_session_recording, true);
  assert.equal(tab.recordings.started, 0);
  tab.win.dispatchEvent(new Event("scroll"));
  tab.win.dispatchEvent(new Event("pointerdown"));
  tab.win.dispatchEvent(new Event("keydown"));
  assert.equal(tab.recordings.started, 1);
});

test("an interaction before PostHog loads starts the recording as soon as it loads", async () => {
  const tab = openTab({ env: posthogEnv });
  const idle = [];
  tab.win.requestIdleCallback = (callback) => idle.push(callback);
  await tab.mountPostHog();
  tab.win.dispatchEvent(new Event("touchstart"));
  assert.deepEqual(tab.posthog.inits, []);
  assert.equal(tab.recordings.started, 0);
  for (const callback of idle.splice(0)) callback();
  await setImmediate();
  assert.equal(tab.posthog.inits.length, 1);
  assert.equal(tab.recordings.started, 1);
  tab.win.dispatchEvent(new Event("touchstart"));
  assert.equal(tab.recordings.started, 1);
});

test("a recorder that fails to start loses no PostHog events", async () => {
  const early = openTab({ env: posthogEnv, recorderFails: true });
  const idle = [];
  early.win.requestIdleCallback = (callback) => idle.push(callback);
  early.win.location = new URL("https://hookahstore.com.ua/uk?gclid=abc");
  await early.mountPostHog();
  early.win.dispatchEvent(new Event("scroll"));
  early.win.location = new URL("https://hookahstore.com.ua/uk/tobacco");
  early.trackCommerceEvent("view_item", basket);
  for (const callback of idle.splice(0)) callback();
  await setImmediate();
  early.trackSearch("mint");
  assert.equal(early.recordings.started, 1);
  assert.deepEqual(
    early.posthog.captured.map(([event]) => event),
    ["$pageview", "view_item", "search"]
  );

  const late = openTab({ env: posthogEnv, recorderFails: true });
  await late.mountPostHog();
  late.win.dispatchEvent(new Event("pointerdown"));
  late.trackSearch("mint");
  assert.equal(late.recordings.started, 1);
  assert.deepEqual(
    late.posthog.captured.map(([event]) => event),
    ["search"]
  );
});

test("PostHog receives commerce events sent before and after it loads", async () => {
  const tab = openTab({ env: posthogEnv });
  tab.trackCommerceEvent("view_item", basket);
  assert.deepEqual(tab.posthog.captured, []);
  await tab.mountPostHog();
  tab.trackCommerceEvent("purchase", receipt);
  tab.trackSearch("mint");
  assert.deepEqual(
    tab.posthog.captured.map(([event]) => event),
    ["view_item", "purchase", "search"]
  );
  const [, purchase] = tab.posthog.captured[1];
  assert.equal(purchase.transaction_id, "74");
  assert.equal(purchase.value, 640);
  assert.equal(purchase.currency, "UAH");
  assert.deepEqual(purchase.items, basket.items);
  assert.deepEqual(tab.posthog.captured[2][1], { search_term: "mint" });
});

test("queued PostHog events keep the time they happened", async () => {
  const tab = openTab({ env: posthogEnv });
  tab.trackCommerceEvent("view_item", basket);
  const queuedAt = Date.now();
  await new Promise((done) => setTimeout(done, 20));
  await tab.mountPostHog();
  const [[, , timestamp]] = tab.posthog.captured;
  assert.ok(timestamp instanceof Date);
  assert.ok(Math.abs(timestamp.getTime() - queuedAt) < 15);
});

test("a failed PostHog load is retried by the next event", async () => {
  const tab = openTab({ env: posthogEnv, posthogFailCount: 1 });
  await tab.mountPostHog();
  assert.equal(tab.posthog.inits.length, 1);
  tab.trackSearch("grape");
  await setImmediate();
  assert.equal(tab.posthog.inits.length, 2);
  assert.deepEqual(
    tab.posthog.captured.map(([event]) => event),
    ["search"]
  );
});

test("PostHog records the landing page with its campaign when the route changed before it loaded", async () => {
  const tab = openTab({ env: posthogEnv });
  tab.win.location = new URL(
    "https://hookahstore.com.ua/uk/kalyany?utm_source=google&gclid=abc&q=x"
  );
  const { rememberLanding, loadPostHog } = tab.posthogApi();
  rememberLanding();
  tab.win.location = new URL("https://hookahstore.com.ua/uk/kalyany/alpha");
  loadPostHog();
  await setImmediate();
  const [[event, properties, timestamp]] = tab.posthog.captured;
  assert.equal(event, "$pageview");
  assert.deepEqual(properties, {
    $current_url:
      "https://hookahstore.com.ua/uk/kalyany?utm_source=google&gclid=abc&q=x",
    $pathname: "/uk/kalyany",
    utm_source: "google",
    gclid: "abc"
  });
  assert.ok(timestamp instanceof Date);
});

test("PostHog adds no landing page view when the route did not change", async () => {
  const tab = openTab({ env: posthogEnv });
  await tab.mountPostHog();
  assert.deepEqual(tab.posthog.captured, []);
});

test("PostHog receives banner clicks", async () => {
  const tab = openTab({ env: posthogEnv });
  await tab.mountPostHog();
  tab.trackPromotionClick("home_unltd");
  assert.deepEqual(tab.posthog.captured[0].slice(0, 2), [
    "select_promotion",
    {
      banner_id: "home_unltd",
      promotion_id: "home_unltd",
      promotion_name: "UNLTD bowls",
      creative_slot: "hero_3"
    }
  ]);
});

test("PostHog events do not depend on the Google tag", async () => {
  const tab = openTab({
    env: { ...posthogEnv, NEXT_PUBLIC_MEASUREMENT_ID: "" }
  });
  await tab.mountPostHog();
  tab.trackCommerceEvent("begin_checkout", {
    ...basket,
    checkout_entry: "mini_cart"
  });
  assert.deepEqual(tab.calls(), []);
  assert.equal(tab.posthog.captured[0][1].checkout_entry, "mini_cart");
});

test("view_item keeps brand, category and variant and drops unknown fields", () => {
  const tab = openTab();
  const item = {
    item_id: "303-alpha-black",
    item_name: "Alpha X",
    item_brand: "Alpha Hookah",
    item_category: "hookah",
    item_variant: "Black",
    price: 8550,
    quantity: 1
  };
  tab.trackCommerceEvent("view_item", {
    currency: "UAH",
    value: 8550,
    items: [{ ...item, numberOf: 2 }]
  });
  assert.deepEqual(tab.events("view_item"), [
    { currency: "UAH", value: 8550, items: [item], send_to: id }
  ]);
});

test("companion list events also reach PostHog when asked, other part lists stay GA only", async () => {
  const tab = openTab({ env: posthogEnv });
  await tab.mountPostHog();
  const items = [{ item_id: "20-coal", item_name: "Coal", index: 0 }];
  tab.trackPartList("view_item_list", items, "compatible_parts");
  tab.trackPartList("view_item_list", items, "companions_cart_page", {
    posthog: true
  });
  tab.trackPartList("select_item", items, "companions_cart", {
    posthog: true
  });
  assert.deepEqual(
    tab.posthog.captured.map((call) => call.slice(0, 2)),
    [
      ["view_item_list", { item_list_id: "companions_cart_page", items }],
      ["select_item", { item_list_id: "companions_cart", items }]
    ]
  );
  assert.equal(tab.events("view_item_list").length, 2);
});
