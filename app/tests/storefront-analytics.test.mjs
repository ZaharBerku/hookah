import assert from "node:assert/strict";
import { getEventListeners } from "node:events";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { setImmediate } from "node:timers/promises";
import { createContext, runInContext } from "node:vm";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { CAMPAIGN_PARAMS, CAMPAIGN_PARAM_ALIASES } = appRequire(
  "@posthog/browser-common/utils/event-utils"
);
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
  withoutDocument = false,
  host = "hookahstore.com.ua",
  posthogFailCount = 0,
  importFails = false,
  persistenceFails = false,
  sessionStarted,
  realSdk = false,
  disk,
  recorderFails = false
} = {}) => {
  const win = Object.assign(new EventTarget(), {
    location: new URL(`https://${host}/uk`),
    setTimeout,
    clearTimeout,
    requestIdleCallback: (callback) => callback()
  });
  const scripts = [];
  const document = Object.assign(new EventTarget(), {
    visibilityState: "visible",
    title: "Landing",
    referrer: "https://search.example/",
    readyState: "complete",
    createElement: (tag) =>
      tag === "a" ? new URL(win.location.href) : { remove() {} },
    head: { appendChild: (script) => scripts.push(script) }
  });
  const navigate = (_, __, url) => {
    win.location.href = new URL(url, win.location).href;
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
    setItem: (key, value) => {
      disk?.writes.push(value);
      change(key, String(value));
    },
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
  const recordings = { started: 0, active: false };
  const posthogFailures = { count: posthogFailCount };
  const context = createContext({
    ...(ssr ? {} : { window: win, document }),
    AbortController,
    Date,
    URL,
    setTimeout,
    clearTimeout,
    process: { env: { NEXT_PUBLIC_MEASUREMENT_ID: id, ...env } }
  });
  if (withoutDocument) delete context.document;
  const effects = [];
  const react = appRequire("react");
  const load = createLoader(
    {
      react: { ...react, useEffect: (effect) => effects.push(effect) },
      "next/navigation": { usePathname: () => win.location.pathname },
      "next/script": (props) => {
        scripts.push(props);
        return null;
      },
      get "posthog-js"() {
        imports.push("posthog-js");
        if (realSdk) return loadPostHogSdk(win, document, posthog, disk);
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
            sessionPersistence: {
              register: (props) =>
                Object.assign(session, structuredClone(props)),
              register_once: (props) => {
                for (const key in props) registered[key] ??= props[key];
              }
            },
            onSessionId: (changed) => changed("current"),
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
              const { before_send: beforeSend } = posthog.inits.at(-1).config;
              const sent = beforeSend({ event, properties });
              if (!sent) return;
              posthog.captured.push([
                event,
                structuredClone(sent.properties),
                options?.timestamp,
                options?.skip_client_rate_limiting
              ]);
            },
            startSessionRecording: () => {
              recordings.started++;
              recordings.active = true;
              if (recorderFails) throw new Error("recorder failed");
            },
            stopSessionRecording: () => {
              recordings.active = false;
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
    async runEarlyScript() {
      const AgeGate = () => null;
      const { default: layout } = createLoader({
        "@/componets/molecules": {},
        "@/componets/organisms": { AgeGate },
        "@/componets/templates": {},
        "@vercel/speed-insights/next": {},
        "next-intl": {},
        "nextjs-toploader": {},
        "react-hot-toast": {},
        "next-intl/server": {
          getMessages: () => ({}),
          unstable_setRequestLocale() {}
        },
        "@/hooks/useMenuOpen": {},
        "@/lib/categoryLogos": { categoryLogos: () => [] },
        "@/lib/categoryLogosContext": {},
        "@/lib/client": {},
        "@/lib/clientMessages": { pickClientMessages: () => ({}) },
        "@/utils/helpers": { getLocale: () => "uk" },
        "@/utils/navigation": {},
        "@/utils/seo/openGraph": {}
      })(resolve(src, "app/[locale]/layout.tsx"));
      const html = await layout({ params: { locale: "uk" } });
      const body = html.props.children.find((child) => child.type === "body");
      const [gate, script] = body.props.children;
      assert.equal(gate.type, AgeGate);
      assert.equal(script.type, "script");
      runInContext(script.props.dangerouslySetInnerHTML.__html, context);
    },
    ready() {
      for (const entry of win.dataLayer)
        if (typeof entry === "function") entry();
    },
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

const eventContext = {
  page_location: "https://hookahstore.com.ua/uk",
  page_title: "Landing",
  send_to: id
};

const landing = { ...eventContext, page_referrer: "https://search.example/" };

test("a click without document or history still queues the selection", () => {
  const tab = openTab({
    withoutDocument: true,
    env: { NEXT_PUBLIC_POSTHOG_KEY: "phc_test" }
  });
  delete tab.win.history;
  assert.doesNotThrow(() => tab.trackPromotionClick("home_hookah_gift"));
  assert.equal(tab.events("select_promotion")[0].banner_id, "home_hookah_gift");
  assert.equal(tab.events("page_view").length, 0);
});

test("blocked history and document properties do not interrupt tracking", async () => {
  const tab = openTab({ env: { NEXT_PUBLIC_POSTHOG_KEY: "phc_test" } });
  const denied = {
    get() {
      throw new Error("Denied");
    }
  };
  Object.defineProperty(tab.win, "history", denied);
  Object.defineProperty(tab.document, "referrer", denied);
  Object.defineProperty(tab.document, "visibilityState", denied);
  tab.trackSearch("mint");
  await tab.mountPostHog();
  await tab.interact();
  assert.equal(tab.events("search")[0].search_term, "mint");
  assert.ok(tab.posthog.captured.some(([name]) => name === "search"));
});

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
  assert.deepEqual(tab.events("purchase"), [{ ...receipt, ...eventContext }]);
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
  assert.deepEqual(tab.events("purchase"), [{ ...receipt, ...eventContext }]);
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
      ...eventContext,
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
  assert.deepEqual(reloaded.events("purchase"), [
    { ...receipt, ...eventContext }
  ]);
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
    tab.mountTag();
    await tab.interact();
    tab.trackPromotionClick("home_hookah");
    tab.trackCommerceEvent("purchase", receipt);
    tab.ready();
    if (leaving) tab.win.dispatchEvent(new Event("pagehide"));
    else t.mock.timers.tick(2000);
    assert.deepEqual(tab.events("purchase"), [{ ...receipt, ...eventContext }]);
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
  tab.mountTag();
  await tab.interact();
  tab.trackPromotionClick("home_hookah");
  tab.trackCommerceEvent("purchase", receipt);
  tab.ready();
  t.mock.timers.setTime(2200);
  tab.session(0, 100);
  tab.session(1, 100);
  await setImmediate();
  assert.deepEqual(tab.events("purchase"), [{ ...receipt, ...eventContext }]);
});

test("missing session IDs cannot match and throwing SDK calls leave commerce usable", async () => {
  const tab = openTab();
  tab.trackPromotionClick("home_hookah");
  tab.trackCommerceEvent("purchase", receipt);
  tab.session(0, undefined);
  tab.session(1, " ");
  await setImmediate();
  assert.deepEqual(tab.events("purchase"), [{ ...receipt, ...eventContext }]);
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
      tab.win.dispatchEvent(new Event("wheel"));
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
        ...eventContext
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
      ...eventContext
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
  live.win.dispatchEvent(new Event("wheel"));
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

const signals = ["pointerdown", "keydown", "touchstart", "wheel"];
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
      { capture_pageview: "history_change" }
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
  tab.scripts[0].onload?.();
  tab.ready();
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
      ...eventContext,
      page_location: second,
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
      ["search", undefined]
    ]
  );
  const [, view, at] = tab.posthog.captured[0];
  assert.ok(at instanceof Date);
  assert.equal(view.title, "Landing");
  assert.equal(view.$pathname, "/uk");
  assert.equal(tab.posthog.captured[3][1].$prev_pageview_pathname, "/uk");
  assert.equal("$referrer" in view, false);
  for (const key of Object.keys(campaign))
    assert.equal(view[key], key === "utm_id" ? undefined : campaign[key]);
  const props = { u: first, r: landing.page_referrer };
  assert.deepEqual(tab.registered.$initial_person_info, props);
  assert.deepEqual(tab.registered.$client_session_props, {
    sessionId: "current",
    props
  });
  assert.deepEqual(
    tab.sessionProps,
    Object.fromEntries(
      CAMPAIGN_PARAMS.map((key) => [key, campaign[key] ?? null])
    )
  );
});

test("load completion checks the final URL even if history cannot be instrumented", async () => {
  const tab = openTab({ env: posthogEnv });
  Object.freeze(tab.win.history);
  tab.mountTag();
  await tab.mountPostHog();
  tab.win.dispatchEvent(new Event("pointerdown"));
  tab.win.history.pushState({}, "", "/uk/product");
  tab.scripts[0].onload?.();
  tab.ready();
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
    tab.win.dispatchEvent(new Event("wheel"));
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

test("a rejected import retries without leaving another interaction listener behind", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100 });
  const tab = openTab({ env: posthogEnv, importFails: true });
  await tab.mountPostHog();
  await tab.interact();
  assert.equal(tab.posthog.inits.length, 0);
  t.mock.timers.tick(1000);
  tab.trackSearch("mint");
  await setImmediate();
  assert.deepEqual(
    tab.posthog.captured.map(([name]) => name),
    ["$pageview", "search"]
  );
  for (const type of signals)
    assert.equal(getEventListeners(tab.win, type).length, 0);
});

