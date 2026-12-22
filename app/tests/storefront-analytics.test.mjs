import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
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
  importFails = false,
  persistenceFails = false,
  sessionStarted,
  recorderFails = false
} = {}) => {
  const win = Object.assign(new EventTarget(), {
    location: new URL(`https://${host}/uk`),
    setTimeout,
    clearTimeout,
    requestIdleCallback: (callback) => callback()
  });
  const scripts = [];
  const document = {
    title: "Landing",
    referrer: "https://search.example/",
    readyState: "complete",
    createElement: () => ({ remove() {} }),
    head: { appendChild: (script) => scripts.push(script) }
  };
  const navigate = (_, __, url) => {
    win.location = new URL(url, win.location);
  };
  win.history = { pushState: navigate, replaceState: navigate };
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
  const registered = {};
  const session = {};
  const historyConfig = [];
  const imports = [];
  const recordings = { started: 0 };
  const posthogFailures = { count: posthogFailCount };
  const context = createContext({
    ...(ssr ? {} : { window: win, document }),
    Date,
    URL,
    setTimeout,
    clearTimeout,
    process: { env: { NEXT_PUBLIC_MEASUREMENT_ID: id, ...env } }
  });
  const effects = [];
  const react = appRequire("react");
  const load = createLoader(
    {
      react: { ...react, useEffect: (effect) => effects.push(effect) },
      "next/script": (props) => {
        scripts.push(props);
        return null;
      },
      get "posthog-js"() {
        imports.push("posthog-js");
        if (importFails && imports.length === 1)
          throw new Error("Chunk failed");
        return {
          __esModule: true,
          default: {
            init: (key, config) => {
              posthog.inits.push({ key, config });
              if (posthogFailures.count > 0) {
                posthogFailures.count--;
                throw new Error("chunk failed");
              }
            },
            register_once: (props) => {
              if (persistenceFails) throw new Error("Storage blocked");
              for (const key in props)
                registered[key] ??= structuredClone(props[key]);
            },
            register: (props) =>
              Object.assign(registered, structuredClone(props)),
            register_for_session: (props) =>
              Object.assign(session, structuredClone(props)),
            sessionManager: {
              checkAndGetSessionAndWindowId: () => ({
                sessionId: "current",
                sessionStartTimestamp: sessionStarted ?? Date.now()
              })
            },
            set_config: (config) => historyConfig.push(structuredClone(config)),
            capture: (event, properties, options) => {
              if (event === "$pageview") properties.title = document.title;
              posthog.inits.at(-1).config.before_send?.({ event, properties });
              posthog.captured.push([
                event,
                structuredClone(properties),
                options?.timestamp
              ]);
            },
            startSessionRecording: () => {
              recordings.started++;
              if (recorderFails) throw new Error("recorder failed");
            }
          }
        };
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
    document,
    registered,
    sessionProps: session,
    historyConfig,
    imports,
    async interact(type = "pointerdown") {
      win.dispatchEvent(new Event(type));
      await setImmediate();
    },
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

const landing = {
  page_location: "https://hookahstore.com.ua/uk",
  page_referrer: "https://search.example/",
  page_title: "Landing",
  send_to: id
};

test("a click before mount queues the landing view before the selection", () => {
  const tab = openTab();
  tab.trackPromotionClick("home_hookah_gift");
  tab.win.location.pathname = "/uk/tobacco";
  tab.mountTag();
  tab.mountTag();
  assert.deepEqual(
    tab.calls().map(([cmd, name]) => (cmd === "event" ? name : cmd)),
    ["js", "config", "page_view", "select_promotion", "get", "page_view"]
  );
  assert.ok(
    Array.from(tab.win.dataLayer).every(
      (entry) => Object.prototype.toString.call(entry) === "[object Arguments]"
    )
  );
  assert.deepEqual(structuredClone(tab.calls()[1]), [
    "config",
    id,
    { send_page_view: false }
  ]);
  assert.deepEqual(tab.events("page_view")[0], landing);
  assert.equal(
    tab.events("select_promotion")[0].page_location,
    landing.page_location
  );
  assert.deepEqual(tab.scripts, []);
});

test("a direct purchase goes straight to the tag, even if the SDK never loads", () => {
  const tab = openTab();
  tab.mountTag();
  tab.trackCommerceEvent("purchase", receipt);
  tab.trackPromotionClick("home_hookah");
  assert.deepEqual(tab.events("purchase"), [{ ...receipt, ...landing }]);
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
  assert.deepEqual(tab.events("purchase"), [{ ...receipt, ...landing }]);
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
      ...landing,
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
  assert.deepEqual(reloaded.events("purchase"), [{ ...receipt, ...landing }]);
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
    assert.deepEqual(tab.events("purchase"), [{ ...receipt, ...landing }]);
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
  assert.deepEqual(tab.events("purchase"), [{ ...receipt, ...landing }]);
});

test("missing session IDs cannot match and throwing SDK calls leave commerce usable", async () => {
  const tab = openTab();
  tab.trackPromotionClick("home_hookah");
  tab.trackCommerceEvent("purchase", receipt);
  tab.session(0, undefined);
  tab.session(1, " ");
  await setImmediate();
  assert.deepEqual(tab.events("purchase"), [{ ...receipt, ...landing }]);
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
      tab.win.dispatchEvent(new Event("scroll"));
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
        ...landing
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
      ...landing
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
    tab.win.dispatchEvent(new Event("keydown"));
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
  live.win.dispatchEvent(new Event("scroll"));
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
    await tab.interact();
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
  await live.interact();
  assert.equal(live.posthog.inits.length, 1);
  assert.equal(live.posthog.inits[0].key, "phc_test");
  assert.equal(live.posthog.inits[0].config.api_host, "/ingest");
});

const signals = ["pointerdown", "keydown", "touchstart", "scroll"];
test("only the first interaction starts both loaders and the recorder, once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  for (const type of signals) {
    const tab = openTab({ env: posthogEnv });
    tab.mountTag();
    await tab.mountPostHog();
    tab.win.dispatchEvent(new Event("load"));
    t.mock.timers.tick(60000);
    await setImmediate();
    assert.deepEqual(tab.scripts, []);
    assert.deepEqual(tab.imports, []);
    assert.equal(tab.recordings.started, 0);
    for (const event of signals)
      assert.equal(getEventListeners(tab.win, event).length, 1);
    tab.win.dispatchEvent(new Event(type));
    assert.equal(
      tab.scripts[0]?.src,
      `https://www.googletagmanager.com/gtag/js?id=${id}`
    );
    for (const event of signals) {
      assert.equal(getEventListeners(tab.win, event).length, 0);
      tab.win.dispatchEvent(new Event(event));
    }
    tab.mountTag();
    await tab.mountPostHog();
    await tab.interact();
    assert.equal(tab.scripts.length, 1);
    assert.equal(tab.imports.length, 1);
    assert.equal(tab.recordings.started, 1);
    const [{ config }] = tab.posthog.inits;
    assert.equal(config.disable_surveys, true);
    assert.equal(config.disable_session_recording, true);
    assert.equal(config.capture_pageview, false);
    assert.deepEqual(tab.historyConfig, [
      { capture_pageview: { path: true, search: true } }
    ]);
    assert.deepEqual(tab.events("page_view"), [landing]);
    assert.deepEqual(
      tab.posthog.captured.map(([name]) => name),
      ["$pageview"]
    );
  }
});

test("both queues replay every early page with its own URL and events, then hand off history", async () => {
  const tab = openTab({
    env: posthogEnv,
    blockedStorage: true,
    recorderFails: true
  });
  const campaign = {
    utm_source: "google",
    utm_medium: "cpc",
    utm_id: "123",
    gclid: "a",
    gbraid: "b",
    wbraid: "c",
    fbclid: "d",
    ttclid: "e"
  };
  const first =
    "https://hookahstore.com.ua/uk?" + new URLSearchParams(campaign);
  const second = "https://hookahstore.com.ua/uk/product";
  const third = second + "?variant=2";
  tab.win.location = new URL(first);
  tab.mountTag();
  await tab.mountPostHog();
  tab.trackPartList("view_item_list", [], "companions_cart", { posthog: true });
  tab.win.dispatchEvent(new Event("pointerdown"));
  tab.trackPromotionClick("home_unltd");
  tab.document.title = "Product";
  tab.win.history.pushState({}, "", second);
  tab.win.history.replaceState({}, "", second);
  tab.trackSearch("mint");
  tab.win.history.replaceState({}, "", third);
  await setImmediate();
  tab.scripts[0].onload();
  tab.win.history.pushState({}, "", "/uk/cart");
  tab.trackSearch("coal");
  assert.deepEqual(tab.events("page_view"), [
    { ...landing, page_location: first },
    {
      ...landing,
      page_location: second,
      page_referrer: first,
      page_title: "Product"
    },
    {
      ...landing,
      page_location: third,
      page_referrer: second,
      page_title: "Product"
    }
  ]);
  assert.deepEqual(tab.events("search"), [
    {
      ...landing,
      page_location: second,
      page_referrer: first,
      page_title: "Product",
      search_term: "mint"
    },
    { send_to: id, search_term: "coal" }
  ]);
  const names = ["view_item_list", "select_promotion", "search"];
  assert.deepEqual(
    tab
      .calls()
      .filter(([cmd]) => cmd === "event")
      .map(([, name]) => name),
    [
      "page_view",
      names[0],
      names[1],
      "page_view",
      names[2],
      "page_view",
      "search"
    ]
  );
  assert.equal(tab.recordings.started, 1);
  assert.deepEqual(
    tab.posthog.captured.map(([name, props]) => [name, props.$current_url]),
    [
      ["$pageview", first],
      [names[0], first],
      [names[1], first],
      ["$pageview", second],
      [names[2], second],
      ["$pageview", third],
      ["search", undefined]
    ]
  );
  const [, view, at] = tab.posthog.captured[0];
  assert.ok(at instanceof Date);
  assert.equal(view.title, "Landing");
  assert.equal(view.$pathname, "/uk");
  assert.equal(tab.posthog.captured[3][1].$prev_pageview_pathname, "/uk");
  assert.equal(view.$referrer, landing.page_referrer);
  for (const key of Object.keys(campaign))
    assert.equal(view[key], campaign[key]);
  const props = { u: first, r: landing.page_referrer };
  assert.deepEqual(tab.registered.$initial_person_info, props);
  assert.deepEqual(tab.registered.$client_session_props, {
    sessionId: "current",
    props
  });
  assert.deepEqual(tab.sessionProps, campaign);
});

test("load completion checks the final URL even if history cannot be instrumented", async () => {
  const tab = openTab({ env: posthogEnv });
  Object.freeze(tab.win.history);
  tab.mountTag();
  await tab.mountPostHog();
  tab.win.dispatchEvent(new Event("pointerdown"));
  tab.win.history.pushState({}, "", "/uk/product");
  tab.scripts[0].onload();
  await setImmediate();
  assert.deepEqual(
    tab.events("page_view").map((p) => p.page_location),
    [landing.page_location, "https://hookahstore.com.ua/uk/product"]
  );
  assert.deepEqual(
    tab.posthog.captured.map(([, p]) => p.$pathname),
    ["/uk", "/uk/product"]
  );
});

test("a previous session entry survives back navigation and blocked attribution storage cannot stop replay", async () => {
  for (const persistenceFails of [false, true]) {
    const tab = openTab({
      env: posthogEnv,
      sessionStarted: 1,
      persistenceFails
    });
    tab.mountTag();
    await tab.mountPostHog();
    tab.win.dispatchEvent(new Event("scroll"));
    tab.win.history.pushState({}, "", "/uk/product");
    tab.win.location.pathname = "/uk";
    tab.win.dispatchEvent(new Event("popstate"));
    tab.win.history.pushState({}, "", "/uk/cart");
    tab.trackCommerceEvent("purchase", receipt);
    await setImmediate();
    assert.deepEqual(
      tab.events("page_view").map((p) => new URL(p.page_location).pathname),
      ["/uk", "/uk/product", "/uk", "/uk/cart"]
    );
    assert.deepEqual(
      tab.posthog.captured.map(([name, p]) => [name, p.$pathname]),
      [
        ["$pageview", "/uk"],
        ["$pageview", "/uk/product"],
        ["$pageview", "/uk"],
        ["$pageview", "/uk/cart"],
        ["purchase", "/uk/cart"]
      ]
    );
    assert.equal(tab.registered.$client_session_props, undefined);
    assert.equal(tab.recordings.started, 1);
    assert.equal(tab.historyConfig.length, 1);
  }
});

test("a rejected import retries without leaving another interaction listener behind", async () => {
  const tab = openTab({ env: posthogEnv, importFails: true });
  await tab.mountPostHog();
  await tab.interact();
  assert.equal(tab.posthog.inits.length, 0);
  tab.trackSearch("mint");
  await setImmediate();
  assert.deepEqual(
    tab.posthog.captured.map(([name]) => name),
    ["$pageview", "search"]
  );
  for (const type of signals)
    assert.equal(getEventListeners(tab.win, type).length, 0);
});

test("failed loads keep pending events and retry on another interaction", async () => {
  const tab = openTab({ env: posthogEnv, posthogFailCount: 1 });
  tab.mountTag();
  await tab.mountPostHog();
  tab.trackCommerceEvent("view_item", basket);
  await tab.interact();
  tab.scripts[0].onerror();
  assert.equal(tab.imports.length, 1);
  assert.equal(tab.recordings.started, 0);
  await tab.interact("scroll");
  assert.equal(tab.scripts.length, 2);
  assert.equal(tab.imports.length, 2);
  assert.equal(tab.recordings.started, 1);
  assert.equal(tab.events("page_view").length, 1);
  assert.deepEqual(
    tab.posthog.captured.map(([event]) => event),
    ["$pageview", "view_item"]
  );
});

test("a failed PostHog load is retried by the next event without reloading Google", async () => {
  const tab = openTab({ env: posthogEnv, posthogFailCount: 1 });
  tab.mountTag();
  await tab.mountPostHog();
  await tab.interact();
  assert.equal(tab.posthog.inits.length, 1);
  tab.trackSearch("grape");
  await setImmediate();
  assert.equal(tab.posthog.inits.length, 2);
  assert.deepEqual(
    tab.posthog.captured.map(([event]) => event),
    ["$pageview", "search"]
  );
  await tab.interact();
  assert.equal(tab.scripts.length, 1);
  assert.equal(tab.imports.length, 2);
});

test("queued PostHog events keep their timestamps and payloads across a long wait", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100 });
  const tab = openTab({ env: posthogEnv });
  tab.trackCommerceEvent("view_item", basket);
  assert.deepEqual(tab.posthog.captured, []);
  await tab.mountPostHog();
  t.mock.timers.setTime(10000);
  for (let i = 0; i < 55; i++) tab.trackSearch(String(i));
  tab.trackCommerceEvent("purchase", receipt);
  await tab.interact();
  tab.trackSearch("mint");
  const [view, product, ...rest] = tab.posthog.captured;
  assert.equal(view[0], "$pageview");
  assert.equal(product[0], "view_item");
  assert.equal(product[2].getTime(), 100);
  assert.deepEqual(
    rest.slice(0, 55).map(([, data]) => data.search_term),
    Array.from({ length: 55 }, (_, i) => String(i))
  );
  const [name, purchase, at] = rest[55];
  assert.equal(name, "purchase");
  assert.equal(at.getTime(), 10000);
  assert.equal(purchase.transaction_id, "74");
  assert.equal(purchase.value, 640);
  assert.equal(purchase.currency, "UAH");
  assert.deepEqual(purchase.items, basket.items);
  assert.deepEqual(rest[56]?.[1], { search_term: "mint" });
});

