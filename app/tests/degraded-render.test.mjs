import assert from "node:assert/strict";
import { mock, test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";
import { runInRender } from "./support/next-store.mjs";

const { markDegradedRender, DEGRADED_RENDER_SECONDS } = createLoader({})(
  `${src}lib/degradedRender.ts`
);

test("a degraded render caps the page cache lifetime", () => {
  for (const [initial, expected] of [
    [false, DEGRADED_RENDER_SECONDS],
    [undefined, DEGRADED_RENDER_SECONDS],
    [3600, DEGRADED_RENDER_SECONDS],
    [30, 30],
    [0, 0]
  ]) {
    const store = { revalidate: initial, isStaticGeneration: true };
    runInRender(store, () => markDegradedRender());
    assert.equal(store.revalidate, expected, String(initial));
  }
});

test("outside a static render nothing happens", () => {
  assert.doesNotThrow(() => markDegradedRender());
  const store = { revalidate: 3600 };
  runInRender(store, () => markDegradedRender());
  assert.equal(store.revalidate, 3600);
});

for (const [file, exported] of [
  ["lib/companionProducts.ts", "loadCompanionProducts"],
  ["lib/compatibleParts.ts", "loadCompatibleParts"]
]) {
  test(`${exported} marks the render degraded when the CMS fails`, async () => {
    const marks = [];
    const module = createLoader({
      "@/lib/server": {
        cachedQuery: async () => {
          throw new Error("CMS unavailable");
        }
      },
      "@/lib/degradedRender": { markDegradedRender: () => marks.push(1) },
      "@/utils/helpers/replaceS3WithCDN": { replaceS3WithCDN: (url) => url }
    })(`${src}${file}`);
    const log = mock.method(console, "error", () => {});
    try {
      assert.deepEqual(await module[exported]("706-x", "uk"), []);
    } finally {
      log.mock.restore();
    }
    assert.equal(marks.length, 1);
  });
}

test("loadTobaccoWeights marks the render degraded when variants fail", async () => {
  const marks = [];
  const { loadTobaccoWeights } = createLoader({
    "@/lib/degradedRender": { markDegradedRender: () => marks.push(1) }
  })(`${src}utils/catalog/tobaccoWeight.ts`);
  const log = mock.method(console, "error", () => {});
  try {
    const result = await loadTobaccoWeights({
      brand: "swipe",
      compositeId: "706-x",
      fetchVariants: async () => {
        throw new Error("CMS unavailable");
      }
    });
    assert.deepEqual(result, { options: [], siblings: [] });
  } finally {
    log.mock.restore();
  }
  assert.equal(marks.length, 1);
});