test("failed loads keep pending events and retry on another interaction", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100 });
  const tab = openTab({ env: posthogEnv, posthogFailCount: 1 });
  tab.mountTag();
  await tab.mountPostHog();
  tab.trackCommerceEvent("view_item", basket);
  await tab.interact();
  tab.scripts[0].onerror();
  assert.equal(tab.imports.length, 1);
  assert.equal(tab.recordings.started, 0);
  t.mock.timers.tick(1000);
  await tab.interact("wheel");
  assert.equal(tab.scripts.length, 2);
  assert.equal(tab.imports.length, 2);
  assert.equal(tab.recordings.started, 1);
  assert.equal(tab.events("page_view").length, 1);
  assert.deepEqual(
    tab.posthog.captured.map(([event]) => event),
    ["$pageview", "view_item"]
  );
});

test("a failed PostHog load is retried by the next event without reloading Google", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100 });
  const tab = openTab({ env: posthogEnv, posthogFailCount: 1 });
  tab.mountTag();
  await tab.mountPostHog();
  await tab.interact();
  assert.equal(tab.posthog.inits.length, 1);
  t.mock.timers.tick(1000);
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
    { currency: "UAH", value: 8550, items: [item], ...eventContext }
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

/** What a browser keeps for the SDK between two pages, with every value that was ever written. */
const openDisk = () => ({ cookies: new Map(), session: new Map(), writes: [] });

function connectDisk(win, document, { cookies, session, writes }) {
  Object.defineProperty(document, "cookie", {
    get: () => [...cookies].map((pair) => pair.join("=")).join("; "),
    set(text) {
      writes.push(text);
      const [name, value] = text.split(";")[0].split(/=(.*)/);
      const expires = text.match(/expires=([^;]+)/i)?.[1];
      if (expires && Date.parse(expires) <= Date.now()) cookies.delete(name);
      else cookies.set(name, value);
    }
  });
  win.sessionStorage = {
    getItem: (key) => session.get(key) ?? null,
    setItem: (key, value) => {
      writes.push(value);
      session.set(key, String(value));
    },
    removeItem: (key) => session.delete(key)
  };
}

