import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const BASE = "https://hookahstore.com.ua";

const product = ({ id, category, type, brand }) => ({
  attributes: {
    compositeId: id,
    updatedAt: "2026-03-01T10:00:00.000Z",
    category: { data: { attributes: { name: category } } },
    type: type ? { data: { attributes: { slugType: type } } } : null,
    brand: { data: { attributes: { slug: brand } } }
  }
});

const pod = (id, type, brand) => product({ id, category: "pod", type, brand });

const loadSitemap = (t, products) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
  return createLoader({
    "@/lib/sitemapSnapshot": { readSitemap: (generate) => generate() },
    "@/utils/seo/articleSitemap": { loadArticleSitemap: async () => [] },
    "@/lib/landingTotals": { fetchLandingTotals: async () => ({}) },
    "@/lib/bongTotals": {
      fetchBongTotals: async () => ({ types: {}, landings: {} })
    },
    "@/lib/catalogProducts": {
      fetchSitemapProducts: async () => ({ uk: products, ru: [] })
    }
  })(resolve(src, "app/sitemapEntries.ts")).default;
};

const podPaths = async (t, products) =>
  (await loadSitemap(t, products)())
    .map(({ url }) => new URL(url).pathname)
    .filter((path) => path.includes("/pod"))
    .sort();

const hookah = product({ id: "1-h", category: "hookah", brand: "yahya" });

test("a catalog without pod products has no pod pages", async (t) => {
  assert.deepEqual(await podPaths(t, [hookah]), []);
});

test("one brand lists the hub, types and products but no brand page", async (t) => {
  const paths = await podPaths(t, [
    hookah,
    pod("10-elfx", "pod-systemy", "elf-bar"),
    pod("11-cart", "kartrydzhi", "elf-bar")
  ]);
  for (const locale of ["uk", "ru"]) {
    for (const path of [
      "pod",
      "pod/pod-systemy",
      "pod/kartrydzhi",
      "pod/pod-systemy/elf-bar/10-elfx",
      "pod/kartrydzhi/elf-bar/11-cart"
    ]) {
      assert.ok(paths.includes(`/${locale}/${path}`), `${locale}/${path}`);
    }
  }
  assert.ok(!paths.some((path) => path.endsWith("/pod-systemy/elf-bar")));
  assert.ok(!paths.some((path) => path.endsWith("/kartrydzhi/elf-bar")));
});

test("a second brand in a type lists both brand pages of that type", async (t) => {
  const paths = await podPaths(t, [
    pod("10-elfx", "pod-systemy", "elf-bar"),
    pod("12-galaxy", "pod-systemy", "lost-vape"),
    pod("11-cart", "kartrydzhi", "elf-bar")
  ]);
  for (const locale of ["uk", "ru"]) {
    assert.ok(paths.includes(`/${locale}/pod/pod-systemy/elf-bar`));
    assert.ok(paths.includes(`/${locale}/pod/pod-systemy/lost-vape`));
    assert.ok(!paths.includes(`/${locale}/pod/kartrydzhi/elf-bar`));
  }
});

test("degraded landing totals mark the sitemap degraded", async (t) => {
  const { isDegraded, markDegraded } = createLoader({})(
    resolve(src, "lib/degradedMark.ts")
  );
  const run = async (totals) => {
    const previous = process.env.NEXT_PUBLIC_BASE_URL;
    process.env.NEXT_PUBLIC_BASE_URL = BASE;
    t.after(() => {
      if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
      else process.env.NEXT_PUBLIC_BASE_URL = previous;
    });
    return createLoader({
      "@/lib/sitemapSnapshot": { readSitemap: (generate) => generate() },
      "@/utils/seo/articleSitemap": { loadArticleSitemap: async () => [] },
      "@/lib/landingTotals": { fetchLandingTotals: async () => totals },
      "@/lib/bongTotals": {
        fetchBongTotals: async () => ({ types: {}, landings: {} })
      },
      "@/lib/catalogProducts": {
        fetchSitemapProducts: async () => ({
          uk: [pod("10-elfx", "pod-systemy", "elf-bar")],
          ru: []
        })
      }
    })(resolve(src, "app/sitemapEntries.ts")).default();
  };
  assert.equal(isDegraded(await run(markDegraded({}))), true);
  assert.equal(isDegraded(await run({})), false);
});
