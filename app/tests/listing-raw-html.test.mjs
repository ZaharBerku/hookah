import assert from "node:assert/strict";
import { resolve } from "node:path";
import { PassThrough } from "node:stream";
import { text } from "node:stream/consumers";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const React = appRequire("react");
const { renderToPipeableStream } = appRequire("react-dom/server");

const h = React.createElement;
// React streams a finished Suspense boundary out of order once the bytes already flushed plus the boundary pass a threshold.
const products = Array.from({ length: 24 }, (_, index) => ({
  id: String(index),
  description: "x".repeat(1000)
}));

// Listings pull molecules by path as well, so every one of them prints its text.
const Molecule = ({ intro }) => h("p", null, intro);

const load = createLoader({
  "@/componets/atoms": {
    Typography: ({ tag, text }) => h(tag, null, text)
  },
  "@/componets/molecules": new Proxy({}, { get: () => Molecule }),
  "@/componets/organisms": {
    Cards: () => h("div", { id: "skeleton" }),
    ProductSection: ({ data }) =>
      data.map(({ id, description }) =>
        h("a", { key: id, href: `/uk/coal/${id}` }, description)
      ),
    WrapperProductWithFilter: ({ children }) => children
  },
  "react-hot-toast": { error: () => {} },
  "next-intl": { useLocale: () => "uk", useTranslations: () => (key) => key },
  "next/navigation": { useSearchParams: () => new URLSearchParams() },
  "@/hooks": {
    useGetAllSearchParams: () => ({}),
    useProductListCache: () => ({
      updateCache: () => {},
      invalidateCache: () => {},
      getCacheKey: () => ""
    })
  },
  "@/hooks/useListPage": { useListPage: () => 1 },
  "@/hooks/usePageHref": { usePageHref: () => () => "" },
  "@/hooks/useRunQuery": { useRunQuery: () => async () => ({}) },
  "@/utils/helpers": { getLocale: ({ locale }) => locale }
});
const { buildListFilters, listKey } = load(
  resolve(src, "utils/catalog/filters.ts")
);

const streamedHtml = (element) =>
  new Promise((done, fail) => {
    const { pipe } = renderToPipeableStream(element, {
      onError: fail,
      onAllReady: () => done(text(pipe(new PassThrough())))
    });
  });

for (const [name, scope] of [
  ["ProductsPage", {}],
  ["BrandPage", { brandSlug: "yahya" }]
]) {
  test(`${name} streams its heading, intro and cards in order inside main`, async () => {
    const Page = load(resolve(src, `componets/pages/${name}.tsx`))[name];
    const filters = buildListFilters({
      category: "coal",
      ...scope,
      urlFilters: {}
    });
    const html = await streamedHtml(
      h(
        "main",
        null,
        h(Page, {
          label: "Coal",
          intro: "Coal for hookahs",
          category: "coal",
          list: null,
          slugBrand: scope.brandSlug,
          loading: false,
          initialList: {
            key: listKey("uk", filters, "recommended"),
            products,
            pagination: { page: 1, pageSize: 24, pageCount: 1, total: 24 }
          }
        })
      )
    );

    assert.equal(
      /<template id="B:|<div hidden id="S:|id="skeleton"/.test(html),
      false
    );
    const main = html.slice(html.indexOf("<main"), html.indexOf("</main>"));
    const positions = [
      "<h1",
      "Coal for hookahs",
      'href="/uk/coal/0"',
      'href="/uk/coal/23"'
    ].map((part) => main.indexOf(part));
    assert.ok(!positions.includes(-1));
    assert.deepEqual(
      positions,
      positions.toSorted((a, b) => a - b)
    );
  });
}

test("a Suspense boundary around the same list is streamed after main", async () => {
  const html = await streamedHtml(
    h(
      "main",
      null,
      h(
        React.Suspense,
        { fallback: h("div", { id: "skeleton" }) },
        products.map(({ id, description }) =>
          h("a", { key: id, href: `/uk/coal/${id}` }, description)
        )
      )
    )
  );

  assert.ok(html.includes('<div hidden id="S:'));
  assert.ok(html.indexOf('href="/uk/coal/0"') > html.indexOf("</main>"));
});
