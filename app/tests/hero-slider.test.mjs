import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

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
const slide = (name) => ({
  __esModule: true,
  default: () => React.createElement("i", { "data-slide": name })
});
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
  "./FirstSlide": slide("first"),
  "./SecondSlide": slide("second"),
  "./ThirdSlide": slide("third")
})(resolve(src, "componets/organisms/MainSlider/index.tsx")).default;

test("the hero renders three slides and labelled dots without Swiper markup", () => {
  const html = renderToStaticMarkup(React.createElement(MainSlider));
  assert.deepEqual(
    [...html.matchAll(/data-slide="(\w+)"/g)].map((match) => match[1]),
    ["first", "second", "third"]
  );
  const dots = html.match(/<button\b[^>]*>/g);
  assert.equal(dots.length, 3);
  dots.forEach((dot, index) => {
    assert.match(dot, /type="button"/);
    assert.ok(dot.includes(`aria-label="Перейти до слайда ${index + 1}"`));
    assert.equal(/aria-current="true"/.test(dot), index === 0);
  });
  assert.doesNotMatch(html, /class="[^"]*\bswiper/);
});

test("the hero carousel is set to loop with a five second autoplay that survives interaction", () => {
  assert.equal(carousels.length, 1);
  assert.deepEqual(carousels[0].options, { loop: true });
  assert.deepEqual(carousels[0].plugins, [
    { name: "autoplay", options: { delay: 5000, stopOnInteraction: false } }
  ]);
});
