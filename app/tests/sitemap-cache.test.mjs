import assert from "node:assert/strict";
import { resolve } from "node:path";
import { afterEach, test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const ENTRIES = [
  { url: "https://shop.test/uk", lastModified: "2026-01-02", priority: 1 },
  { url: "https://shop.test/ru", lastModified: "2026-01-02", priority: 1 }
];
const NEWER = [
  ...ENTRIES,
  { url: "https://shop.test/uk/hookah", priority: 0.8 }
];
const URL_CLEAN = "https://shop.test/sitemap.xml";
const realError = console.error;

afterEach(() => {
  console.error = realError;
});

const loadRoute = (entries = async () => ENTRIES) => {
  const client = { ip: "203.0.113.7" };
  const errors = [];
  const builds = { count: 0 };
  console.error = (...args) => errors.push(args);
  const { GET } = createLoader({
    "../sitemapEntries": {
      __esModule: true,
      default: () => {
        builds.count += 1;
        return entries();
      }
    },
    "@/utils/helpers/getClientIp": { getClientIp: async () => client.ip }
  })(resolve(src, "app/sitemap.xml/route.ts"));
  const ask = (url = URL_CLEAN) => GET({ url });
  return { ask, client, builds, errors };
};

const { renderSitemapXml } = createLoader({})(
  resolve(src, "utils/seo/sitemapXml.ts")
);

const failing = async () => {
  throw new Error("Strapi sitemap sources timed out");
};

test("the CDN keeps the sitemap while browsers ask again", async () => {
  const response = await loadRoute().ask();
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
  let source = failing;
  const { ask, errors } = loadRoute(() => source());
  const response = await ask();
  assert.equal(response.status, 500);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  assert.equal(response.headers.get("CDN-Cache-Control"), null);
  assert.equal(errors.length, 1);

  source = async () => ENTRIES;
  const retried = await ask();
  assert.equal(retried.status, 200);
  assert.equal(await retried.text(), renderSitemapXml(ENTRIES));
});

test("a query string is refused before anything is built", async () => {
  const { ask, builds } = loadRoute();
  for (const query of ["?x=1", "?x=2", "?utm_source=a"]) {
    const response = await ask(`${URL_CLEAN}${query}`);
    assert.equal(response.status, 400, query);
    assert.deepEqual(await response.json(), { error: "Invalid request" });
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.equal(response.headers.get("CDN-Cache-Control"), null);
  }
  assert.equal(builds.count, 0);
});

test("the rendered sitemap is reused for a minute", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-03-01") });
  let entries = ENTRIES;
  const { ask, builds } = loadRoute(async () => entries);
  const body = async () => (await ask()).text();

  assert.equal(await body(), renderSitemapXml(ENTRIES));
  entries = NEWER;
  t.mock.timers.tick(59_999);
  assert.equal(await body(), renderSitemapXml(ENTRIES));
  assert.equal(builds.count, 1);
  t.mock.timers.tick(1);
  assert.equal(await body(), renderSitemapXml(NEWER));
  assert.equal(builds.count, 2);
});

test("requests arriving during a build share it", async () => {
  let finish;
  const { ask, builds } = loadRoute(
    () => new Promise((resolve) => (finish = resolve))
  );
  const asked = [ask(), ask(), ask()];
  await new Promise(setImmediate);
  assert.equal(builds.count, 1);
  finish(ENTRIES);
  for (const response of await Promise.all(asked)) {
    assert.equal(await response.text(), renderSitemapXml(ENTRIES));
  }
});

test("a failed refresh keeps the last good sitemap and tries again", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-03-01") });
  let source = async () => ENTRIES;
  const { ask, builds, errors } = loadRoute(() => source());
  await ask();

  source = failing;
  t.mock.timers.tick(60_000);
  const kept = await ask();
  assert.equal(kept.status, 200);
  assert.equal(await kept.text(), renderSitemapXml(ENTRIES));
  assert.equal(errors.length, 1);

  source = async () => NEWER;
  assert.equal(await (await ask()).text(), renderSitemapXml(NEWER));
  assert.equal(builds.count, 3);
});

test("one address cannot keep a function busy with the sitemap", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-03-01") });
  const { ask, client, builds } = loadRoute();
  for (let attempt = 0; attempt < 30; attempt += 1) {
    assert.equal((await ask()).status, 200);
  }
  const refused = await ask();
  assert.equal(refused.status, 429);
  assert.equal(refused.headers.get("Retry-After"), "600");
  assert.equal(refused.headers.get("Cache-Control"), "no-store");
  assert.equal(refused.headers.get("CDN-Cache-Control"), null);

  t.mock.timers.tick(60_000);
  assert.equal((await ask()).status, 429);
  assert.equal(builds.count, 1);

  client.ip = "203.0.113.8";
  assert.equal((await ask()).status, 200);
  client.ip = "203.0.113.7";
  t.mock.timers.tick(9 * 60_000);
  assert.equal((await ask()).status, 200);
});
