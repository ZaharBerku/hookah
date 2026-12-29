import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";
import { isNotFound, redirectOf } from "./support/next-store.mjs";

const { lastPageHref } = createLoader({})(
  join(src, "utils/catalog/pageHref.ts")
);

test("a page past the end points at the last page and keeps the other parameters in order", () => {
  assert.equal(
    lastPageHref(
      "ru",
      "coal",
      { "brand.slug": "crown", page: "9", sort: "cheap" },
      3
    ),
    "/ru/coal?brand.slug=crown&page=3&sort=cheap"
  );
  assert.equal(
    lastPageHref("uk", "hookah/totem", { page: "4" }, 2),
    "/uk/hookah/totem?page=2"
  );
  assert.equal(
    lastPageHref(
      "ru",
      "accessory",
      { utm_source: "google", page: "11", utm_term: "a,b c" },
      5
    ),
    "/ru/accessory?utm_source=google&page=5&utm_term=a%2Cb+c"
  );
  assert.equal(
    lastPageHref("uk", "coal", { page: ["2", "9"], x: ["1", "2"] }, 2),
    "/uk/coal?page=2&x=1&x=2"
  );
});

test("a listing of one page or none drops the page number", () => {
  assert.equal(lastPageHref("ru", "coal", { page: "2" }, 1), "/ru/coal");
  assert.equal(lastPageHref("ru", "coal", { page: "2" }, 0), "/ru/coal");
  assert.equal(
    lastPageHref(
      "ru",
      "coal/kokosove",
      { sort: "cheap", page: "2", utm_source: "x" },
      1
    ),
    "/ru/coal/kokosove?sort=cheap&utm_source=x"
  );
});

test("path segments are encoded once whether the route gives them decoded or encoded", () => {
  for (const brand of ["бренд", "%D0%B1%D1%80%D0%B5%D0%BD%D0%B4"]) {
    assert.equal(
      lastPageHref("uk", `hookah/${brand}`, { page: "7" }, 6),
      "/uk/hookah/%D0%B1%D1%80%D0%B5%D0%BD%D0%B4?page=6"
    );
  }
  assert.equal(lastPageHref("uk", "/coal/", { page: "3" }, 1), "/uk/coal");
});

const PLAIN = "PLAIN_QUERY";
const schemaStub = {
  GET_PRODUCTS_QUERY: PLAIN,
  GET_PRODUCTS_RANGE_QUERY: "RANGE_QUERY",
  GET_PRODUCTS_ORDER_QUERY: "ORDER_QUERY",
  PRODUCTS_ORDER_LIMIT: 250
};

const card = (i) => ({
  id: `${i}-item`,
  attributes: {
    name: `Item ${i}`,
    compositeId: `${i}-item`,
    category: { data: { attributes: { name: "coal" } } },
    brand: { data: { attributes: { name: "a", slug: "a" } } }
  }
});

// Strapi pages by the size it is asked for.
const plainStrapi =
  (total) =>
  async (query, { page = 1, pageSize }) => {
    assert.equal(query, PLAIN);
    const count = Math.max(
      0,
      Math.min(pageSize, total - (page - 1) * pageSize)
    );
    return {
      products: {
        data: Array.from({ length: count }, (_, i) =>
          card((page - 1) * pageSize + i)
        ),
        meta: {
          pagination: {
            page,
            pageSize,
            pageCount: Math.ceil(total / pageSize),
            total
          }
        }
      }
    };
  };

const loadList = (total) => {
  const strapi = plainStrapi(total);
  const load = createLoader({
    "@/query/schema": schemaStub,
    "@/lib/server": {
      cachedQuery: async ({ query, variables }) => ({
        data: await strapi(query, variables)
      })
    }
  });
  return {
    ...load(resolve(src, "lib/productList.ts")),
    ...load(resolve(src, "lib/listingRobots.ts"))
  };
};

const listAt = async (total, input) => {
  try {
    return {
      list: await loadList(total).getInitialProductList({
        locale: "ru",
        category: "coal",
        path: "coal",
        ...input
      })
    };
  } catch (error) {
    return { error };
  }
};