function loadPostHogSdk(win, document, result, disk) {
  Object.defineProperty(document, "URL", { get: () => win.location.href });
  if (disk) connectDisk(win, document, disk);
  else document.cookie = "";
  Object.assign(document, {
    documentElement: {},
    body: {},
    location: win.location,
    querySelectorAll: () => [],
    getElementsByTagName: () => []
  });
  const navigator = { userAgent: "Mozilla/5.0 Chrome/130.0", language: "en" };
  const idle = () => 0;
  const timers = disk
    ? { setTimeout, clearTimeout, setInterval, clearInterval }
    : {
        setTimeout: idle,
        clearTimeout: idle,
        setInterval: idle,
        clearInterval: idle
      };
  Object.assign(win, {
    document,
    navigator,
    screen: { width: 390, height: 844 },
    ...timers
  });
  const exports = {};
  const sandbox = createContext({
    performance,
    FormData,
    Blob,
    AbortController,
    window: win,
    document,
    navigator,
    location: win.location,
    screen: win.screen,
    Date,
    URL,
    URLSearchParams,
    crypto: globalThis.crypto,
    TextEncoder,
    exports,
    ...timers,
    fetch: async () => ({ ok: true, status: 200, json: async () => ({}) })
  });
  runInContext(readFileSync(appRequire.resolve("posthog-js"), "utf8"), sandbox);
  const sdk = exports.default;
  const init = sdk.init.bind(sdk);
  sdk.init = (key, config) =>
    init(key, {
      ...config,
      ...(!disk && { persistence: "memory" }),
      disable_external_dependency_loading: true,
      advanced_disable_flags: true,
      remote_config_refresh_interval_ms: 0,
      before_send(event) {
        const data = config.before_send(event);
        if (data)
          result.captured.push([
            data.event,
            structuredClone(data.properties),
            data.timestamp
          ]);
        return data;
      }
    });
  return exports;
}

test("scroll restoration never activates either loader", async () => {
  const tab = openTab({ env: posthogEnv });
  tab.mountTag();
  await tab.mountPostHog();
  await tab.interact("scroll");
  assert.deepEqual([tab.scripts.length, tab.imports.length], [0, 0]);
});

test("the first body script remembers every pre-hydration signal and releases its listeners", async () => {
  for (const type of signals) {
    const tab = openTab({ env: posthogEnv });
    await tab.runEarlyScript();
    await tab.interact("scroll");
    for (const name of signals)
      assert.equal(getEventListeners(tab.win, name).length, 1);
    await tab.interact(type);
    for (const name of signals)
      assert.equal(getEventListeners(tab.win, name).length, 0);
    tab.mountTag();
    await tab.mountPostHog();
    assert.deepEqual([tab.scripts.length, tab.imports.length], [1, 1]);
  }
  const tab = openTab({ env: posthogEnv });
  await tab.runEarlyScript();
  tab.mountTag();
  await tab.mountPostHog();
  assert.deepEqual([tab.scripts.length, tab.imports.length], [0, 0]);
  for (const name of signals)
    assert.equal(getEventListeners(tab.win, name).length, 1);
  await tab.interact();
  assert.deepEqual([tab.scripts.length, tab.imports.length], [1, 1]);
});

test("blocked loads back off, retry on events, and reserve the last attempt for purchase", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100 });
  const tab = openTab({ env: posthogEnv, posthogFailCount: 100 });
  tab.mountTag();
  await tab.mountPostHog();
  const attempts = () => [tab.scripts.length, tab.imports.length];
  for (let i = 0; i < 60; i++) {
    const before = tab.scripts.length;
    await tab.interact("keydown");
    if (tab.scripts.length > before) tab.scripts.at(-1).onerror();
    t.mock.timers.tick(16);
  }
  t.mock.timers.tick(39);
  tab.trackSearch("one");
  await setImmediate();
  assert.deepEqual(attempts(), [1, 1]);
  t.mock.timers.tick(1);
  tab.trackSearch("two");
  await setImmediate();
  assert.deepEqual(attempts(), [2, 2]);
  tab.scripts.at(-1).onerror();
  t.mock.timers.tick(2000);
  await tab.interact();
  tab.trackSearch("three");
  await setImmediate();
  assert.deepEqual(attempts(), [2, 2]);
  tab.trackCommerceEvent("purchase", receipt);
  await setImmediate();
  assert.deepEqual(attempts(), [3, 3]);
  tab.scripts.at(-1).onerror();
  t.mock.timers.tick(2000);
  tab.mountTag();
  await tab.mountPostHog();
  await tab.interact();
  tab.trackCommerceEvent("purchase", { ...receipt, transaction_id: "second" });
  await setImmediate();
  assert.deepEqual(attempts(), [3, 3]);
  for (const type of signals)
    assert.equal(getEventListeners(tab.win, type).length, 0);
  assert.deepEqual(
    tab.events("purchase").map((p) => p.transaction_id),
    ["74", "second"]
  );
});

test("a purchase during a failing second attempt retries immediately without another gesture", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100 });
  const tab = openTab({ env: posthogEnv, posthogFailCount: 2 });
  tab.mountTag();
  await tab.mountPostHog();
  await tab.interact();
  tab.scripts[0].onerror();
  t.mock.timers.tick(1000);
  tab.win.dispatchEvent(new Event("keydown"));
  tab.trackCommerceEvent("purchase", receipt);
  tab.scripts[1].onerror();
  await setImmediate();
  assert.deepEqual([tab.scripts.length, tab.imports.length], [3, 3]);
  assert.equal(tab.posthog.captured.at(-1)[0], "purchase");
});

