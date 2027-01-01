import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import {
  newBuild,
  place,
  elapsed,
  pause,
  resume,
  formatTime,
  pieces,
  shuffled,
  nextPiece
} from "../src/games/assembly/assembly.mjs";
import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

function* permutations(items) {
  if (!items.length) {
    yield [];
    return;
  }
  for (const item of items) {
    for (const rest of permutations(items.filter((value) => value !== item)))
      yield [item, ...rest];
  }
}
test("All 720 arrangements respect the stem and two independent branches", () => {
  let total = 0,
    valid = 0;
  for (const order of permutations(pieces)) {
    total++;
    const g = newBuild();
    const permitted =
      order[0] === "flask" &&
      order[1] === "stem" &&
      order.indexOf("tray") < order.indexOf("bowl") &&
      order.indexOf("hose") < order.indexOf("tip");
    order.forEach((id, i) => place(g, id, i * 1200));
    assert.equal(g.done, permitted);
    if (permitted) {
      valid++;
      assert.equal(g.mistakes, 0);
      assert.equal(elapsed(g, 30000), 6000);
    }
    while (!g.done) {
      const next = nextPiece(g);
      assert.ok(next);
      assert.notEqual(place(g, next, 10000).type, "blocked");
    }
    assert.equal(nextPiece(g), undefined);
  }
  assert.equal(total, 720);
  assert.equal(valid, 6);
});
test("Misplaced objects incur a penalty, duplicates do not", () => {
  const g = newBuild();
  assert.deepEqual(place(g, "stem", 600), {
    type: "blocked",
    required: "flask"
  });
  assert.equal(elapsed(g, 850), 2250);
  assert.equal(place(g, "flask", 900).type, "fitted");
  assert.equal(place(g, "flask", 950).type, "ignore");
  assert.equal(g.mistakes, 1);
  assert.equal(g.placed.size, 1);
});
test("Reading rules pauses the clock and prevents accidental moves", () => {
  const g = newBuild();
  place(g, "flask", 1000);
  pause(g, 1700);
  pause(g, 1800);
  assert.equal(elapsed(g, 18000), 700);
  assert.equal(place(g, "stem", 22000).type, "ignore");
  resume(g, 24000);
  resume(g, 25000);
  assert.equal(elapsed(g, 25300), 2000);
});
test("Every retry contains all six pieces in a different order", () => {
  const order = shuffled(pieces, () => 0.9999);
  assert.notDeepEqual(order, pieces);
  assert.deepEqual(new Set(order), new Set(pieces));
  assert.equal(formatTime(61125), "01:01.1");
});

test("both standalone game pages render localized controls and opt out of indexing", async () => {
  const page = createLoader({
    "./runtime": appRequire("./src/games/assembly/runtime.js"),
    "next-intl/server": { unstable_setRequestLocale() {} }
  })(join(src, "app/[locale]/game/assembly/page.tsx"));

  for (const [locale, verb, help] of [
    ["uk", "Збери", "Як грати"],
    ["ru", "Собери", "Как играть"]
  ]) {
    const props = { params: Promise.resolve({ locale }) };
    const metadata = await page.generateMetadata(props);
    assert.equal(metadata.robots.index, false);
    assert.ok(metadata.title.startsWith(verb));
    assert.equal(metadata.openGraph.title, metadata.title);
    assert.ok(metadata.openGraph.url.endsWith("/" + locale + "/game/assembly"));
    const html = renderToStaticMarkup(await page.default(props));
    assert.ok(html.includes("<span>" + verb + "</span>"));
    assert.ok(html.includes('aria-label="' + help + '"'));
    assert.doesNotMatch(html, /<header|<img|<link|<script/);
  }
  await assert.rejects(
    page.default({ params: { locale: "de" } }),
    /NEXT_HTTP_ERROR_FALLBACK;404/
  );
});
