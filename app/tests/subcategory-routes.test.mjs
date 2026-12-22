import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { test } from "node:test";

import { appRequire, createLoader, src } from "./support/load-tsx.mjs";
import { isNotFound as notFound } from "./support/next-store.mjs";

const { createTranslator } = appRequire("next-intl");
const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(new URL(`../messages/${locale}.json`, import.meta.url))
    )
  ])
);

const SUBTYPE_TYPES = ["chasha", "kolbi", "mundshtuki", "shlangi"];
const SectionText = () => null;

const routeDir = (subtype) =>
  resolve(src, `app/[locale]/accessory/[type]/${subtype}`);

const loadRoute = (
  subtype,
  { brandPage = false, total = 1, failCms = false } = {}
) => {
  const answer = async ({ query, variables }) => {
    const name = query.definitions.find((d) => d.kind === "OperationDefinition")
      .name.value;
    if (failCms) throw new Error("Strapi unavailable");
    if (name === "GetTypes")
      return {
        data: {
          types: {
            data: SUBTYPE_TYPES.includes(variables.slug)
              ? [{ attributes: { logo: null } }]
              : []
          }
        }
      };
    if (name === "GetSubtypeBrands") {
      return {
        data: {
          brands: {
            data: total
              ? [
                  {
                    id: "1",
                    attributes: { name: "Gorilla", slug: "gorilla", logo: null }
                  },
                  {
                    id: "2",
                    attributes: {
                      name: "Storm Hookah",
                      slug: "storm",
                      logo: null
                    }
                  }
                ]
              : []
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
            pagination: { total, page: 1, pageSize: 24, pageCount: 1 }
          }
        },
        counted: { meta: { pagination: { total: 0 } } }
      }
    };
  };
  return createLoader({
    "@/componets/molecules": { Breadcrumb: () => null, Head: () => null },
    "@/componets/pages": { ProductsPage: () => null, BrandPage: () => null },
    "@/componets/organisms": { SectionFAQ: () => null, SectionText },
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

test("an empty material page renders unindexed, its brand pages 404", async () => {
  for (const locale of ["uk", "ru"]) {
    const listing = loadRoute("elektronni", { total: 0 });
    const params = { locale, type: "chasha" };
    const tree = await listing.default({ params, searchParams: {} });
    assert.ok(tree);
    const meta = await listing.generateMetadata({ params, searchParams: {} });
    assert.deepEqual(meta.robots, { index: false, follow: true });
    assert.equal(
      breadcrumbOf(tree).at(-1).name,
      messages[locale].Accessory.Types.chasha.Subtypes.elektronni.name
    );
    const filled = loadRoute("elektronni");
    const filledMeta = await filled.generateMetadata({
      params,
      searchParams: {}
    });
    assert.equal(filledMeta.robots, undefined);

    const brand = loadRoute("elektronni", { brandPage: true, total: 0 });
    for (const fn of both(brand)) {
      await assert.rejects(
        fn({ params: { ...params, brand: "gorilla" }, searchParams: {} }),
        notFound
      );
    }
  }
});

test("an unknown material slug answers 404", async () => {
  const { subtypeListingPage, subtypeListingMetadata } = createLoader({
    "@/componets/molecules": { Breadcrumb: () => null },
    "@/componets/pages": { ProductsPage: () => null },
    "@/componets/organisms": { SectionFAQ: () => null, SectionText },
    "next-intl/server": {
      getMessages: async ({ locale }) => messages[locale],
      getTranslations: async () => () => ""
    },
    "@/lib/server": {
      cachedQuery: async () => {
        throw new Error("no CMS call expected");
      }
    }
  })(resolve(src, "app/[locale]/accessory/[type]/_subtype/listing.tsx"));
  for (const [subtype, type] of [
    ["nope", "chasha"],
    ["constructor", "chasha"],
    ["hlyniani", "kolbi"]
  ]) {
    for (const fn of [subtypeListingPage, subtypeListingMetadata]) {
      await assert.rejects(
        fn(subtype, { params: { locale: "uk", type }, searchParams: {} }),
        notFound
      );
    }
  }
});

test("a CMS failure is an error, not a 404", async () => {
  for (const brandPage of [false, true]) {
    const route = loadRoute("hlyniani", { brandPage, failCms: true });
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
      locale === "uk"
        ? "Глиняні чаші Gorilla для кальяну. У каталозі Hookah Store — 1 позиція. Відправляємо замовлення з Києва Новою поштою по всій Україні."
        : "Глиняные чаши Gorilla для кальяна. В каталоге Hookah Store 1 позиция. Отправляем заказы из Киева Новой почтой по всей Украине."
    );
    const ownMeta = await brand.generateMetadata({
      params: { locale, type: "chasha", brand: "storm" },
      searchParams: {}
    });
    assert.equal(
      ownMeta.description,
      messages[locale].Accessory.Types.chasha.Subtypes.hlyniani.Brands.storm
        .Metadata.description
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
  for (const slug of new Set(Object.values(SUBTYPES).flat())) {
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

test("flask, mouthpiece and hose sub-categories render their own texts", async (t) => {
  withBaseUrl(t);
  for (const [type, subtype] of [
    ["kolbi", "pid-ushchilnyuvach"],
    ["kolbi", "pid-rizbu-ta-klik"],
    ["mundshtuki", "z-oholodzhuvachem"],
    ["shlangi", "z-oholodzhuvachem"]
  ]) {
    const listing = loadRoute(subtype);
    for (const locale of ["uk", "ru"]) {
      const entry = messages[locale].Accessory.Types[type].Subtypes[subtype];
      const params = { locale, type };
      const meta = await listing.generateMetadata({ params, searchParams: {} });
      const path = `accessory/${type}/${subtype}`;
      assert.equal(meta.title, entry.Metadata.title);
      assert.equal(meta.description, entry.Metadata.description);
      assert.equal(meta.alternates.canonical, `${BASE}/${locale}/${path}`);
      const tree = await listing.default({ params, searchParams: {} });
      const children = [tree.props.children].flat();
      assert.deepEqual(
        children.find((child) => child?.type === SectionText)?.props.sections,
        entry.sections,
        `${locale} ${path}`
      );
      assert.equal(breadcrumbOf(tree).at(-1).name, entry.name);
      assert.equal(breadcrumbOf(tree).at(-1).path, `/${locale}/${path}`);
      const jsonLd = children.find((child) => child?.props?.structuredData)
        ?.props.structuredData;
      assert.equal(jsonLd["@type"], "FAQPage");
      assert.deepEqual(
        jsonLd.mainEntity.map(({ name }) => name),
        entry.faq.map(({ title }) => title)
      );
      assert.doesNotMatch(JSON.stringify(jsonLd), /\]\(/);
    }
  }
  for (const type of ["kolbi", "chasha"]) {
    await assert.rejects(
      loadRoute("z-oholodzhuvachem").default({
        params: { locale: "uk", type },
        searchParams: {}
      }),
      notFound
    );
  }
});

test("bowl sub-categories keep rendering without an intro block", async () => {
  const tree = await loadRoute("hlyniani").default({
    params: { locale: "uk", type: "chasha" },
    searchParams: {}
  });
  assert.equal(
    [tree.props.children].flat().some((child) => child?.type === SectionText),
    false
  );
});

test("sub-category intro links point to live pages of the same locale", async () => {
  const { isLiveRoute } = await import("./support/live-routes.mjs");
  for (const locale of ["uk", "ru"]) {
    for (const [type, entry] of Object.entries(
      messages[locale].Accessory.Types
    )) {
      for (const [subtype, node] of Object.entries(entry.Subtypes ?? {})) {
        const text = (node.sections ?? [])
          .flatMap(({ paragraphs }) => paragraphs)
          .join("\n");
        const hrefs = [...text.matchAll(/\]\(([^)]+)\)/g)].map((m) => m[1]);
        if (node.sections) assert.ok(hrefs.length >= 3, `${type}/${subtype}`);
        for (const href of hrefs) {
          assert.match(href, new RegExp(`^/${locale}/`), href);
          assert.ok(isLiveRoute(messages[locale], href), `${href} is not live`);
          assert.notEqual(href, `/${locale}/accessory/${type}/${subtype}`);
        }
        if (locale === "ru") {
          assert.doesNotMatch(JSON.stringify(node), /[іїєґІЇЄҐ]/, subtype);
        }
      }
    }
  }
});
