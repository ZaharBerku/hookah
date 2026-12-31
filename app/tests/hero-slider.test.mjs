import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToStaticMarkup } = appRequire("react-dom/server");
const messages = JSON.parse(
  readFileSync(
    fileURLToPath(new URL("../messages/uk.json", import.meta.url)),
    "utf8"
  )
).Home.Main.Hero;

const carousels = [];
const MainSlider = createLoader({
  "embla-carousel-react": {
    __esModule: true,
    default: (options, plugins) => {
      carousels.push({ options, plugins });
      return [() => {}, undefined];
    }
  },
  "embla-carousel-autoplay": {
    __esModule: true,
    default: (options) => ({ name: "autoplay", options })
  },
  "next-intl": {
    useTranslations: () => (key, values) =>
      messages[key].replace("{slide}", values?.slide)
  },
  "@/componets/molecules": { Menu: () => null },
  "./HeroSlide": {
    __esModule: true,
    default: ({ bannerId, priority, deferred }) =>
      React.createElement("i", {
        "data-slide": bannerId,
        "data-priority": String(priority),
        "data-deferred": String(deferred)
      })
  }
})(resolve(src, "componets/organisms/MainSlider/index.tsx")).default;

test("the hero renders the Swipe sale slide first, then the HOOKAH gift, Ginger Lemonade, UNLTD and hookahs, with labelled dots", () => {
  const html = renderToStaticMarkup(React.createElement(MainSlider));
  assert.deepEqual(
    [
      ...html.matchAll(
        /data-slide="(\w+)" data-priority="(\w+)" data-deferred="(\w+)"/g
      )
    ].map((match) => match.slice(1)),
    [
      ["home_swipe_sale", "true", "false"],
      ["home_hookah_gift", "false", "true"],
      ["home_ginger_lemonade", "false", "true"],
      ["home_unltd", "false", "true"],
      ["home_hookah", "false", "true"]
    ]
  );
  const dots = html.match(/<button\b[^>]*>/g);
  assert.equal(dots.length, 5);
  dots.forEach((dot, index) => {
    assert.match(dot, /type="button"/);
    assert.ok(dot.includes(`aria-label="Перейти до слайда ${index + 1}"`));
    assert.equal(/aria-current="true"/.test(dot), index === 0);
  });
  assert.doesNotMatch(html, /class="[^"]*\bswiper/);
});

test("the hero carousel loops and autoplays every five seconds once the other slides are shown", () => {
  assert.equal(carousels.length, 1);
  assert.deepEqual(carousels[0].options, { loop: true });
  assert.deepEqual(carousels[0].plugins, [
    {
      name: "autoplay",
      options: { delay: 5000, stopOnInteraction: false, playOnInit: false }
    }
  ]);
});

