import assert from "node:assert/strict";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { redirectOf } from "./support/next-store.mjs";

const BASE = "https://hookahstore.com.ua";
const withBase = (t) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  process.env.NEXT_PUBLIC_BASE_URL = BASE;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
};

test("robots lets crawlers into clean page URLs but not filtered ones", (t) => {
  withBase(t);
  const {
    rules: [rules]
  } = createLoader({})(resolve(src, "app/robots.ts")).default();
  const matches = (path) => (pattern) =>
    new RegExp(
      `^${pattern.replace(/[.?]/g, "\\$&").replaceAll("*", ".*")}`
    ).test(path);
  const longest = (path, patterns) =>
    Math.max(-1, ...patterns.filter(matches(path)).map(({ length }) => length));
  const canCrawl = (path) =>
    longest(path, rules.allow) >= longest(path, rules.disallow);

  for (const path of [
    "/uk/hookah?page=2",
    "/ru/tobacco/molfar?page=12",
    "/uk/accessory/chasha/gorilla?page=3"
  ]) {
    assert.equal(canCrawl(path), true, path);
  }
  for (const path of [
    "/uk/hookah?page=2&brand.slug.in=karma",
    "/uk/hookah?price.between=1,2&page=2",
    "/uk/hookah?brand.slug.in=karma",
    "/uk/hookah?utm_source=x"
  ]) {
    assert.equal(canCrawl(path), false, path);
  }
});

test("a listing page beyond the first is its own canonical in both locales", (t) => {
  withBase(t);
  const { buildAlternates } = createLoader({})(
    resolve(src, "utils/seo/alternates.ts")
  );
  assert.deepEqual(buildAlternates("ru", "hookah", 3), {
    canonical: `${BASE}/ru/hookah?page=3`,
    languages: {
      uk: `${BASE}/uk/hookah?page=3`,
      ru: `${BASE}/ru/hookah?page=3`,
      "x-default": `${BASE}/uk/hookah?page=3`
    }
  });
  assert.equal(
    buildAlternates("uk", "hookah", 1).canonical,
    `${BASE}/uk/hookah`
  );
  assert.equal(buildAlternates("uk", "").canonical, `${BASE}/uk`);
});

const productList = (answer) => {
  const calls = [];
  const module = createLoader({
    "@/lib/server": {
      cachedQuery: async (options) => {
        calls.push(options);
        return { data: answer(options.variables) };
      }
    }
  })(resolve(src, "lib/productList.ts"));
  return { ...module, calls };
};

test("only an unfiltered page number becomes the canonical page", () => {
  const { canonicalListPage } = productList(() => ({}));
  assert.equal(canonicalListPage({ page: "2" }), 2);
  assert.equal(canonicalListPage({ page: ["5", "3"] }), 3);
  assert.equal(canonicalListPage({ page: "2", utm_source: "x" }), 2);
  assert.equal(canonicalListPage({ page: "2", "brand.slug.in": "karma" }), 1);
  assert.equal(
    canonicalListPage({ page: "2", "subtype.slug.in": "hlyniani" }),
    1
  );
  for (const page of ["0", "-1", "1.5", "abc", "02", "", "100000"]) {
    assert.equal(canonicalListPage({ page }), 1, page);
  }
  assert.equal(canonicalListPage(), 1);
});

const relation = (attributes) => ({ data: { attributes } });
const card = {
  id: "1",
  attributes: {
    category: relation({ name: "tobacco" }),
    brand: relation({ slug: "molfar" }),
    previewImage: relation({ url: "/image.webp" })
  }
};
const listAnswer = ({ page }) => ({
  products: {
    data: [card],
    meta: { pagination: { page, pageCount: 3, pageSize: 24, total: 50 } }
  }
});