test("PostHog receives banner clicks", async () => {
  const tab = openTab({ env: posthogEnv });
  await tab.mountPostHog();
  await tab.interact();
  tab.trackPromotionClick("home_unltd");
  assert.deepEqual(tab.posthog.captured[1].slice(0, 2), [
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
  await tab.interact();
  tab.trackCommerceEvent("begin_checkout", {
    ...basket,
    checkout_entry: "mini_cart"
  });
  assert.deepEqual(tab.calls(), []);
  assert.equal(tab.posthog.captured[1][1].checkout_entry, "mini_cart");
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
    { currency: "UAH", value: 8550, items: [item], ...landing }
  ]);
});

test("companion list events also reach PostHog when asked, other part lists stay GA only", async () => {
  const tab = openTab({ env: posthogEnv });
  await tab.mountPostHog();
  await tab.interact();
  const items = [{ item_id: "20-coal", item_name: "Coal", index: 0 }];
  tab.trackPartList("view_item_list", items, "compatible_parts");
  tab.trackPartList("view_item_list", items, "companions_cart_page", {
    posthog: true
  });
  tab.trackPartList("select_item", items, "companions_cart", {
    posthog: true
  });
  assert.deepEqual(
    tab.posthog.captured.slice(1).map((call) => call.slice(0, 2)),
    [
      ["view_item_list", { item_list_id: "companions_cart_page", items }],
      ["select_item", { item_list_id: "companions_cart", items }]
    ]
  );
  assert.equal(tab.events("view_item_list").length, 2);
});
