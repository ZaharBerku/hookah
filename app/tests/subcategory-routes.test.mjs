import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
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

const routeDir = (subtype) =>
  resolve(src, `app/[locale]/accessory/[type]/${subtype}`);

const loadRoute = (
  subtype,
  { brandPage = false, subtypes = ["hlyniani"], failSubtypes = false } = {}
) => {
  const answer = async ({ query, variables }) => {
    const name = query.definitions.find((d) => d.kind === "OperationDefinition")
      .name.value;
    if (name === "GetTypes")
      return {
        data: {
          types: {
            data:
              variables.slug === "chasha"
                ? [{ attributes: { logo: null } }]
                : []
          }
        }
      };
    if (name === "GetPopulatedSubtypes") {
      if (failSubtypes) throw new Error("Strapi unavailable");
      return {
        data: {
          subtypes: {
            data:
              variables.type === "chasha"
                ? subtypes.map((slug) => ({
                    attributes: {
                      slug,
                      name: slug === "hlyniani" ? "Глиняні" : slug
                    }
                  }))
                : []
          }
        }
      };
    }
    if (name === "GetSubtypeBrands") {
      return {
        data: {
          brands: {
            data: [
              {
                id: "1",
                attributes: { name: "Gorilla", slug: "gorilla", logo: null }
              }
            ]
          }
        },
        loading: false
      };
    }
    return {
      data: {
        products: {
          data: [],
          meta: {
            pagination: { total: 1, page: 1, pageSize: 24, pageCount: 1 }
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
  })(resolve(routeDir(subtype), `${brandPage ? "[brand]/" : ""}page.tsx`));
};

const notFound = (error) => error.digest === "NEXT_NOT_FOUND";
const BASE = "https://hookahstore.com.ua";

const withBaseUrl = (t) => {
  const previous = process.env.NEXT_PUBLIC_BASE_URL;
  delete process.env.NEXT_PUBLIC_BASE_URL;
  t.after(() => {
    if (previous === undefined) delete process.env.NEXT_PUBLIC_BASE_URL;
    else process.env.NEXT_PUBLIC_BASE_URL = previous;
  });
};

const both = (route) => [route.default, route.generateMetadata];

test("sub-category routes 404 outside their type and for unknown brands", async () => {
  for (const locale of ["uk", "ru"]) {
    const listing = loadRoute("hlyniani");
    const brand = loadRoute("hlyniani", { brandPage: true });
    for (const fn of both(listing)) {
      for (const type of ["kolbi", "nope"]) {
        await assert.rejects(
          fn({ params: { locale, type }, searchParams: {} }),
          notFound
        );
      }
    }
    for (const fn of both(brand)) {
      for (const params of [
        { locale, type: "kolbi", brand: "gorilla" },
        { locale, type: "nope", brand: "gorilla" },
        { locale, type: "chasha", brand: "does-not-exist" }
      ]) {
        await assert.rejects(fn({ params, searchParams: {} }), notFound);
      }
    }
  }
});

test("an empty sub-category answers 404", async () => {
  for (const brandPage of [false, true]) {
    const route = loadRoute("elektronni", { brandPage });
    for (const fn of both(route)) {
      await assert.rejects(
        fn({
          params: { locale: "uk", type: "chasha", brand: "gorilla" },
          searchParams: {}
        }),
        notFound
      );
    }
  }
});

test("a CMS failure is an error, not a 404", async () => {
  for (const brandPage of [false, true]) {
    const route = loadRoute("hlyniani", { brandPage, failSubtypes: true });
    for (const fn of both(route)) {
      await assert.rejects(
        fn({
          params: { locale: "uk", type: "chasha", brand: "gorilla" },
          searchParams: {}
        }),
        (error) => !notFound(error) && /Strapi unavailable/.test(error.message)
      );
    }
  }
});

const breadcrumbOf = (tree) =>
  [tree.props.children].flat().find((child) => child?.props?.items).props.items;

test("sub-category pages set canonical, hreflang and breadcrumbs", async (t) => {
  withBaseUrl(t);
  const listing = loadRoute("hlyniani");
  const brand = loadRoute("hlyniani", { brandPage: true });
  for (const locale of ["uk", "ru"]) {
    const path = "accessory/chasha/hlyniani";
    const listingMeta = await listing.generateMetadata({
      params: { locale, type: "chasha" },
      searchParams: {}
    });
    assert.deepEqual(listingMeta.alternates, {
      canonical: `${BASE}/${locale}/${path}`,
      languages: {
        uk: `${BASE}/uk/${path}`,
        ru: `${BASE}/ru/${path}`,
        "x-default": `${BASE}/uk/${path}`
      }
    });
    const brandMeta = await brand.generateMetadata({
      params: { locale, type: "chasha", brand: "gorilla" },
      searchParams: {}
    });
    assert.equal(
      brandMeta.alternates.canonical,
      `${BASE}/${locale}/${path}/gorilla`
    );
    assert.equal(
      brandMeta.description,
      messages[
        locale
      ].Accessory.Types.chasha.Subtypes.hlyniani.Brands.description.replace(
        "{name}",
        "Gorilla"
      )
    );
  }

  const listingItems = breadcrumbOf(
    await listing.default({
      params: { locale: "uk", type: "chasha" },
      searchParams: {}
    })
  );
  assert.deepEqual(
    listingItems.slice(-2).map(({ name }) => name),
    ["Чаші", "Глиняні"]
  );
  assert.equal(listingItems.at(-1).path, "/uk/accessory/chasha/hlyniani");

  const brandItems = breadcrumbOf(
    await brand.default({
      params: { locale: "uk", type: "chasha", brand: "gorilla" },
      searchParams: {}
    })
  );
  assert.deepEqual(
    brandItems.slice(-3).map(({ name }) => name),
    ["Чаші", "Глиняні", "Gorilla"]
  );
  assert.equal(brandItems.at(-1).path, "/uk/accessory/chasha/hlyniani/gorilla");
});

test("every registered sub-category has both route files with literal config", () => {
  const { SUBTYPES } = createLoader({})(
    resolve(src, "utils/catalog/subtypes.ts")
  );
  for (const slug of SUBTYPES.chasha) {
    for (const file of ["page.tsx", "[brand]/page.tsx"]) {
      const path = resolve(routeDir(slug), file);
      assert.ok(existsSync(path), `${path} is missing`);
      const source = readFileSync(path, "utf8");
      assert.match(source, /export const dynamic = "force-dynamic";/);
      assert.match(source, /export const maxDuration = 45;/);
      assert.ok(source.includes(`const SUBTYPE = "${slug}";`));
    }
  }
});