test("PostHog leaves document referrer and domain to the SDK on all routes", async () => {
  const tab = openTab({ env: posthogEnv, realSdk: true });
  await tab.mountPostHog();
  tab.win.history.pushState({}, "", "/product");
  tab.trackCommerceEvent("view_item", basket);
  await tab.interact();
  assert.deepEqual(
    tab.posthog.captured.map(([, p]) => [p.$referrer, p.$referring_domain]),
    Array(3).fill([landing.page_referrer, "search.example"])
  );
});

test("only GA counts query changes, including during download", async () => {
  const tab = openTab({ env: posthogEnv, realSdk: true });
  tab.mountTag();
  await tab.mountPostHog();
  tab.win.history.pushState({}, "", "?sort=cheap");
  await tab.interact();
  tab.win.history.replaceState({}, "", landing.page_location + "?page=2");
  tab.win.history.pushState({}, "", "https://hookahstore.com.ua/product");
  await setImmediate();
  assert.equal(tab.events("page_view").length, 4);
  assert.deepEqual(
    tab.posthog.captured.map(([, p]) => p.$pathname),
    ["/uk", "/product"]
  );
});

test("history replay preserves intermediate routes, updated titles, navigation types and clean URLs", async () => {
  const tab = openTab({ env: posthogEnv });
  tab.mountTag();
  await tab.mountPostHog();
  tab.win.history.pushState({}, "", "/one#reviews");
  tab.document.title = "One";
  tab.trackSearch("one");
  tab.win.history.replaceState({}, "", "/two");
  tab.document.title = "Two";
  await setImmediate();
  tab.win.location.pathname = "/uk";
  tab.win.dispatchEvent(new Event("popstate"));
  tab.document.title = "Back";
  await tab.interact();
  assert.deepEqual(
    tab.events("page_view").map((p) => p.page_title),
    ["Landing", "One", "Two", "Back"]
  );
  assert.deepEqual(
    tab.posthog.captured.map(([, p]) => [
      p.title,
      p.navigation_type,
      p.$current_url
    ]),
    [
      ["Landing", undefined, landing.page_location],
      ["One", "pushState", "https://hookahstore.com.ua/one"],
      [undefined, undefined, "https://hookahstore.com.ua/one"],
      ["Two", "replaceState", "https://hookahstore.com.ua/two"],
      ["Back", "popstate", landing.page_location]
    ]
  );
});

test("campaign replay matches the installed SDK keys, nulls, alias priority and empty campaigns", async () => {
  for (const [search, expected] of [
    [
      "?utm_source=now&utm_id=ignored&msclkid=abc",
      { utm_source: "now", msclkid: "abc" }
    ],
    ["?utm_id=ignored&utm_source=", null],
    ["?sccid=first&ScCid=second", { sccid: "first" }],
    ["?sccid=&ScCid=second&SsCid=third", { sccid: "second" }],
    ...CAMPAIGN_PARAM_ALIASES.sccid.map((key) => [
      "?" + key + "=snap",
      { sccid: "snap" }
    ])
  ]) {
    const tab = openTab({ env: posthogEnv });
    Object.assign(tab.sessionProps, { utm_medium: "old", gclid: "before" });
    tab.win.location.search = search;
    await tab.mountPostHog();
    tab.win.history.pushState({}, "", "/product");
    await tab.interact();
    const full =
      expected &&
      Object.fromEntries(CAMPAIGN_PARAMS.map((k) => [k, expected[k] ?? null]));
    assert.deepEqual(
      tab.sessionProps,
      full ?? { utm_medium: "old", gclid: "before" }
    );
    const props = tab.posthog.captured[0][1];
    assert.equal(props.utm_id, undefined);
    for (const key of CAMPAIGN_PARAMS)
      assert.equal(props[key], full?.[key], key);
  }
});

for (const hidden of [false, true])
  test(
    "installed SDK restores the landing and campaign after 31 minutes " +
      (hidden ? "hidden" : "idle"),
    async (t) => {
      const start = 1700000000000;
      t.mock.timers.enable({ apis: ["Date"], now: start });
      const tab = openTab({ env: posthogEnv, realSdk: true });
      tab.win.location.search = "?utm_source=lab&gclid=abc";
      const url = tab.win.location.href;
      if (hidden) tab.document.visibilityState = "hidden";
      await tab.mountPostHog();
      t.mock.timers.tick(31 * 60 * 1000);
      tab.document.visibilityState = "visible";
      tab.document.dispatchEvent(new Event("visibilitychange"));
      t.mock.timers.tick(200);
      tab.win.history.pushState({}, "", "/product");
      tab.trackCommerceEvent("view_item", basket);
      await tab.interact();
      tab.trackSearch("late");
      const captured = tab.posthog.captured;
      assert.deepEqual(
        captured.map(([name]) => name),
        ["$pageview", "$pageview", "view_item", "search"]
      );
      const [, entry, time] = captured[0];
      assert.equal(time.getTime(), hidden ? start + 31 * 60 * 1000 : start);
      assert.equal(entry.$session_entry_url, url);
      assert.equal(
        entry.$session_id === captured.at(-1)[1].$session_id,
        hidden
      );
      for (const [, p] of captured)
        assert.deepEqual([p.utm_source, p.gclid], ["lab", "abc"]);
    }
  );

test("only queued checkout and purchase bypass the PostHog rate limit", async () => {
  for (const realSdk of [true, false]) {
    const tab = openTab({ env: posthogEnv, realSdk });
    await tab.mountPostHog();
    for (let i = 0; i < 105; i++) tab.trackSearch(String(i));
    tab.trackCommerceEvent("begin_checkout", {
      ...basket,
      checkout_entry: "direct"
    });
    tab.trackCommerceEvent("purchase", receipt);
    await tab.interact();
    assert.deepEqual(
      tab.posthog.captured.slice(-2).map(([name]) => name),
      ["begin_checkout", "purchase"]
    );
    if (!realSdk) {
      tab.trackCommerceEvent("purchase", receipt);
      assert.deepEqual(
        tab.posthog.captured.filter((call) => call[3]).map(([name]) => name),
        ["begin_checkout", "purchase"]
      );
    }
  }
});

