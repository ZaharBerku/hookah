import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { mock, test } from "node:test";

import { createLoader, src } from "./support/load-tsx.mjs";

const load = createLoader({});
const { SUBTYPES, isSubtypeOf, subtypeSlugs } = load(
  resolve(src, "utils/catalog/subtypes.ts")
);
const { getListingSubtypeMessages } = load(
  resolve(src, "utils/catalog/listingType.ts")
);

const messages = Object.fromEntries(
  ["uk", "ru"].map((locale) => [
    locale,
    JSON.parse(
      readFileSync(
        new URL(`../messages/${locale}.json`, import.meta.url),
        "utf8"
      )
    )
  ])
);

const registered = Object.entries(SUBTYPES).flatMap(([type, slugs]) =>
  slugs.map((slug) => [type, slug])
);

test("the registry lists the bowl sub-categories in menu order", () => {
  assert.deepEqual(subtypeSlugs("chasha"), [
    "hlyniani",
    "elektronni",
    "sylikonovi"
  ]);
  assert.deepEqual(subtypeSlugs("kolbi"), []);
  assert.deepEqual(subtypeSlugs("__proto__"), []);
  assert.deepEqual(subtypeSlugs("constructor"), []);
});

test("registry slugs match the messages in both locales", () => {
  for (const [locale, catalog] of Object.entries(messages)) {
    for (const [type, slug] of registered) {
      const entry = catalog.Accessory.Types[type]?.Subtypes?.[slug];
      assert.equal(typeof entry?.title, "string", `${locale} ${type}/${slug}`);
      assert.equal(
        typeof entry?.Metadata?.title,
        "string",
        `${locale} ${type}/${slug} metadata`
      );
    }
  }
});

const isSubtypeLink = (segments) =>
  segments.length === 3 &&
  segments[0] === "accessory" &&
  isSubtypeOf(segments[1], segments[2]);

const linkSegments = (items) =>
  (items ?? []).flatMap((item) => {
    const segments =
      typeof item.link === "string" ? item.link.split("/").filter(Boolean) : [];
    return [
      ...(segments.length && !isSubtypeLink(segments) ? [segments.at(-1)] : []),
      ...linkSegments(item.list)
    ];
  });

test("subtype slugs never collide with brand or type slugs", () => {
  const subtypeSet = new Set(registered.map(([, slug]) => slug));
  for (const catalog of Object.values(messages)) {
    const taken = [
      ...Object.keys(catalog.Hookah?.Brands ?? {}),
      ...Object.keys(catalog.Tobacco?.Brands ?? {}),
      ...Object.keys(catalog.Coal?.Brands ?? {}),
      ...Object.keys(catalog.Coal?.Types ?? {}),
      ...Object.keys(catalog.Accessory.Types),
      ...Object.values(catalog.Accessory.Types).flatMap((entry) =>
        Object.keys(entry?.Brands ?? {})
      ),
      ...linkSegments(catalog.Nav.menu)
    ];
    assert.ok(taken.length > 0);
    for (const slug of taken) {
      assert.ok(!subtypeSet.has(slug), `${slug} is also a sub-category`);
    }
  }
});

test("isSubtypeOf rejects other types and prototype keys", () => {
  assert.equal(isSubtypeOf("chasha", "hlyniani"), true);
  assert.equal(isSubtypeOf("chasha", "elektronni"), true);
  assert.equal(isSubtypeOf("chasha", "sylikonovi"), true);
  assert.equal(isSubtypeOf("kolbi", "hlyniani"), false);
  assert.equal(isSubtypeOf("chasha", "constructor"), false);
  assert.equal(isSubtypeOf("chasha", "gorilla"), false);
  assert.equal(isSubtypeOf("__proto__", "x"), false);
  assert.equal(isSubtypeOf("constructor", "length"), false);
});