test("a page past the end answers a permanent redirect to the last page", async () => {
  const { error } = await listAt(100, {
    searchParams: { "brand.slug": "crown", page: "9" }
  });
  assert.deepEqual(redirectOf(error), {
    url: "/ru/coal?brand.slug=crown&page=3",
    status: 308
  });
});

test("a listing of one page or none sends a page past the end to its clean URL", async () => {
  for (const total of [37, 0]) {
    const { error } = await listAt(total, { searchParams: { page: "2" } });
    assert.deepEqual(
      redirectOf(error),
      { url: "/ru/coal", status: 308 },
      String(total)
    );
  }
});

test("the last page, a page in range and the first page render", async () => {
  for (const [searchParams, total, products] of [
    [{ page: "3" }, 100, 4],
    [{ page: "2" }, 100, 48],
    [{ page: "1" }, 37, 37],
    [{ page: "1" }, 0, 0],
    [{}, 0, 0],
    [{ page: "abc" }, 37, 37],
    [{ page: "10000" }, 37, 37]
  ]) {
    const { list, error } = await listAt(total, { searchParams });
    assert.equal(error, undefined, `${JSON.stringify(searchParams)} ${error}`);
    assert.equal(list.products.length, products, JSON.stringify(searchParams));
  }
});

test("the tobacco section counts its last page in pages of 48", async () => {
  for (const page of ["5", "7", "99"]) {
    const { error } = await listAt(162, {
      locale: "uk",
      category: "tobacco",
      path: "tobacco/swipe",
      searchParams: { page }
    });
    assert.deepEqual(
      redirectOf(error),
      {
        url: "/uk/tobacco/swipe?page=4",
        status: 308
      },
      page
    );
  }
});

test("a read that does not name its listing keeps a page past the end not found", async () => {
  const { error } = await listAt(37, {
    path: undefined,
    searchParams: { page: "2" }
  });
  assert.ok(isNotFound(error), String(error));
});

test("metadata of a page past the end leaves the answer to the page", async () => {
  const { getListingSnapshot } = loadList(37);
  assert.deepEqual(
    await getListingSnapshot({
      locale: "ru",
      category: "coal",
      searchParams: { page: "2" }
    }),
    { list: null, robots: undefined }
  );
});

const walk = (dir) =>
  readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });

const calls = (source) =>
  [...source.matchAll(/getInitialProductList\(\{([\s\S]*?)\}\)/g)].map(
    ([, body]) => body
  );

// A page route's own path, with each dynamic segment taken from its params.
const routePath = (file) =>
  relative(join(src, "app/[locale]"), file)
    .split(sep)
    .slice(0, -1)
    .map((segment) =>
      segment.replace(/^\[(\w+)\]$/, (_, name) => `\${params.${name}}`)
    )
    .join("/");

test("every listing read of a request names the listing's own path", () => {
  const files = [
    ...walk(join(src, "app/[locale]")).filter((file) => /\.tsx$/.test(file)),
    join(src, "lib/catalogLanding.tsx")
  ];
  const seen = [];
  for (const file of files) {
    const source = readFileSync(file, "utf8");
    for (const body of calls(source)) {
      if (!/^\s*searchParams,?$/m.test(body)) continue;
      const path = body.match(/^\s*path: (.+?),?$/m)?.[1];
      const name = relative(src, file).split(sep).join("/");
      assert.ok(path, `${name} reads the request's list without its path`);
      seen.push(name);
      if (file.endsWith(`${sep}page.tsx`)) {
        const expected = routePath(file);
        assert.ok(
          path === `"${expected}"` || path === `\`${expected}\``,
          `${name}: ${path} is not ${expected}`
        );
      } else if (file.endsWith("catalogLanding.tsx")) {
        assert.equal(path, "landingPath(landing)", name);
      } else {
        const canonical = source.match(
          /buildAlternates\(\s*locale,\s*(`[^`]+`)/
        )?.[1];
        assert.equal(path, canonical, `${name} canonical path`);
      }
    }
  }
  assert.equal(seen.length, 23);
});