for (const locale of ["uk", "ru"]) {
  test(`${locale}: only activating a hero link selects its category promotion`, () => {
    const context = createContext({
      process: { env: { NEXT_PUBLIC_MEASUREMENT_ID: "G-LOCALTEST" } }
    });
    const { NextIntlClientProvider } = appRequire("next-intl");
    const { Link } = createLoader({})(
      resolve(src, "utils/navigation/index.ts")
    );
    const links = new Map();
    const load = createLoader(
      {
        "@/utils/navigation": {
          Link: (props) => {
            links.set(props.href, props);
            return React.createElement(Link, props);
          }
        },
        "@/componets/molecules": { Menu: () => null }
      },
      (source, options) => runInContext(source, context, options)
    );
    const Slider = load(
      resolve(src, "componets/organisms/MainSlider/index.tsx")
    ).default;
    const html = renderToStaticMarkup(
      React.createElement(
        NextIntlClientProvider,
        {
          locale,
          timeZone: "Europe/Kyiv",
          messages: appRequire(`./messages/${locale}.json`)
        },
        React.createElement(Slider)
      )
    );
    const ginger =
      "/tobacco/swipe/2303-beznikotinova-sumish-swipe-ginger-lemonade-imbirnij-limonad-100-gr";
    const gift = "/hookah/hookah/1461-hookah-x-reverse-black-4583349471";
    const sale = "/tobacco/swipe";
    const hrefs = [
      sale,
      gift,
      ginger,
      "/accessory/chasha/hlyniani/unltd",
      "/hookah"
    ];
    assert.deepEqual(
      [...html.matchAll(/<a\b[^>]*\bhref="([^"]+)"/g)].map((match) => match[1]),
      hrefs.map((href) => `/${locale}${href}`)
    );
    assert.deepEqual(
      [...html.matchAll(/\/images\/(slide-\d)/g)].map((match) => match[1]),
      ["slide-8", "slide-8", "slide-8", "slide-8"],
      "the server HTML carries only the first slide's images"
    );
    const hero = appRequire(`./messages/${locale}.json`).Home.Main.Hero;
    assert.ok(html.includes(`alt="${hero.swipeSale}"`));
    assert.match(hero.swipeSale, /Swipe.*31.*18\+/);
    const overlay = html.match(
      /<span class="hero-sale" aria-hidden="true">.*?<\/span><\/a>/
    )[0];
    assert.equal(
      overlay.replace(/<[^>]+>/g, "|").replace(/\|+/g, "|"),
      `|${[
        hero.saleEndsIn,
        "––",
        hero.unitDays,
        "––",
        hero.unitHours,
        "––",
        hero.unitMinutes,
        "––",
        hero.unitSeconds,
        hero.choose
      ].join("|")}|`,
      "the static page carries no time of its own"
    );
    assert.equal(html.match(/class="hero-sale"/g).length, 1);
    for (const name of [
      hero.hookahGift,
      hero.gingerLemonade,
      hero.unltd,
      hero.hookahs
    ]) {
      assert.ok(
        html.includes(
          `<span class="sr-only" role="img" aria-label="${name}"></span>`
        )
      );
    }
    context.window = Object.assign(new EventTarget(), {
      location: new URL(`https://hookahstore.com.ua/${locale}`)
    });
    const events = () =>
      Array.from(context.window.dataLayer ?? [], (args) =>
        Array.from(args)
      ).filter(([command]) => command === "event");
    assert.deepEqual(events(), []);

    for (const link of links.values()) {
      link.onClick?.({ button: 0, defaultPrevented: true });
      link.onAuxClick?.({ button: 2, defaultPrevented: false });
    }
    assert.deepEqual(events(), []);
    links.get("/hookah").onClick?.({ button: 0, detail: 0 });
    links.get(gift).onClick?.({ button: 0, metaKey: true });
    links.get(ginger).onAuxClick?.({ button: 1 });
    links
      .get("/accessory/chasha/hlyniani/unltd")
      .onClick?.({ button: 0, detail: 0 });
    links.get(sale).onClick?.({ button: 0, detail: 1 });
    const expected = [
      ["home_hookah", "Hookahs", "hero_5"],
      ["home_hookah_gift", "HOOKAH gift", "hero_2"],
      ["home_ginger_lemonade", "Swipe Ginger Lemonade", "hero_3"],
      ["home_unltd", "UNLTD bowls", "hero_4"],
      ["home_swipe_sale", "Swipe New Year sale", "hero_1"]
    ];
    const selections = events();
    assert.equal(selections.length, expected.length);
    for (const [index, [, name, params]] of selections.entries()) {
      const [id, title, slot] = expected[index];
      assert.equal(name, "select_promotion");
      assert.equal(params.banner_id, id);
      assert.equal(params.promotion_id, id);
      assert.equal(params.promotion_name, title);
      assert.equal(params.creative_slot, slot);
      assert.equal(params.items, undefined);
    }
  });
}

const { whenPageLoaded } = createLoader({})(
  resolve(src, "componets/organisms/MainSlider/whenPageLoaded.ts")
);

const fakePage = (readyState) => {
  const win = Object.assign(new EventTarget(), { document: { readyState } });
  const listeners = { pointerDown: new Set(), select: new Set() };
  const carousel = {
    on: (event, callback) => listeners[event].add(callback),
    off: (event, callback) => listeners[event].delete(callback),
    emit: (event) => [...listeners[event]].forEach((callback) => callback())
  };
  const calls = [];
  const cleanup = whenPageLoaded(win, carousel, () => calls.push(1));
  return { win, carousel, listeners, calls, cleanup };
};
const listenerCount = ({ listeners }) =>
  listeners.pointerDown.size + listeners.select.size;

test("the other slides show at once when the page has already loaded", () => {
  const page = fakePage("complete");
  assert.equal(page.calls.length, 1);
  assert.equal(listenerCount(page), 0);
});

test("the other slides show on window load, once", () => {
  const page = fakePage("interactive");
  assert.equal(page.calls.length, 0);
  page.win.dispatchEvent(new Event("load"));
  page.win.dispatchEvent(new Event("load"));
  page.carousel.emit("select");
  assert.equal(page.calls.length, 1);
  assert.equal(listenerCount(page), 0);
});

for (const event of ["pointerDown", "select"]) {
  test(`the other slides show on carousel ${event} before the page loads`, () => {
    const page = fakePage("loading");
    page.carousel.emit(event);
    page.win.dispatchEvent(new Event("load"));
    assert.equal(page.calls.length, 1);
  });
}

test("cleanup removes every listener", () => {
  const page = fakePage("loading");
  page.cleanup();
  page.win.dispatchEvent(new Event("load"));
  page.carousel.emit("select");
  assert.equal(page.calls.length, 0);
  assert.equal(listenerCount(page), 0);
});
