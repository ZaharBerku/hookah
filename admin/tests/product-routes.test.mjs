import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { CANCELLED } from "./order-fixtures.mjs";
import { SKIP_REASON, createTestImage, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { Client } = require("pg");
const routes = require("../src/storefront/product-routes");

const PRODUCT_UID = "api::product.product";
const CATALOG_PATH = "/graphql?storefront=catalog";
const ROUTE_QUERY = `query Route($locale: I18NLocaleCode!, $compositeId: String!) {
  productRoute(locale: $locale, compositeId: $compositeId) {
    exact { compositeId number path }
    byNumber { compositeId number path }
  }
}`;
const LIST_QUERY = `query List($locale: I18NLocaleCode!, $page: Int!) {
  products: products_connection(
    locale: $locale
    sort: "compositeId:asc"
    pagination: { page: $page, pageSize: 250 }
  ) {
    data {
      attributes {
        compositeId
        odId
        category { data { attributes { name } } }
        type { data { attributes { slugType } } }
        brand { data { attributes { slug } } }
      }
    }
    meta { pagination { pageCount } }
  }
}`;

const SEGMENTS = [
  "77-000",
  "77-009",
  "77-010",
  "77-059",
  "77-060",
  "77-old",
  "77",
  "404-shared",
  "404-previous",
  "405-previous",
  "406-previous",
  "501-archive",
  "501-present",
  "501-old",
  "502-old",
  "950-old",
  "00950-old",
  "610-shared",
  "610-previous",
  "611-previous",
  "701-amber",
  "701-old",
  "702-oak",
  "702-old",
  "808",
  "808-old",
  "808-present",
  "808-renamed",
  "809-old",
  "900-new",
  "900-old",
  "710-draft",
  "711-no-brand",
  "712-no-number",
  "712-old",
  "713-old",
  "catalog-heritage",
  "990-unknown",
  "0-amber",
  "2147483648-amber",
  `77-${"a".repeat(198)}`,
];

// The storefront's former full product index, computed from the published GraphQL lists.
const pathOf = ({ compositeId, category, type, brand }) => {
  const name = category?.data?.attributes?.name;
  const slug = brand?.data?.attributes?.slug;
  if (!slug || !compositeId) return;
  if (name === "accessory" || name === "coal") {
    const slugType = type?.data?.attributes?.slugType;
    if (slugType) return [name, slugType, slug, compositeId];
  }
  if (name === "hookah" || name === "tobacco") return [name, slug, compositeId];
};

const fullIndex = (uk, published) => {
  const known = new Map();
  for (const { attributes } of uk) {
    const path = pathOf(attributes);
    if (path) known.set(attributes.compositeId, { path, number: attributes.odId });
  }
  const byId = new Map();
  const byNumber = new Map();
  for (const { attributes } of published) {
    const route = known.get(attributes.compositeId);
    if (!route) continue;
    const entry = { compositeId: attributes.compositeId, ...route };
    byId.set(attributes.compositeId, entry);
    if (Number.isInteger(route.number)) byNumber.set(route.number, entry);
  }
  return { byId, byNumber };
};

const expectedLookup = (index, segment) => {
  const number = routes.productNumber(segment);
  const route = (entry) =>
    entry
      ? { compositeId: entry.compositeId, number: entry.number ?? null, path: entry.path }
      : null;
  if (number === undefined) return { exact: null, byNumber: null };
  return { exact: route(index.byId.get(segment)), byNumber: route(index.byNumber.get(number)) };
};

const graphql = async (app, token, path, query, variables) => {
  const response = await fetch(app.url + path, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token && { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ query, variables }),
  });
  return { status: response.status, body: await response.json() };
};

const readerToken = async (strapi) =>
  (
    await strapi.service("admin::api-token-content-api").create({
      name: `Route reader ${Date.now()}`,
      type: "read-only",
      lifespan: null,
    })
  ).accessKey;

const lookup = async (app, token, locale, compositeId) => {
  const { status, body } = await graphql(app, token, CATALOG_PATH, ROUTE_QUERY, {
    locale,
    compositeId,
  });
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.errors, undefined, JSON.stringify(body.errors));
  return body.data.productRoute;
};

