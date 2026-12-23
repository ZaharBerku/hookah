import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const ENTRIES = [
  { url: "https://shop.test/uk", lastModified: "2026-01-02", priority: 1 },
  { url: "https://shop.test/ru", lastModified: "2026-01-02", priority: 1 }
];
const realError = console.error;

afterEach(() => {
  console.error = realError;
});

const loadRoute = (entries) =>
  createLoader({
    "../sitemapEntries": { __esModule: true, default: entries }
  })(resolve(src, "app/sitemap.xml/route.ts")).GET;

const { renderSitemapXml } = createLoader({})(
  resolve(src, "utils/seo/sitemapXml.ts")
);

test("the CDN keeps the sitemap while browsers ask again", async () => {
  const response = await loadRoute(async () => ENTRIES)();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("Content-Type"), "application/xml");
  assert.equal(
    response.headers.get("Cache-Control"),
    "public, max-age=0, must-revalidate"
  );
  assert.equal(
    response.headers.get("CDN-Cache-Control"),
    "public, s-maxage=300, stale-while-revalidate=86400"
  );
  assert.equal(await response.text(), renderSitemapXml(ENTRIES));
});

test("a failed sitemap build is not cached", async () => {
  const errors = [];
  console.error = (...args) => errors.push(args);
  const response = await loadRoute(async () => {
    throw new Error("Strapi sitemap sources timed out");
  })();
  assert.equal(response.status, 500);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("CDN-Cache-Control"), null);
  assert.equal(errors.length, 1);
});