test("queued GA events keep their page and title without a synthetic referrer", async () => {
  const tab = openTab();
  tab.mountTag();
  tab.win.history.pushState({}, "", "/one");
  tab.document.title = "One";
  tab.trackCommerceEvent("view_item", basket);
  tab.win.history.pushState({}, "", "/two");
  await setImmediate();
  assert.deepEqual(tab.events("view_item"), [
    {
      ...basket,
      send_to: id,
      page_title: "One",
      page_location: "https://hookahstore.com.ua/one"
    }
  ]);
  assert.equal(tab.events("page_view")[1].page_referrer, landing.page_location);
});

test("a banner lookup waits for the GA marker and holds later events in order", async (t) => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 100 });
  const tab = openTab();
  tab.mountTag();
  await tab.interact();
  tab.trackPromotionClick("home_hookah");
  t.mock.timers.tick(200);
  tab.win.history.pushState({}, "", "/product");
  tab.document.title = "Product";
  tab.trackCommerceEvent("view_item", basket);
  tab.trackPartList("view_item_list", []);
  await setImmediate();
  t.mock.timers.tick(530);
  assert.deepEqual(tab.events("view_item"), []);
  assert.deepEqual(tab.events("view_item_list"), []);
  tab.ready();
  t.mock.timers.tick(499);
  tab.session(0, 100);
  tab.session(1, 100);
  await setImmediate();
  assert.deepEqual(
    tab
      .calls()
      .filter(([cmd]) => cmd === "event")
      .map(([, name]) => name),
    [
      "page_view",
      "select_promotion",
      "page_view",
      "view_item",
      "view_item_list"
    ]
  );
  assert.deepEqual(tab.events("view_item"), [
    {
      ...basket,
      ...eventContext,
      page_location: "https://hookahstore.com.ua/product",
      page_title: "Product",
      banner_id: "home_hookah",
      promotion_id: "home_hookah",
      promotion_name: "Hookahs",
      creative_slot: "hero_4"
    }
  ]);
});

test("GA observes navigation through onload until the dataLayer marker runs", async () => {
  const tab = openTab();
  tab.mountTag();
  await tab.interact();
  tab.win.history.pushState({}, "", "/download");
  tab.scripts[0].onload?.();
  tab.win.history.pushState({}, "", "/onload");
  await Promise.resolve();
  tab.win.history.pushState({}, "", "/microtask");
  await setImmediate();
  tab.ready();
  tab.win.history.pushState({}, "", "/after-marker");
  tab.trackSearch("after");
  await setImmediate();
  assert.deepEqual(
    tab.events("page_view").map((p) => new URL(p.page_location).pathname),
    ["/uk", "/download", "/onload", "/microtask"]
  );
  assert.deepEqual(tab.events("search"), [
    { search_term: "after", send_to: id }
  ]);
});

test("a purchase after failure retries inside the cooldown even with a pending banner", async () => {
  const tab = openTab({ env: posthogEnv, posthogFailCount: 1 });
  tab.mountTag();
  await tab.mountPostHog();
  await tab.interact();
  tab.scripts[0].onerror();
  tab.trackPromotionClick("home_hookah");
  tab.trackCommerceEvent("purchase", receipt);
  await setImmediate();
  assert.deepEqual([tab.scripts.length, tab.imports.length], [2, 2]);
  tab.win.dispatchEvent(new Event("pagehide"));
  assert.deepEqual(tab.events("purchase"), [{ ...receipt, ...eventContext }]);
});

test("a failed load retries on a page view after one second without a gesture", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100 });
  const tab = openTab({ env: posthogEnv, posthogFailCount: 1 });
  tab.mountTag();
  await tab.mountPostHog();
  await tab.interact();
  tab.scripts[0].onerror();
  t.mock.timers.tick(1000);
  tab.win.history.pushState({}, "", "/one");
  await setImmediate();
  assert.deepEqual([tab.scripts.length, tab.imports.length], [2, 2]);
});

test("a purchase in the first flight uses the reserve and releases blocked queues on failure", async () => {
  const tab = openTab({ env: posthogEnv, posthogFailCount: 3 });
  tab.mountTag();
  await tab.mountPostHog();
  tab.win.dispatchEvent(new Event("pointerdown"));
  tab.trackPromotionClick("home_hookah");
  tab.trackCommerceEvent("purchase", receipt);
  tab.scripts[0].onerror();
  await setImmediate();
  assert.deepEqual([tab.scripts.length, tab.imports.length], [2, 2]);
  tab.scripts[1].onerror();
  assert.deepEqual(tab.events("purchase"), [{ ...receipt, ...eventContext }]);
  assert.equal(getEventListeners(tab.win, "pagehide").length, 0);
  for (const type of signals)
    assert.equal(getEventListeners(tab.win, type).length, 0);
});

test("the purchase reserve never arms a gesture listener or observes pages after exhaustion", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 100 });
  const tab = openTab({
    env: { ...posthogEnv, NEXT_PUBLIC_MEASUREMENT_ID: "" },
    posthogFailCount: 3
  });
  await tab.mountPostHog();
  await tab.interact();
  t.mock.timers.tick(1000);
  await tab.interact();
  tab.trackSearch("too soon");
  for (const type of signals)
    assert.equal(getEventListeners(tab.win, type).length, 0);
  tab.trackCommerceEvent("purchase", receipt);
  await setImmediate();
  assert.equal(tab.imports.length, 3);
  assert.equal(getEventListeners(tab.win, "popstate").length, 0);
  await tab.mountPostHog();
  tab.trackSearch("dropped");
  assert.equal(getEventListeners(tab.win, "popstate").length, 0);
});

