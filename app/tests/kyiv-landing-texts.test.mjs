import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { adviseFacts, adviseUnless } from "./support/advisories.mjs";

for (const locale of ["uk", "ru"]) {
  const m = JSON.parse(
    readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
  );
  test(`${locale} Kyiv coal and bong pages keep purchase phrasing in catalog headings`, () => {
    const buy = locale === "uk" ? /купити/iu : /купить/iu;
    const buyAll = new RegExp(buy.source, "giu");
    for (const [section, parent, target] of [
      ["coal", m.Coal, `/${locale}/coal`],
      ["bong", m.Bong.Types.bonhy, `/${locale}/bong/bonhy`]
    ]) {
      const city = m.CityLandings[section].Cities.kyiv;
      const where = `${locale} CityLandings.${section}.Cities.kyiv`;
      assert.match(parent.title, buy, section);
      // A leading purchase word is already reported by the city pages check.
      for (const [field, text] of [
        ["title", city.title],
        ["Metadata.title", city.Metadata.title]
      ])
        adviseFacts(`${where}.${field}`, text, [
          new RegExp(`(?<!^)${buy.source}`, "giu")
        ]);
      const visible = city.sections
        .flatMap(({ paragraphs }) => paragraphs)
        .join(" ");
      assert.ok(visible.trim(), section);
      const count = [...visible.matchAll(buyAll)].length;
      adviseUnless(
        count === 2,
        "keyword-count",
        where,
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
