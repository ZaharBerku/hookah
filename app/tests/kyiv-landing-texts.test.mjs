import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { adviseUnless } from "./support/advisories.mjs";

for (const locale of ["uk", "ru"]) {
  const m = JSON.parse(
    readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
  );
  test(`${locale} Kyiv coal and bong pages leave purchase phrasing to their catalog headings`, () => {
    const buy = locale === "uk" ? /купити/gi : /купить/gi;
    for (const [section, parent, target] of [
      ["coal", m.Coal, `/${locale}/coal`],
      ["bong", m.Bong.Types.bonhy, `/${locale}/bong/bonhy`]
    ]) {
      const city = m.CityLandings[section].Cities.kyiv;
      assert.match(parent.title, buy, section);
      assert.doesNotMatch(city.title, buy, section);
      assert.doesNotMatch(city.Metadata.title, buy, section);
      const visible = city.sections
        .flatMap(({ paragraphs }) => paragraphs)
        .join(" ");
      assert.ok(visible.trim(), section);
      const count = [...visible.matchAll(buy)].length;
      adviseUnless(
        count === 2,
        "keyword-count",
        `${locale} ${section}/kyiv`,
        `${count} purchase keywords in visible text (guide: 2)`
      );
      assert.doesNotMatch(visible, new RegExp(`\\(${target}\\)`, "u"), section);
      assert.match(
        m.CityDelivery.all[section],
        locale === "uk" ? /^Ус/u : /^(Все|Весь)/u
      );
    }
  });
}