test("a queued GA event keeps the title at the event even when metadata changes later", async () => {
  const tab = openTab();
  tab.mountTag();
  tab.document.title = "Updated landing";
  tab.trackPromotionClick("home_hookah");
  tab.trackCommerceEvent("view_item", basket);
  tab.document.title = "Other";
  tab.win.dispatchEvent(new Event("pagehide"));
  assert.equal(tab.events("view_item")[0].page_title, "Updated landing");
  assert.deepEqual(tab.events("page_view"), [landing]);
});

test("an early interaction can load the SDK while hidden but the landing waits for first visibility", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: 1700000000000 });
  const tab = openTab({ env: posthogEnv, realSdk: true });
  tab.document.visibilityState = "hidden";
  await tab.mountPostHog();
  await tab.interact();
  assert.equal(tab.imports.length, 1);
  assert.equal(tab.posthog.captured.length, 0);
  const [waitForVisibility] = getEventListeners(
    tab.document,
    "visibilitychange"
  );
  assert.ok(waitForVisibility);
  t.mock.timers.tick(2000);
  tab.document.visibilityState = "visible";
  tab.document.dispatchEvent(new Event("visibilitychange"));
  await setImmediate();
  assert.deepEqual(
    tab.posthog.captured.map(([name, , time]) => [name, time.getTime()]),
    [["$pageview", 1700000002000]]
  );
  assert.equal(
    getEventListeners(tab.document, "visibilitychange").includes(
      waitForVisibility
    ),
    false
  );
});

const shop = "https://hookahstore.com.ua";
const privatePages = [
  "/uk/account",
  "/ru/account/profile",
  "/uk/orders",
  "/ru/cart/checkout"
];

test("private pages are never recorded, and public ones only after the private page left the screen", async () => {
  for (const path of privatePages) {
    const tab = openTab({ env: posthogEnv });
    const push = (address) => tab.win.history.pushState({}, "", address);
    const back = (address) => {
      tab.win.location.href = shop + address;
      tab.win.dispatchEvent(new Event("popstate"));
    };
    tab.win.location.href = shop + path;
    await tab.mountPostHog();
    await tab.interact();
    assert.equal(tab.recordings.started, 0, path);
    const send = tab.posthog.inits[0].config.before_send;
    const click = () =>
      send({
        event: "$autocapture",
        properties: { $current_url: tab.win.location.href, $el_text: "secret" }
      });
    for (const leave of [push, back]) {
      leave("/uk/hookah");
      assert.equal(tab.recordings.active, false, path);
      assert.equal(click(), null);
      await tab.mountPostHog();
      assert.equal(tab.recordings.active, true, path);
      assert.ok(click());
      leave(path + "?step=2");
      assert.equal(tab.recordings.active, false, path);
      await tab.mountPostHog();
      assert.equal(tab.recordings.active, false, path);
    }

    const early = openTab({ env: posthogEnv });
    await early.mountPostHog();
    early.win.history.pushState({}, "", path);
    await early.interact();
    assert.equal(early.recordings.started, 0, path);

    const late = openTab({ env: posthogEnv });
    late.win.location.href = shop + path;
    await late.mountPostHog();
    late.win.location.href = shop + "/uk/cart";
    late.win.dispatchEvent(new Event("popstate"));
    await late.interact();
    assert.equal(late.recordings.started, 0, path);
    await late.mountPostHog();
    assert.equal(late.recordings.active, true, path);
  }
  for (const path of ["/uk/cart", "/uk/hookah/account", "/uk/accounting"]) {
    const open = openTab({ env: posthogEnv });
    open.win.location.href = shop + path;
    await open.mountPostHog();
    await open.interact();
    assert.equal(open.recordings.active, true, path);
  }
});

test("a recording that starts after a private page has no private address or request of it", async () => {
  const tab = openTab({ env: posthogEnv });
  await tab.mountPostHog();
  await tab.interact();
  const { session_recording: recorder } = tab.posthog.inits[0].config;
  assert.equal(recorder.recordBody, false);
  for (const [name, expected] of [
    ["/uk/account?utm_term=secret&_rsc=1", "/uk/account"],
    ["/api/novaposhta?findByString=secret", "/api/novaposhta"],
    ["/api/account/avatar?v=secret", "/api/account/avatar"],
    ["/uk/hookah?sort=cheap&_rsc=1", "/uk/hookah?sort=cheap&_rsc=1"]
  ])
    for (const host of ["", shop])
      assert.deepEqual(
        structuredClone(
          recorder.maskCapturedNetworkRequestFn({
            name: host + name,
            duration: 7
          })
        ),
        { name: host + expected, duration: 7 }
      );
});

const secretCampaign =
  "?utm_term=fixture%40example.test&utm_source=secret&gclid=secret&returnTo=%2Fuk";