test("the server renders the requested page of a listing", async () => {
  const { getInitialProductList, calls } = productList(listAnswer);
  const list = await getInitialProductList({
    locale: "uk",
    category: "tobacco",
    searchParams: { page: "3" }
  });
  assert.equal(calls[0].variables.page, 3);
  assert.equal(list.pagination.page, 3);
});

test("a page past the last one redirects to the last page", async () => {
  const { getInitialProductList } = productList(listAnswer);
  await assert.rejects(
    getInitialProductList({
      locale: "uk",
      category: "tobacco",
      searchParams: { page: "4" },
      path: "tobacco"
    }),
    (error) => {
      assert.deepEqual(redirectOf(error), {
        url: "/uk/tobacco?page=3",
        status: 308
      });
      return true;
    }
  );
  const empty = productList(() => ({
    products: {
      data: [],
      meta: { pagination: { page: 1, pageCount: 0, pageSize: 24, total: 0 } }
    }
  }));
  const list = await empty.getInitialProductList({
    locale: "uk",
    category: "tobacco"
  });
  assert.deepEqual(list.products, []);
});

const renderSection = (paginationData, props = {}) => {
  const React = appRequire("react");
  const { renderToStaticMarkup } = appRequire("react-dom/server");
  const { Button } = createLoader({
    "@/utils/navigation": { Link: () => null }
  })(resolve(src, "componets/atoms/Button/index.tsx"));
  const { ProductSection } = createLoader({
    "@/componets/atoms": { Button, Icon: () => null },
    "@/hoc": { WrapperActionsProduct: ({ children }) => children },
    "../ProductList": { ProductList: () => null },
    "next-intl": { useTranslations: () => (key) => key }
  })(resolve(src, "componets/organisms/ProductSection/index.tsx"));
  return renderToStaticMarkup(
    React.createElement(ProductSection, {
      data: [card],
      paginationData,
      fetchPaginationProduct: async () => {},
      pageHref: (page) =>
        page > 1 ? `/uk/tobacco?page=${page}` : "/uk/tobacco",
      ...props
    })
  );
};

test("the listing links to its other pages with plain anchors", () => {
  const html = renderSection({ page: 1, pageCount: 9, pageSize: 24 });
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
  assert.deepEqual(hrefs, [
    "/uk/tobacco?page=2",
    "/uk/tobacco",
    "/uk/tobacco?page=2",
    "/uk/tobacco?page=3",
    "/uk/tobacco?page=9"
  ]);
  assert.match(html, /<a href="\/uk\/tobacco" aria-current="page"/);
  assert.match(html, /<nav aria-label="Pagination.label">/);
  assert.match(html, />Button.More.text<\/a>/);
});

test("pages around the current one stay linked and the last page has no more link", () => {
  const html = renderSection({ page: 9, pageCount: 9, pageSize: 24 });
  const hrefs = [...html.matchAll(/href="([^"]+)"/g)].map(([, href]) => href);
  assert.deepEqual(hrefs, [
    "/uk/tobacco",
    "/uk/tobacco?page=7",
    "/uk/tobacco?page=8",
    "/uk/tobacco?page=9"
  ]);
  assert.doesNotMatch(html, /Button.More.text/);
});

test("a single page listing has no pagination links", () => {
  const html = renderSection({ page: 1, pageCount: 1, pageSize: 24 });
  assert.doesNotMatch(html, /<nav|href=/);
});

const currentLinks = (html) =>
  [...html.matchAll(/<a href="([^"]+)" aria-current="page"/g)].map(
    ([, href]) => href
  );

test("the current page mark follows the URL page, not the pages loaded in place", () => {
  const loadedInPlace = { page: 3, pageCount: 9, pageSize: 24 };
  assert.deepEqual(
    currentLinks(renderSection(loadedInPlace, { currentPage: 2 })),
    ["/uk/tobacco?page=2"]
  );
  assert.deepEqual(currentLinks(renderSection(loadedInPlace)), [
    "/uk/tobacco?page=3"
  ]);
});