// The storefront answer: the exact product first, else the owner of the segment's number.
const resolve = async (app, token, locale, segment) => {
  const { exact, byNumber } = await lookup(app, token, locale, segment);
  const winner = exact ?? byNumber;
  return winner && { match: exact ? "exact" : "number", ...winner };
};

const assertRoutesMatchFullIndex = async (app, token, segments = SEGMENTS) => {
  const list = async (locale) => {
    const rows = [];
    for (let page = 1; ; page++) {
      const { body } = await graphql(app, token, "/graphql", LIST_QUERY, { locale, page });
      assert.equal(body.errors, undefined, JSON.stringify(body.errors));
      rows.push(...body.data.products.data);
      if (page >= body.data.products.meta.pagination.pageCount) return rows;
    }
  };
  const uk = await list("uk");
  const indexes = { uk: fullIndex(uk, uk), ru: fullIndex(uk, await list("ru")) };
  for (const locale of ["uk", "ru"]) {
    for (const segment of segments) {
      assert.deepEqual(
        await lookup(app, token, locale, segment),
        expectedLookup(indexes[locale], segment),
        `${locale}/${segment}`,
      );
    }
  }
};

const createCatalog = (strapi) => {
  const db = strapi.db.connection;
  const documents = (kind) => strapi.documents(`api::${kind}.${kind}`);
  const published = (kind, data, locale) =>
    documents(kind).create({ data, locale, status: "published" });
  let records;
  let serial = 0;

  const setUp = async () => {
    const image = await createTestImage(strapi);
    const hookah = await published("category", { name: "hookah" });
    const coal = await published("category", { name: "coal" });
    const ember = await published("brand", { name: "Ember", slug: "ember" });
    const cedar = await published("brand", { name: "Cedar", slug: "cedar" });
    const pieces = await published("type", { name: "Pieces", slug: "pieces" }, "uk");
    const shape = (category, brand, type) => ({
      category: category.documentId,
      brand: brand?.documentId ?? null,
      type: type?.documentId ?? null,
      product: [{ __component: `products.${category.name}` }],
    });
    records = {
      image,
      hookah,
      coal,
      ember,
      cedar,
      pieces,
      simple: shape(hookah, ember),
      typed: shape(coal, cedar, pieces),
      incomplete: shape(coal, cedar),
      noBrand: shape(hookah, null),
    };
    return records;
  };

  // Today's editor numbers new products itself; older catalog rows carry other pairs.
  const add = async (
    compositeId,
    odId,
    { shape = records.simple, ru = true, status = "published" } = {},
  ) => {
    serial++;
    const common = { price: 110, numberOf: 3, likes: 0, previewImage: records.image.id };
    const product = await documents("product").create({
      locale: "uk",
      status,
      data: { ...common, name: `Route item ${serial}`, slug: `route-item-${serial}`, ...shape },
    });
    if (ru) {
      await documents("product").update({
        documentId: product.documentId,
        locale: "ru",
        status,
        data: {
          ...common,
          name: `Route translation ${serial}`,
          slug: `route-translation-${serial}`,
          ...records.simple,
        },
      });
    }
    await db("products")
      .where({ document_id: product.documentId })
      .update({ composite_id: compositeId, od_id: odId });
    return product.documentId;
  };

  const seed = async () => {
    await setUp();
    const ids = {};
    for (let n = 0; n <= 59; n++) await add(`77-${String(n).padStart(3, "0")}`, 77, { ru: n <= 9 });
    ids.crowdedIncomplete = await add("77-060", 77, { shape: records.incomplete });
    await add("404-shared", 404);
    await add("404-shared", 405, { shape: records.typed, ru: false });
    await add("404-shared", 406, { shape: records.incomplete, ru: false });
    await add("501-archive", 950);
    ids.present = await add("501-present", 501, { shape: records.typed });
    await add("610-shared", 610);
    ids.later = await add("610-shared", 611, { shape: records.typed, ru: false });
    ids.amber = await add("701-amber", 701, { shape: records.typed });
    ids.oak = await add("702-oak", 702);
    await add("808", 809);
    ids.legacy = await add("808-present", 808, { shape: records.typed });
    await add("710-draft", 710, { status: "draft" });
    await add("711-no-brand", 711, { shape: records.noBrand });
    await add("712-no-number", null);
    await add("catalog-heritage", 713);
    return ids;
  };

  return { add, seed, setUp, records: () => records };
};