test("campaign values of a private address never reach the installed SDK's events", async (t) => {
  for (const path of privatePages)
    for (const moment of ["before", "after"]) {
      const tab = openTab({ env: posthogEnv, realSdk: true });
      tab.win.location.href = shop + path + secretCampaign;
      await tab.mountPostHog();
      if (moment === "before") await tab.interact();
      tab.trackCommerceEvent("purchase", receipt);
      tab.win.history.pushState({}, "", shop + "/uk/hookah");
      if (moment === "after") await tab.interact();
      tab.trackSearch("mint");
      tab.win.history.pushState({}, "", shop + path + secretCampaign);
      tab.trackCommerceEvent("purchase", receipt);
      tab.win.history.pushState({}, "", shop + "/uk");
      tab.trackSearch("ice");
      const { captured } = tab.posthog;
      assert.deepEqual(
        captured.map(([name]) => name).filter((name) => name[0] !== "$"),
        ["purchase", "search", "purchase", "search"]
      );
      assert.doesNotMatch(
        JSON.stringify(captured),
        /secret|fixture|example\.test|returnTo/,
        path + moment
      );
      assert.equal(captured[0][1].$session_entry_url, shop + path);
      assert.equal(captured.at(-1)[1].utm_source, undefined);
    }
  t.mock.timers.enable({ apis: ["Date"], now: 1700000000000 });
  const tab = openTab({ env: posthogEnv, realSdk: true });
  tab.win.location.href = shop + "/uk?utm_source=lab";
  await tab.mountPostHog();
  await tab.interact();
  tab.win.history.pushState({}, "", shop + "/uk/account" + secretCampaign);
  t.mock.timers.tick(31 * 60 * 1000);
  tab.trackCommerceEvent("purchase", receipt);
  tab.win.history.pushState({}, "", shop + "/uk/hookah");
  tab.trackSearch("mint");
  const { captured } = tab.posthog;
  const [, search] = captured.at(-1);
  assert.notEqual(search.$session_id, captured[0][1].$session_id);
  assert.equal(search.$session_entry_url, shop + "/uk/account");
  assert.equal(search.utm_source, "lab");
  assert.doesNotMatch(JSON.stringify(captured), /secret|fixture|returnTo/);
});

const secrets = /secret|fixture|example\.test|returnTo|orders(?:\/|%2F)\d/;
const sdkKey = "ph_phc_test_posthog";
const stored = ({ shared, disk }) => ({
  local: JSON.parse(shared.data.get(sdkKey)),
  session: JSON.parse(disk.session.get(sdkKey)),
  cookie: JSON.parse(decodeURIComponent(disk.cookies.get(sdkKey)))
});

async function browse(t, { address, referrer, shared = origin() }) {
  const disk = openDisk();
  const tab = openTab({ env: posthogEnv, realSdk: true, shared, disk });
  tab.win.location.href = shop + address;
  if (referrer) tab.document.referrer = shop + referrer;
  await tab.mountPostHog();
  await tab.interact();
  t.mock.timers.tick(1000);
  return {
    ...tab,
    go: (path) => {
      tab.win.history.pushState({}, "", shop + path);
      t.mock.timers.tick(1000);
    },
    read: () => stored({ shared, disk }),
    writes: () => disk.writes.join("\n")
  };
}

test("a session renewed on a private page leaves only its clean address in the installed SDK's storage", async (t) => {
  t.mock.timers.enable({
    apis: ["Date", "setTimeout", "setInterval"],
    now: 1700000000000
  });
  for (const path of privatePages)
    for (const minutes of [31, 45, 24 * 60]) {
      const visit = await browse(t, { address: "/uk?utm_source=lab&gclid=ad" });
      const { sessionId } = visit.read().local.$client_session_props;
      visit.go(path + secretCampaign);
      t.mock.timers.tick(minutes * 60 * 1000);
      visit.trackCommerceEvent("purchase", receipt);
      t.mock.timers.tick(1000);
      const renewed = visit.read().local.$client_session_props;
      assert.notEqual(renewed.sessionId, sessionId);
      assert.deepEqual(renewed.props, {
        u: shop + path,
        r: "https://search.example/"
      });
      visit.go("/uk/hookah");
      visit.trackSearch("mint");
      t.mock.timers.tick(1000);
      const [, search] = visit.posthog.captured.at(-1);
      assert.equal(search.$session_id, renewed.sessionId);
      assert.equal(search.$session_entry_url, shop + path);
      assert.deepEqual([search.utm_source, search.gclid], ["lab", "ad"]);
      const { local, session, cookie } = visit.read();
      assert.equal(session.utm_source, "lab");
      for (const kept of [local, cookie])
        assert.equal(
          kept.$initial_person_info.u,
          shop + "/uk?utm_source=lab&gclid=ad"
        );
      assert.doesNotMatch(visit.writes(), secrets, path + minutes);
    }
});

test("a private entry and a private referrer stay clean in the installed SDK's storage across sessions", async (t) => {
  t.mock.timers.enable({
    apis: ["Date", "setTimeout", "setInterval"],
    now: 1700000000000
  });
  for (const path of privatePages) {
    const visit = await browse(t, {
      address: path + secretCampaign,
      referrer: "/uk/orders/1842?key=secret"
    });
    const entry = { u: shop + path, r: shop + "/uk/orders" };
    const check = () => {
      const { local, session, cookie } = visit.read();
      assert.deepEqual(local.$client_session_props.props, entry);
      assert.deepEqual(local.$initial_person_info, entry);
      assert.deepEqual(cookie.$initial_person_info, entry);
      assert.equal(session.$referrer, entry.r);
      assert.equal(session.$referring_domain, "hookahstore.com.ua");
      assert.doesNotMatch(visit.writes(), secrets, path);
    };
    check();
    t.mock.timers.tick(31 * 60 * 1000);
    visit.trackCommerceEvent("purchase", receipt);
    t.mock.timers.tick(1000);
    check();
    visit.go("/uk/hookah?utm_source=second");
    visit.trackSearch("mint");
    t.mock.timers.tick(1000);
    check();
    const [, search] = visit.posthog.captured.at(-1);
    assert.equal(search.utm_source, "second");
    assert.equal(visit.read().session.utm_source, "second");
  }
});

test("private addresses that an earlier visit left in the SDK's storage are cleaned when it starts", async (t) => {
  t.mock.timers.enable({
    apis: ["Date", "setTimeout", "setInterval"],
    now: 1700000000000
  });
  const props = {
    u: shop + "/uk/cart/checkout" + secretCampaign,
    r: shop + "/uk/orders/1842?key=secret"
  };
  const shared = origin();
  shared.data.set(
    sdkKey,
    JSON.stringify({
      distinct_id: "visitor",
      $sesid: [Date.now(), "earlier", Date.now() - 60_000],
      $initial_person_info: props,
      $client_session_props: { sessionId: "earlier", props }
    })
  );
  const visit = await browse(t, { address: "/uk/hookah", shared });
  const { local } = visit.read();
  const clean = { u: shop + "/uk/cart/checkout", r: shop + "/uk/orders" };
  assert.equal(local.distinct_id, "visitor");
  assert.deepEqual(local.$initial_person_info, clean);
  assert.deepEqual(local.$client_session_props, {
    sessionId: "earlier",
    props: clean
  });
});

