import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const homes = { karma: "hlyniani" };
const reads = [];
const { articleBrandHomes } = createLoader({
  "@/lib/brandSubtypeHome": {
    brandSubtypeHome: async (locale, type, brand) => {
      reads.push([locale, type, brand]);
      return homes[brand];
    }
  }
})(resolve(src, "lib/articleBrandHomes.ts"));

test("an article links a bowl brand to its material page and leaves other brands alone", async () => {
  const links = await articleBrandHomes("ru", [
    { name: "Karma", href: "/ru/accessory/chasha/karma" },
    { name: "Storm", href: "/ru/accessory/chasha/storm" },
    { name: "Kaloud", href: "/ru/accessory/kalaudi/kaloud" },
    { name: "YAHYA", href: "/ru/hookah/yahya" }
  ]);
  assert.deepEqual(
    links.map(({ href }) => href),
    [
      "/ru/accessory/chasha/hlyniani/karma",
      "/ru/accessory/chasha/storm",
      "/ru/accessory/kalaudi/kaloud",
      "/ru/hookah/yahya"
    ]
  );
  assert.deepEqual(reads, [
    ["ru", "chasha", "karma"],
    ["ru", "chasha", "storm"]
  ]);
});