const routeRows = async (db) =>
  (
    await db.raw(
      `SELECT locale, composite_id, od_id, path, ctid::text AS ctid, xmin::text AS xmin
       FROM ${routes.ROUTES} ORDER BY locale, composite_id`,
    )
  ).rows;

const syncTriggers = async (db) =>
  (
    await db.raw(
      `SELECT c.relname AS table, count(*)::int AS triggers FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       WHERE t.tgname = ? AND NOT t.tgisinternal GROUP BY c.relname ORDER BY c.relname`,
      [routes.SYNC],
    )
  ).rows;

const SYNCED_TABLES = [
  "brands",
  "categories",
  "products",
  "products_brand_lnk",
  "products_category_lnk",
  "products_type_lnk",
  "types",
].map((table) => ({ table, triggers: 1 }));

describe("product routes on Strapi 5 and PostgreSQL", { skip: SKIP_REASON }, () => {
  let app;
  let token;
  let catalog;
  let ids;

  before(async () => {
    app = await startStrapi({
      name: "product_routes",
      listen: true,
      env: { STOREFRONT_REVALIDATE_URL: "" },
    });
    token = await readerToken(app.strapi);
    catalog = createCatalog(app.strapi);
    ids = await catalog.seed();
  });

  after(async () => {
    await app?.stop();
  });

  test("catalog lookups match the former full index, including crowded numbers and legacy pairs", async () => {
    await assertRoutesMatchFullIndex(app, token);
    assert.deepEqual(await resolve(app, token, "ru", "77-059"), {
      match: "number",
      compositeId: "77-009",
      number: 77,
      path: ["hookah", "ember", "77-009"],
    });
    assert.deepEqual(await resolve(app, token, "uk", "808"), {
      match: "exact",
      compositeId: "808",
      number: 809,
      path: ["hookah", "ember", "808"],
    });
    assert.deepEqual(await resolve(app, token, "ru", "405-previous"), {
      match: "number",
      compositeId: "404-shared",
      number: 405,
      path: ["coal", "pieces", "cedar", "404-shared"],
    });
    assert.equal(await resolve(app, token, "uk", "404-previous"), null);
    // The two identities of an all-digit composite ID whose UK number differs from its prefix.
    assert.deepEqual(await lookup(app, token, "uk", "808"), {
      exact: { compositeId: "808", number: 809, path: ["hookah", "ember", "808"] },
      byNumber: {
        compositeId: "808-present",
        number: 808,
        path: ["coal", "pieces", "cedar", "808-present"],
      },
    });
  });

  test("routes follow publications, withdrawals, renames, numbers and relation changes", async () => {
    const strapi = app.strapi;
    const db = strapi.db.connection;
    const products = strapi.documents(PRODUCT_UID);
    const { cedar, hookah, pieces } = catalog.records();
    const steps = [
      ["an RU withdrawal", () => products.unpublish({ documentId: ids.amber, locale: "ru" })],
      ["a UK withdrawal", () => products.unpublish({ documentId: ids.oak, locale: "uk" })],
      [
        "the later duplicate withdrawn",
        async () => {
          await products.unpublish({ documentId: ids.later, locale: "uk" });
          assert.equal(await resolve(app, token, "uk", "611-previous"), null);
          assert.deepEqual((await resolve(app, token, "uk", "610-previous")).path, [
            "hookah",
            "ember",
            "610-shared",
          ]);
        },
      ],
      [
        "a new product published after boot",
        async () => {
          const created = await products.create({
            locale: "uk",
            status: "published",
            data: {
              name: "Fresh arrival",
              price: 120,
              numberOf: 2,
              likes: 0,
              previewImage: catalog.records().image.id,
              ...catalog.records().simple,
            },
          });
          const [row] = await db("products")
            .where({ document_id: created.documentId })
            .select("composite_id", "od_id");
          assert.deepEqual(await resolve(app, token, "uk", row.composite_id), {
            match: "exact",
            compositeId: row.composite_id,
            number: row.od_id,
            path: ["hookah", "ember", row.composite_id],
          });
          assert.equal(
            (await resolve(app, token, "uk", `${row.od_id}-old`)).compositeId,
            row.composite_id,
          );
          assert.equal(await resolve(app, token, "ru", row.composite_id), null);
          await db("products")
            .where({ document_id: created.documentId })
            .update({ composite_id: "900-new", od_id: 900 });
        },
      ],
      [
        "a renamed composite ID",
        async () => {
          await db("products")
            .where({ document_id: ids.legacy })
            .update({ composite_id: "808-renamed" });
          for (const segment of ["808-present", "808-old"]) {
            assert.deepEqual(await resolve(app, token, "uk", segment), {
              match: "number",
              compositeId: "808-renamed",
              number: 808,
              path: ["coal", "pieces", "cedar", "808-renamed"],
            });
          }
        },
      ],
      [
        "a changed number",
        () => db("products").where({ document_id: ids.present }).update({ od_id: 502 }),
      ],
      [
        "a republished brand slug",
        async () => {
          await strapi
            .documents("api::brand.brand")
            .update({ documentId: cedar.documentId, data: { slug: "cedar-wood" } });
          await strapi.documents("api::brand.brand").publish({ documentId: cedar.documentId });
        },
      ],
      [
        "a product moved to another category",
        async () => {
          await products.update({
            documentId: ids.crowdedIncomplete,
            locale: "uk",
            data: { category: hookah.documentId },
          });
          await products.publish({ documentId: ids.crowdedIncomplete, locale: "uk" });
          assert.equal((await resolve(app, token, "uk", "77-old")).compositeId, "77-060");
          assert.equal((await resolve(app, token, "ru", "77-old")).compositeId, "77-060");
        },
      ],
      [
        "a type slug changed in place",
        async () => {
          await db("types")
            .where({ document_id: pieces.documentId })
            .update({ slug_type: "chunks" });
          assert.deepEqual((await resolve(app, token, "uk", "808-old")).path, [
            "coal",
            "chunks",
            "cedar-wood",
            "808-renamed",
          ]);
        },
      ],
      [
        "an unpublished brand",
        () => strapi.documents("api::brand.brand").unpublish({ documentId: cedar.documentId }),
      ],
      [
        "a republished brand",
        () => strapi.documents("api::brand.brand").publish({ documentId: cedar.documentId }),
      ],
      ["a deleted product", () => products.delete({ documentId: ids.amber })],
    ];
    for (const [name, change] of steps) {
      await change();
      await assert.doesNotReject(assertRoutesMatchFullIndex(app, token), name);
    }
  });

  test("stock changes and orders do not rewrite any route", async () => {
    const strapi = app.strapi;
    const db = strapi.db.connection;
    const before = await routeRows(db);
    const [{ composite_id: compositeId }] = await db("products")
      .where({ composite_id: "77-001", locale: "uk" })
      .whereNotNull("published_at")
      .select("composite_id");
    await db("products").where({ composite_id: compositeId }).update({ number_of: 9 });
    const order = await strapi.documents("api::order.order").create({
      data: { name: "Route client", order: [{ compositeId, quantity: 2 }] },
    });
    const stock = async () =>
      (await db("products").where({ composite_id: compositeId }).select("number_of")).map((row) =>
        Number(row.number_of),
      );
    assert.deepEqual(await stock(), [7, 7, 7, 7]);
    await strapi
      .documents("api::order.order")
      .update({ documentId: order.documentId, data: { orderStatus: CANCELLED } });
    assert.deepEqual(await stock(), [9, 9, 9, 9]);
    assert.deepEqual(await routeRows(db), before);
  });

  test("a withdrawal and its routes become visible together", async () => {
    const strapi = app.strapi;
    const [{ document_id: documentId }] = await strapi.db
      .connection("products")
      .where({ composite_id: "77-002", locale: "ru" })
      .whereNotNull("published_at")
      .select("document_id");
    const reader = new Client({ connectionString: process.env.DATABASE_URL });
    await reader.connect();
    try {
      await reader.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
      const ruRoute = async () =>
        (
          await reader.query(
            `SELECT path FROM ${routes.ROUTES} WHERE locale = 'ru' AND composite_id = '77-002'`,
          )
        ).rows;
      assert.equal((await ruRoute()).length, 1);
      let commit;
      const committed = new Promise((resolve) => (commit = resolve));
      let unpublished;
      const writer = strapi.db.transaction(async () => {
        await strapi.documents(PRODUCT_UID).unpublish({ documentId, locale: "ru" });
        unpublished?.();
        await committed;
      });
      await new Promise((resolve) => (unpublished = resolve));
      assert.deepEqual((await resolve(app, token, "ru", "77-002")).compositeId, "77-002");
      commit();
      await writer;
      assert.notEqual((await resolve(app, token, "ru", "77-002"))?.match, "exact");
      await assertRoutesMatchFullIndex(app, token, ["77-002", "77-old"]);
      assert.equal((await ruRoute()).length, 1);
      await reader.query("COMMIT");
    } finally {
      await reader.end();
    }
  });

  test("concurrent writes to one composite ID settle on its latest winner", async () => {
    const db = app.strapi.db.connection;
    const rows = await db("products")
      .where({ composite_id: "404-shared", locale: "uk" })
      .whereNotNull("published_at")
      .orderBy("id")
      .select("id", "od_id");
    assert.deepEqual(
      rows.map((row) => row.od_id),
      [404, 405, 406],
    );
    const first = new Client({ connectionString: process.env.DATABASE_URL });
    const second = new Client({ connectionString: process.env.DATABASE_URL });
    await first.connect();
    await second.connect();
    try {
      await first.query("BEGIN");
      await first.query("UPDATE products SET published_at = NULL WHERE id = $1", [rows[1].id]);
      await second.query("BEGIN");
      const waiting = second.query("UPDATE products SET od_id = 4040 WHERE id = $1", [rows[0].id]);
      let blocked = false;
      for (let i = 0; i < 100 && !blocked; i++) {
        const { rows: sessions } = await db.raw(
          "SELECT count(*)::int AS n FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND wait_event = 'advisory'",
        );
        blocked = sessions[0].n > 0;
        if (!blocked) await new Promise((resolve) => setTimeout(resolve, 20));
      }
      assert.equal(blocked, true, "the second writer waits for the first one's composite ID");
      await first.query("COMMIT");
      await waiting;
      await second.query("COMMIT");
    } finally {
      await first.end();
      await second.end();
    }
    assert.deepEqual(await resolve(app, token, "uk", "4040-previous"), {
      match: "number",
      compositeId: "404-shared",
      number: 4040,
      path: ["hookah", "ember", "404-shared"],
    });
    await assertRoutesMatchFullIndex(app, token, [
      "404-shared",
      "404-previous",
      "405-previous",
      "4040-x",
    ]);
  });

  test("exact, crowded and unknown lookups read at most one route from each index", async () => {
    const db = app.strapi.db.connection;
    await db.raw(
      `INSERT INTO ${routes.ROUTES} (locale, composite_id, od_id, path)
       SELECT locale, n || '-filler', n, ARRAY['hookah', 'filler', n || '-filler']
       FROM generate_series(100000, 104999) n, (VALUES ('uk'), ('ru')) l(locale)`,
    );
    await db.raw(`ANALYZE ${routes.ROUTES}`);
    const captured = [];
    const listen = (query) => /storefront_product_routes/.test(query.sql) && captured.push(query);
    db.on("query", listen);
    const cases = [
      ["uk", "77-000"],
      ["uk", "77-old"],
      ["ru", "77-old"],
      ["ru", "404-previous"],
      ["uk", "808"],
    ];
    try {
      for (const [locale, compositeId] of cases) await lookup(app, token, locale, compositeId);
    } finally {
      db.off("query", listen);
    }
    assert.equal(captured.length, cases.length);
    const explain = new Client({ connectionString: process.env.DATABASE_URL });
    await explain.connect();
    try {
      for (const [index, query] of captured.entries()) {
        const { rows } = await explain.query(
          `EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF, SUMMARY OFF) ${query.sql}`,
          query.bindings,
        );
        const plan = rows.map((row) => row["QUERY PLAN"]).join("\n");
        const [, exact, numeric] = plan.split(/InitPlan [23] /);
        assert.match(
          exact,
          /Index Scan on storefront_product_routes_exact \(actual rows=[01] loops=1\)|Index Scan using storefront_product_routes_exact on \S+ \S+ \(actual rows=[01] loops=1\)/,
        );
        assert.match(numeric, /Index Scan using storefront_product_routes_number/);
        assert.match(numeric, /Limit \(actual rows=[01] loops=1\)/, plan);
        assert.doesNotMatch(plan, /Seq Scan|Sort|Rows Removed by Filter|InitPlan 4/, plan);
      }
    } finally {
      await explain.end();
      await db.raw(`DELETE FROM ${routes.ROUTES} WHERE composite_id LIKE '%-filler'`);
    }
  });

  test("the route query needs a product reader", async () => {
    const anonymous = await graphql(app, null, CATALOG_PATH, ROUTE_QUERY, {
      locale: "uk",
      compositeId: "77-000",
    });
    assert.ok(
      anonymous.status === 401 || anonymous.body.errors?.length,
      JSON.stringify(anonymous.body),
    );
    assert.equal(anonymous.body.data?.productRoute ?? null, null);
    const brandsOnly = (
      await app.strapi.service("admin::api-token-content-api").create({
        name: "Brand reader",
        type: "custom",
        lifespan: null,
        permissions: ["api::brand.brand.find"],
      })
    ).accessKey;
    const denied = await graphql(app, brandsOnly, CATALOG_PATH, ROUTE_QUERY, {
      locale: "uk",
      compositeId: "77-000",
    });
    assert.match(denied.body.errors?.[0]?.message ?? "", /Forbidden/i, JSON.stringify(denied.body));
    assert.equal(denied.body.data?.productRoute ?? null, null);
  });
});

