import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";

const { createTranslator } = appRequire("next-intl");
const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const loadRoute = (
  category,
  type,
  { brandPage = false, total = 1, failList = false } = {}
) => {
  const brand = { attributes: { name: "YAHYA", logo: null } };
  const knownTypes = {
    coal: ["kokosove", "gorihove"],
    accessory: ["chasha", "mundshtuki"]
  };
  const brands = (variables) => ({
    brands: {
      data:
        variables.slug === "does-not-exist" ||
        (variables.slugType && variables.slugType !== type)
          ? []
          : [brand]
    }
  });
  const answer = async ({ query, variables }) => {
    const name = query.definitions.find((d) => d.kind === "OperationDefinition")
      .name.value;
    if (name === "GetTypes")
      return {
        data: {
          types: {
            data: knownTypes[category]?.includes(variables.slug)
              ? [{ attributes: { logo: null } }]
              : []
          }
        }
      };
    if (name === "GetBrandBySlug" || name === "GetBrandsBySlugType") {
      return { data: brands(variables), loading: false };
    }
    if (failList) throw new Error("Strapi unavailable");
    const filteredTotal = variables.filters?.price ? 0 : total;
    return {
      data: {
        products: {
          data: [],
          meta: {
            pagination: {
              total: filteredTotal,
              page: 1,
              pageSize: 24,
              pageCount: filteredTotal ? 1 : 0
            }
          }
        },
        counted: { meta: { pagination: { total: 0 } } }
      }
    };
  };
  return createLoader({
    "@/componets/molecules": { Breadcrumb: () => null, Head: () => null },
    "@/componets/pages": { ProductsPage: () => null, BrandPage: () => null },
    "@/componets/organisms": { SectionFAQ: () => null },
    "next-intl/server": {
      getMessages: async ({ locale }) => messages[locale],
      getTranslations: async ({ locale, namespace }) =>
        createTranslator({
          locale,
          namespace,
          messages: messages[locale],
          onError: (error) => {
            throw error;
          }
        })
    },
    "@/lib/server": { cachedQuery: answer, getCachedQuery: answer }
  })(
    resolve(
      src,
      `app/[locale]/${category}/${["coal", "accessory"].includes(category) ? "[type]/" : ""}${brandPage ? "[brand]/" : ""}page.tsx`
    )
  );
};

const notFound = (error) => error.digest === "NEXT_NOT_FOUND";

for (const [category, type] of [
  ["coal", "kokosove"],
  ["accessory", "chasha"]
]) {
  test(`${category} rejects unknown types and mismatched brand/type routes before translations`, async () => {
    for (const locale of ["uk", "ru"]) {
      const typeRoute = loadRoute(category, type);
      const brandRoute = loadRoute(category, type, { brandPage: true });
      for (const fn of [typeRoute.default, typeRoute.generateMetadata]) {
        await assert.rejects(
          fn({ params: { locale, type: "does-not-exist" }, searchParams: {} }),
          notFound
        );
      }
      for (const fn of [brandRoute.default, brandRoute.generateMetadata]) {
        for (const params of [
          { locale, type: "does-not-exist", brand: "yahya" },
          { locale, type, brand: "does-not-exist" },
          {
            locale,
            type: category === "coal" ? "gorihove" : "mundshtuki",
            brand: "yahya"
          }
        ]) {
          await assert.rejects(fn({ params, searchParams: {} }), notFound);
        }
      }
      for (const fn of [
        typeRoute.default,
        typeRoute.generateMetadata,
        brandRoute.default,
        brandRoute.generateMetadata
      ]) {
        assert.ok(
          await fn({
            params: { locale, type, brand: "yahya" },
            searchParams: {}
          })
        );
      }
    }
  });
}

for (const [category, type, brandPage] of [
  ["accessory", "mundshtuki", false],
  ["coal", "kokosove", false],
  ["accessory", "chasha", true],
  ["coal", "kokosove", true],
  ["hookah", undefined, true],
  ["tobacco", undefined, true]
]) {
  test(`${category}/${type ?? ""}${brandPage ? "/[brand]" : ""} only noindexes a genuinely empty listing`, async () => {
    for (const locale of ["uk", "ru"]) {
      const params = { locale, type, brand: "yahya" };
      const empty = loadRoute(category, type, { brandPage, total: 0 });
      const input = { params, searchParams: {} };
      assert.deepEqual((await empty.generateMetadata(input)).robots, {
        index: false,
        follow: true
      });
      assert.ok(await empty.default(input));
      const nonempty = loadRoute(category, type, { brandPage });
      assert.equal((await nonempty.generateMetadata(input)).robots, undefined);
      assert.equal(
        (
          await nonempty.generateMetadata({
            params,
            searchParams: { "price.gt": "99999" }
          })
        ).robots,
        undefined
      );
      const failed = loadRoute(category, type, { brandPage, failList: true });
      assert.equal((await failed.generateMetadata(input)).robots, undefined);
    }
  });
}