test("campaigns of public pages stay with the visit and its private pages", async () => {
  for (const moment of ["before", "after"]) {
    const tab = openTab({ env: posthogEnv, realSdk: true });
    tab.win.location.href = shop + "/uk?utm_source=lab&gclid=abc";
    await tab.mountPostHog();
    if (moment === "before") await tab.interact();
    tab.win.history.pushState(
      {},
      "",
      shop + "/uk/cart/checkout" + secretCampaign
    );
    if (moment === "after") await tab.interact();
    tab.trackCommerceEvent("purchase", receipt);
    const [, sale] = tab.posthog.captured.at(-1);
    assert.deepEqual([sale.utm_source, sale.gclid], ["lab", "abc"], moment);
    assert.equal(sale.$session_entry_utm_source, "lab");
    tab.win.history.pushState({}, "", shop + "/uk/hookah?utm_source=second");
    tab.trackSearch("mint");
    const [, search] = tab.posthog.captured.at(-1);
    assert.deepEqual([search.utm_source, search.gclid], ["second", null]);
    assert.equal(search.$session_entry_utm_source, "lab");
  }
});

test("private pages keep their purchases and views but drop addresses, details and captured elements", async () => {
  for (const realSdk of [false, true]) {
    const tab = openTab({ env: posthogEnv, realSdk });
    tab.document.referrer = shop + "/uk/orders/1842?key=secret";
    tab.win.location.href =
      shop + "/uk/account/profile/secret?mail=secret#secret";
    await tab.mountPostHog();
    tab.trackCommerceEvent("purchase", receipt);
    await tab.interact();
    tab.win.history.pushState({}, "", shop + "/uk/orders/1842?key=secret");
    tab.trackCommerceEvent("purchase", receipt);
    tab.win.history.pushState({}, "", shop + "/uk");
    tab.trackSearch("mint");
    const names = tab.posthog.captured.map(([name]) => name);
    assert.deepEqual(
      names.filter((name) => name !== "$pageview"),
      ["purchase", "purchase", "search"]
    );
    const sent = JSON.stringify([
      tab.posthog.captured,
      tab.registered,
      tab.sessionProps
    ]);
    assert.doesNotMatch(sent, /secret|1842/);
    assert.equal(
      tab.posthog.captured[0][1].$current_url,
      shop + "/uk/account/profile"
    );
  }
  const tab = openTab({ env: posthogEnv });
  tab.win.location.href = shop + "/uk/cart/checkout";
  await tab.mountPostHog();
  await tab.interact();
  const send = tab.posthog.inits[0].config.before_send;
  const captured = (event, url) =>
    send({ event, properties: { $current_url: url, $el_text: "secret" } });
  for (const event of [
    "$autocapture",
    "$rageclick",
    "$$heatmap",
    "$web_vitals"
  ])
    assert.equal(captured(event, shop + "/uk/cart/checkout"), null, event);
  const flushed = { event: "$snapshot", properties: { $snapshot_data: [] } };
  assert.equal(send(flushed), flushed);
  tab.win.history.pushState({}, "", "/uk");
  await tab.mountPostHog();
  assert.equal(captured("$autocapture", shop + "/uk/account?x=secret"), null);
  assert.ok(captured("$autocapture", shop + "/uk"));
  const heatmap = send({
    event: "$$heatmap",
    properties: { $heatmap_data: { [shop + "/uk/orders/1842"]: [{ x: 1 }] } }
  });
  assert.doesNotMatch(JSON.stringify(heatmap), /1842/);
  const entry = send({
    event: "$pageview",
    properties: {
      $referrer: shop + "/ru/orders/1842",
      $prev_pageview_pathname: "/ru/orders/1842",
      $current_url: shop + "/uk?utm_source=lab"
    },
    $set_once: {
      $initial_current_url: shop + "/uk/account?utm_term=secret",
      $initial_utm_term: "secret"
    }
  });
  assert.deepEqual(structuredClone(entry), {
    event: "$pageview",
    properties: {
      $referrer: shop + "/ru/orders",
      $prev_pageview_pathname: "/ru/orders",
      $current_url: shop + "/uk?utm_source=lab"
    },
    $set_once: { $initial_current_url: shop + "/uk/account" }
  });
});

test("Google receives a clean address and referrer for private pages before and after its script loads", async () => {
  const tab = openTab();
  tab.document.referrer = shop + "/uk/orders/1842?key=secret";
  tab.win.location.href = shop + "/uk/account?mail=secret";
  tab.mountTag();
  tab.trackCommerceEvent("purchase", receipt);
  tab.win.history.pushState({}, "", "/uk/hookah?sort=cheap");
  await tab.interact();
  tab.ready();
  tab.trackSearch("mint");
  tab.win.history.pushState({}, "", "/uk/orders/1842?key=secret");
  tab.trackCommerceEvent("purchase", receipt);
  assert.doesNotMatch(JSON.stringify(tab.calls()), /secret|1842/);
  assert.deepEqual(
    tab
      .events("page_view")
      .map((view) => [view.page_location, view.page_referrer]),
    [
      [shop + "/uk/account", shop + "/uk/orders"],
      [shop + "/uk/hookah?sort=cheap", shop + "/uk/account"]
    ]
  );
  assert.deepEqual(
    tab.events("purchase").map((sale) => sale.page_location),
    [shop + "/uk/account", shop + "/uk/orders"]
  );
  assert.equal("page_location" in tab.events("search")[0], false);
});