const dropDatabase = async (url) => {
  const admin = new Client({ connectionString: process.env.STRAPI_TEST_PG_URL });
  await admin.connect();
  try {
    await admin.query(`drop database if exists "${new URL(url).pathname.slice(1)}" with (force)`);
  } finally {
    await admin.end();
  }
};

describe("product route installation", { skip: SKIP_REASON }, () => {
  test("each boot builds, repairs and keeps one trigger per table; a missing table is an error", async () => {
    const first = await startStrapi({
      name: "product_route_boot",
      listen: true,
      env: { STOREFRONT_REVALIDATE_URL: "" },
    });
    const url = process.env.DATABASE_URL;
    const boots = [];
    let firstRunning = true;
    const boot = async (name) => {
      const app = await startStrapi({
        name,
        listen: true,
        env: { DATABASE_URL: url, STOREFRONT_REVALIDATE_URL: "" },
      });
      boots.push(app);
      return { app, db: app.strapi.db.connection, token: await readerToken(app.strapi) };
    };
    try {
      const db = first.strapi.db.connection;
      const token = await readerToken(first.strapi);
      assert.equal(await resolve(first, token, "uk", "1-empty"), null);
      assert.deepEqual(await syncTriggers(db), SYNCED_TABLES);

      // A database from the previous release: the catalog changes with no route table or triggers.
      await createCatalog(first.strapi).seed();
      await db.raw(`DROP TABLE ${routes.ROUTES}, ${routes.STATE}`);
      for (const { table } of SYNCED_TABLES)
        await db.raw(`DROP TRIGGER ${routes.SYNC} ON ${table}`);
      await db.raw(
        `DO $$ DECLARE f regprocedure; BEGIN
           FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.proname LIKE 'storefront_product_route%' LOOP
             EXECUTE 'DROP FUNCTION ' || f;
           END LOOP;
         END $$`,
      );
      await db("products")
        .where({ composite_id: "702-oak", locale: "uk" })
        .update({ published_at: null });
      await db("products")
        .where({ composite_id: "808-present" })
        .update({ composite_id: "808-renamed" });
      const missing = await graphql(first, token, CATALOG_PATH, ROUTE_QUERY, {
        locale: "uk",
        compositeId: "77-000",
      });
      assert.ok(missing.body.errors?.length, JSON.stringify(missing.body));
      assert.equal(missing.body.data?.productRoute ?? null, null);
      firstRunning = false;
      await first.strapi.destroy();

      for (const name of ["product_route_upgrade", "product_route_repeat"]) {
        const next = await boot(name);
        assert.deepEqual(await syncTriggers(next.db), SYNCED_TABLES);
        await assertRoutesMatchFullIndex(next.app, next.token);
        // The next boot repairs drift made outside Strapi.
        await next.db.raw(
          `INSERT INTO ${routes.ROUTES} (locale, composite_id, od_id, path)
           VALUES ('uk', '990-unknown', 990, ARRAY['hookah', 'ember', '990-unknown'])`,
        );
        await next.db.raw(`DELETE FROM ${routes.ROUTES} WHERE composite_id = '77-005'`);
        await next.app.stop();
      }
      const last = await boot("product_route_repaired");
      assert.deepEqual(await syncTriggers(last.db), SYNCED_TABLES);
      await assertRoutesMatchFullIndex(last.app, last.token);

      await last.db(routes.STATE).update({ version: routes.VERSION + 1 });
      const outdated = await graphql(last.app, last.token, CATALOG_PATH, ROUTE_QUERY, {
        locale: "uk",
        compositeId: "77-000",
      });
      assert.ok(outdated.body.errors?.length, JSON.stringify(outdated.body));
      assert.equal(await routes.installProductRoutes(last.app.strapi), true);
      assert.equal((await resolve(last.app, last.token, "uk", "77-000")).compositeId, "77-000");

      // A rebuild that cannot lock the catalog gives up and keeps the routes and triggers.
      const before = await routeRows(last.db);
      const logged = [];
      const log = last.app.strapi.log.error;
      last.app.strapi.log.error = (message) => logged.push(message);
      const blocker = new Client({ connectionString: url });
      await blocker.connect();
      try {
        await blocker.query("BEGIN");
        await blocker.query("LOCK TABLE products_type_lnk IN SHARE MODE");
        assert.equal(await routes.installProductRoutes(last.app.strapi), false);
        await blocker.query("COMMIT");
      } finally {
        last.app.strapi.log.error = log;
        await blocker.end();
      }
      assert.deepEqual(logged, [
        "Product routes were not rebuilt: canceling statement due to lock timeout",
      ]);
      assert.deepEqual(await routeRows(last.db), before);
      assert.deepEqual(await syncTriggers(last.db), SYNCED_TABLES);
      await last
        .db("products")
        .where({ composite_id: "501-archive", locale: "ru" })
        .update({ published_at: null });
      await assertRoutesMatchFullIndex(last.app, last.token, ["501-archive", "501-old", "950-old"]);

      // Without the route table, catalog writes still succeed and lookups fail until a rebuild.
      await last.db.raw(`DROP TABLE ${routes.ROUTES}`);
      await last
        .db("products")
        .where({ composite_id: "501-present", locale: "uk" })
        .update({ od_id: 503 });
      const dropped = await graphql(last.app, last.token, CATALOG_PATH, ROUTE_QUERY, {
        locale: "uk",
        compositeId: "503-x",
      });
      assert.ok(dropped.body.errors?.length, JSON.stringify(dropped.body));
      assert.equal(await routes.installProductRoutes(last.app.strapi), true);
      await assertRoutesMatchFullIndex(last.app, last.token, ["501-present", "501-old", "503-x"]);
    } finally {
      if (firstRunning) await first.strapi.destroy().catch(() => {});
      for (const app of boots) await app.stop().catch(() => {});
      await dropDatabase(url);
    }
  });

  test("routes sort composite IDs in the product column's collation", async () => {
    const app = await startStrapi({
      name: "product_route_collation",
      listen: true,
      env: { STOREFRONT_REVALIDATE_URL: "" },
    });
    try {
      const db = app.strapi.db.connection;
      const token = await readerToken(app.strapi);
      const catalog = createCatalog(app.strapi);
      await catalog.setUp();
      await catalog.add("88-a", 88);
      await catalog.add("88-B", 88);
      const segments = ["88-a", "88-B", "88-old"];
      await assertRoutesMatchFullIndex(app, token, segments);
      assert.equal((await resolve(app, token, "uk", "88-old")).compositeId, "88-a");
      await db.raw(
        'ALTER TABLE products ALTER COLUMN composite_id TYPE varchar(255) COLLATE "en-x-icu"',
      );
      assert.equal(await routes.installProductRoutes(app.strapi), true);
      const { rows } = await db.raw(
        `SELECT c.collname FROM pg_attribute a JOIN pg_collation c ON c.oid = a.attcollation
         WHERE a.attrelid = '${routes.ROUTES}'::regclass AND a.attname = 'composite_id'`,
      );
      assert.deepEqual(rows, [{ collname: "en-x-icu" }]);
      await assertRoutesMatchFullIndex(app, token, segments);
      assert.equal((await resolve(app, token, "uk", "88-old")).compositeId, "88-B");
    } finally {
      await app.stop();
    }
  });
});