test("getListingSubtypeMessages reads only registered subtypes", () => {
  const catalog = {
    Accessory: {
      Types: {
        chasha: {
          title: "Bowls",
          Subtypes: {
            hlyniani: { title: "Clay bowls" },
            elektronni: { Metadata: {} },
            unknown: { title: "Unknown" }
          }
        },
        kolbi: { title: "Bases", Subtypes: { hlyniani: { title: "x" } } }
      }
    }
  };
  assert.deepEqual(
    getListingSubtypeMessages(catalog, "Accessory", "chasha", "hlyniani"),
    { title: "Clay bowls" }
  );
  assert.equal(
    getListingSubtypeMessages(catalog, "Accessory", "chasha", "elektronni"),
    undefined
  );
  assert.equal(
    getListingSubtypeMessages(catalog, "Accessory", "chasha", "unknown"),
    undefined
  );
  assert.equal(
    getListingSubtypeMessages(catalog, "Accessory", "kolbi", "hlyniani"),
    undefined
  );
  assert.equal(
    getListingSubtypeMessages(catalog, "Accessory", "chasha", "__proto__"),
    undefined
  );
  assert.equal(
    getListingSubtypeMessages({}, "Accessory", "chasha", "hlyniani"),
    undefined
  );
  const proto = Object.create({ hlyniani: { title: "Inherited" } });
  assert.equal(
    getListingSubtypeMessages(
      { Accessory: { Types: { chasha: { title: "B", Subtypes: proto } } } },
      "Accessory",
      "chasha",
      "hlyniani"
    ),
    undefined
  );
  const real = getListingSubtypeMessages(
    messages.uk,
    "Accessory",
    "chasha",
    "hlyniani"
  );
  assert.equal(typeof real?.title, "string");
});

const subtypeRow = (slug) => ({ id: slug, attributes: { name: slug, slug } });

const loadSubtypeLib = (cachedQuery) =>
  createLoader({
    "@/lib/server": { cachedQuery },
    "next-intl/server": {
      getMessages: async ({ locale }) => messages[locale]
    }
  })(resolve(src, "lib/subtypes.ts"));

test("loadSubtypes keeps only populated registry slugs", async () => {
  const calls = [];
  const { loadSubtypes } = loadSubtypeLib(async (request) => {
    calls.push(request);
    return {
      data: {
        subtypes: {
          data: ["sylikonovi", "hlyniani", "unknown-x", "hlyniani"].map(
            subtypeRow
          )
        }
      }
    };
  });
  const result = await loadSubtypes("uk", "chasha");
  assert.deepEqual(
    result.map(({ slug }) => slug),
    ["hlyniani", "sylikonovi"]
  );
  assert.equal(calls.length, 1);
  assert.deepEqual(await loadSubtypes("uk", "kolbi"), []);
  assert.equal(calls.length, 1);
});

test("loadSubtypes reads the requested locale", async () => {
  let variables;
  const { loadSubtypes } = loadSubtypeLib(async (request) => {
    variables = request.variables;
    return { data: { subtypes: { data: [] } } };
  });
  await loadSubtypes("ru", "chasha");
  assert.deepEqual(variables, { type: "chasha", locale: "ru" });
});

test("loadSubtypes throws on CMS failure and subtypeChips returns []", async () => {
  const failing = loadSubtypeLib(async () => {
    throw new Error("boom");
  });
  await assert.rejects(failing.loadSubtypes("uk", "chasha"), /boom/);
  await assert.rejects(
    loadSubtypeLib(async () => ({ data: { subtypes: null } })).loadSubtypes(
      "uk",
      "chasha"
    )
  );
  const log = mock.method(console, "error", () => {});
  assert.deepEqual(await failing.subtypeChips("uk", "chasha"), []);

  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const { subtypeChips } = loadSubtypeLib(() => new Promise(() => {}));
    const pending = subtypeChips("uk", "chasha");
    await new Promise((done) => setImmediate(done));
    mock.timers.tick(5000);
    assert.deepEqual(await pending, []);
    assert.equal(log.mock.callCount(), 2);
  } finally {
    mock.timers.reset();
    log.mock.restore();
  }
});

test("loadSubtypeBrands passes locale, type and subtype", async () => {
  let variables;
  const brands = [{ id: "1" }];
  const { loadSubtypeBrands } = loadSubtypeLib(async (request) => {
    variables = request.variables;
    return { data: { brands: { data: brands } } };
  });
  assert.equal(await loadSubtypeBrands("ru", "chasha", "hlyniani"), brands);
  assert.deepEqual(variables, {
    locale: "ru",
    type: "chasha",
    subtype: "hlyniani"
  });
});

const sitemapProduct = (id, type, brand, subtype, updatedAt) => ({
  attributes: {
    compositeId: id,
    updatedAt,
    category: { data: { attributes: { name: "accessory" } } },
    type: { data: { attributes: { slugType: type } } },
    brand: { data: { attributes: { slug: brand } } },
    subtype: subtype
      ? {
          data: {
            attributes: { slug: subtype, updatedAt: "2026-03-01T00:00:00.000Z" }
          }
        }
      : null
  }
});

test("sitemap lists only populated sub-categories", () => {
  const products = [
    sitemapProduct(
      "1",
      "chasha",
      "gorilla",
      "hlyniani",
      "2026-02-01T00:00:00.000Z"
    ),
    sitemapProduct("2", "chasha", "lavart", null, "2026-05-01T00:00:00.000Z"),
    sitemapProduct("3", "kolbi", "x", "hlyniani", "2026-06-01T00:00:00.000Z")
  ];
  const { buildLastmodIndex } = load(
    resolve(src, "utils/seo/sitemapLastmod.ts")
  );
  const { default: sitemapTypes } = load(resolve(src, "app/sitemapTypes.ts"));
  const index = buildLastmodIndex(products);
  const entries = sitemapTypes(index, products);
  const paths = entries.map(({ url }) => new URL(url).pathname);
  for (const locale of ["uk", "ru"]) {
    assert.ok(paths.includes(`/${locale}/accessory/chasha/hlyniani`));
    assert.ok(paths.includes(`/${locale}/accessory/chasha/hlyniani/gorilla`));
    assert.ok(!paths.includes(`/${locale}/accessory/chasha/hlyniani/lavart`));
    assert.ok(!paths.includes(`/${locale}/accessory/kolbi/hlyniani`));
    assert.ok(!paths.some((path) => path.includes("elektronni")));
  }
  assert.equal(
    index.uk.get("accessory/chasha/hlyniani")?.toISOString(),
    "2026-03-01T00:00:00.000Z"
  );
  assert.equal(
    index.uk.get("accessory/chasha/hlyniani/gorilla")?.toISOString(),
    "2026-03-01T00:00:00.000Z"
  );
  assert.equal(index.uk.get("accessory/kolbi/hlyniani"), undefined);
  assert.equal(
    index.uk.get("accessory/chasha")?.toISOString(),
    "2026-05-01T00:00:00.000Z"
  );
});

test("the mobile menu goes back from a sub-category to chasha", () => {
  const { getSelectObject } = load(
    resolve(src, "utils/helpers/getSelectObject.ts")
  );
  for (const catalog of Object.values(messages)) {
    const item = getSelectObject(
      catalog.Nav.menu,
      "/accessory/chasha/hlyniani"
    );
    assert.equal(item?.link, "/accessory/chasha");
  }
});

test("the chasha menu nests brands under sub-categories like coal", () => {
  for (const catalog of Object.values(messages)) {
    const accessories = catalog.Nav.menu.find(
      ({ link }) => link === "/accessory"
    );
    const chasha = accessories.list.find(
      ({ link }) => link === "/accessory/chasha"
    );
    const subtypeLinks = chasha.list.map(({ link }) => link);
    assert.equal(subtypeLinks[0], "/accessory/chasha/hlyniani");
    for (const item of chasha.list) {
      const [, , , subtype, extra] = item.link.split("/");
      assert.equal(extra, undefined, item.link);
      assert.ok(isSubtypeOf("chasha", subtype), item.link);
      assert.ok(item.list?.length, item.link);
      for (const brand of item.list) {
        assert.match(
          brand.link,
          new RegExp(`^${item.link}/[a-z0-9-]+$`),
          brand.link
        );
        assert.equal(brand.list, undefined, brand.link);
      }
    }
  }
});
