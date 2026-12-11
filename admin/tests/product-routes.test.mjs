import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { bulkVersions } from "../src/compatibility/draft-version.mjs";
import { CANCELLED } from "./order-fixtures.mjs";
import { SKIP_REASON, adminClient, createTestImage, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { Client } = require("pg");
const routes = require("../src/storefront/product-routes");
const { SET_LOCK_KEY } = require("../src/compatibility/set-locks");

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
  if (name === "accessory" || name === "coal" || name === "bong" || name === "pod") {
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

// A bong of type bonhy routes like accessories and coal; a category the storefront does not know
// gets no route even with a type and a brand.
const BONG_ROUTE = ["bong", "bonhy", "storm-hookah", "930-glass"];
const BONG_SEGMENTS = ["930-glass", "930-old", "931-pipe"];

const addBongCatalog = async (strapi) => {
  const documents = (kind) => strapi.documents(`api::${kind}.${kind}`);
  const published = async (kind, data) =>
    (await documents(kind).create({ status: "published", data })).documentId;
  const translated = async (kind, data) => {
    const documentId = (await documents(kind).create({ locale: "uk", status: "published", data }))
      .documentId;
    await documents(kind).update({ documentId, locale: "ru", status: "published", data });
    return documentId;
  };
  const image = await createTestImage(strapi);
  const bong = await published("category", { name: "bong" });
  const pipe = await published("category", { name: "pipe" });
  const brand = await published("brand", { name: "Storm Hookah", slug: "storm-hookah" });
  const bonhy = await translated("type", { name: "Bongs", slug: "bonhy", categories: [bong] });
  const pipes = await translated("type", { name: "Pipes", slug: "pipes", categories: [pipe] });
  const entry = await translated("bong", { name: "Glass bong", material: "glass", heightCm: 25 });
  const add = async (compositeId, odId, shape) => {
    const data = (name) => ({
      name,
      slug: `${compositeId}-${name.length}`,
      price: 120,
      numberOf: 2,
      likes: 0,
      previewImage: image.id,
      brand,
      ...shape,
    });
    const { documentId } = await documents("product").create({
      locale: "uk",
      status: "published",
      data: data(`Bong route ${compositeId}`),
    });
    await documents("product").update({
      documentId,
      locale: "ru",
      status: "published",
      data: data(`Bong route translation ${compositeId}`),
    });
    await strapi.db
      .connection("products")
      .where({ document_id: documentId })
      .update({ composite_id: compositeId, od_id: odId });
    return documentId;
  };
  return {
    bong: await add("930-glass", 930, {
      category: bong,
      type: bonhy,
      product: [{ __component: "products.bong", bong: entry }],
      currentProduct: { bong: entry },
    }),
    pipe: await add("931-pipe", 931, {
      category: pipe,
      type: pipes,
      product: [{ __component: "products.accessory" }],
    }),
  };
};

const POD_ROUTE = ["pod", "pod-systemy", "elf-bar", "940-pod"];
const POD_SEGMENTS = ["940-pod", "941-untyped"];

const addPodCatalog = async (strapi) => {
  const documents = (kind) => strapi.documents(`api::${kind}.${kind}`);
  const published = async (kind, data) =>
    (await documents(kind).create({ status: "published", data })).documentId;
  const translated = async (kind, data) => {
    const documentId = (await documents(kind).create({ locale: "uk", status: "published", data }))
      .documentId;
    await documents(kind).update({ documentId, locale: "ru", status: "published", data });
    return documentId;
  };
  const image = await createTestImage(strapi);
  const pod = await published("category", { name: "pod" });
  const brand = await published("brand", { name: "Elf Bar", slug: "elf-bar" });
  const type = await translated("type", { name: "Pod systems", slug: "pod-systemy", categories: [pod] });
  const entry = await translated("pod", { name: "Pod device", batteryMah: 650, powerW: 20, cartridgeMl: 2 });
  const add = async (compositeId, odId, shape) => {
    const data = (name) => ({
      name,
      slug: `${compositeId}-${name.length}`,
      price: 120,
      numberOf: 2,
      likes: 0,
      previewImage: image.id,
      brand,
      category: pod,
      product: [{ __component: "products.pod", pod: entry }],
      currentProduct: { pod: entry },
      ...shape,
    });
    const { documentId } = await documents("product").create({
      locale: "uk",
      status: "published",
      data: data(`Pod route ${compositeId}`),
    });
    await documents("product").update({
      documentId,
      locale: "ru",
      status: "published",
      data: data(`Pod route translation ${compositeId}`),
    });
    await strapi.db
      .connection("products")
      .where({ document_id: documentId })
      .update({ composite_id: compositeId, od_id: odId });
    return documentId;
  };
  await add("940-pod", 940, { type });
  await add("941-untyped", 941, {});
};

const assertPodRoutes = async (app, token) => {
  const route = { compositeId: "940-pod", number: 940, path: POD_ROUTE };
  for (const locale of ["uk", "ru"]) {
    assert.deepEqual(await lookup(app, token, locale, "940-pod"), { exact: route, byNumber: route });
    assert.deepEqual(await lookup(app, token, locale, "941-untyped"), { exact: null, byNumber: null });
  }
  await assertRoutesMatchFullIndex(app, token, POD_SEGMENTS);
};

const assertBongRoutes = async (app, token) => {
  const route = { compositeId: "930-glass", number: 930, path: BONG_ROUTE };
  for (const locale of ["uk", "ru"]) {
    assert.deepEqual(await lookup(app, token, locale, "930-glass"), { exact: route, byNumber: route });
    assert.deepEqual(await resolve(app, token, locale, "930-old"), { match: "number", ...route });
    assert.deepEqual(await lookup(app, token, locale, "931-pipe"), { exact: null, byNumber: null });
  }
  await assertRoutesMatchFullIndex(app, token, BONG_SEGMENTS);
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

const pgClient = async () => {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  return client;
};

const waitFor = async (check, message, tries = 250) => {
  for (let i = 0; i < tries; i++) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.fail(message);
};

const waitsOn = async (db, pid, event) =>
  (await db.raw("SELECT wait_event FROM pg_stat_activity WHERE pid = ?", [pid])).rows[0]
    ?.wait_event === event;

const commitWaitsForRouteLock = async (db) =>
  (
    await db.raw(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
       WHERE wait_event = 'advisory' AND query ILIKE 'COMMIT%' AND datname = current_database()`,
    )
  ).rows[0].waiting > 0;

const commitsWaitingOn = async (client, event) =>
  (
    await client.query(
      `SELECT count(*)::int AS waiting FROM pg_stat_activity
       WHERE wait_event = $1 AND query ILIKE 'COMMIT%' AND datname = current_database()`,
      [event],
    )
  ).rows[0].waiting;

const within = (promise, ms, what) => {
  let timer;
  const late = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what} took longer than ${ms} ms`)), ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
};

const publishedRows = async (db, documentId, locale) =>
  Number(
    (
      await db("products")
        .where({ document_id: documentId, locale })
        .whereNotNull("published_at")
        .count({ rows: "*" })
    )[0].rows,
  );

// A retryable failure is the busy error, with the database error as its cause.
const failureCode = (error) =>
  [error?.details?.code, error?.cause?.code ?? error?.code].filter(Boolean).join(" ");

// Runs `work` in a transaction that stays open until `release` is called.
const holdOpen = (strapi, work) => {
  let release;
  let worked;
  const done = new Promise((resolve) => (worked = resolve));
  const gate = new Promise((resolve) => (release = resolve));
  const settled = strapi.db.transaction(async () => {
    const result = await work();
    worked(result);
    await gate;
    return result;
  });
  settled.catch(() => worked());
  return { done, release, settled };
};

const routeError = async (app, token, compositeId = "77-000") => {
  const { body } = await graphql(app, token, CATALOG_PATH, ROUTE_QUERY, {
    locale: "uk",
    compositeId,
  });
  assert.equal(body.data?.productRoute ?? null, null, JSON.stringify(body));
  return body.errors?.[0]?.message;
};

// What a database from the release before the route table looks like.
const dropRouteObjects = async (db) => {
  for (const { table } of SYNCED_TABLES) await db.raw(`DROP TRIGGER ${routes.SYNC} ON ${table}`);
  await db.raw(`DROP TABLE ${routes.QUEUE}, ${routes.ROUTES}, ${routes.STATE}`);
  await db.raw(
    `DO $$ DECLARE f regprocedure; BEGIN
       FOR f IN SELECT p.oid::regprocedure FROM pg_proc p WHERE p.proname LIKE 'storefront_product_route%' LOOP
         EXECUTE 'DROP FUNCTION ' || f;
       END LOOP;
     END $$`,
  );
};

const enabledTriggers = async (db) =>
  (
    await db.raw(
      `SELECT c.relname AS table, t.tgenabled AS enabled FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       WHERE t.tgname IN (?, ?) AND NOT t.tgisinternal ORDER BY c.relname`,
      [routes.SYNC, routes.FLUSH],
    )
  ).rows;

const orderToken = async (strapi) =>
  (
    await strapi.service("admin::api-token-content-api").create({
      name: `Order writer ${Date.now()}`,
      type: "custom",
      lifespan: null,
      permissions: ["api::order.order.create"],
    })
  ).accessKey;

const placeOrder = async (app, key, compositeId) => {
  const started = performance.now();
  const { status, body } = await graphql(
    app,
    key,
    "/graphql",
    "mutation Order($data: OrderInput!) { createOrder(data: $data) { data { id } } }",
    { data: { name: "Route client", order: [{ compositeId, quantity: 1 }] } },
  );
  assert.equal(status, 200, JSON.stringify(body));
  assert.equal(body.errors, undefined, JSON.stringify(body.errors));
  return performance.now() - started;
};

const mcpToken = async (strapi, actions) => {
  const owner = await strapi.db.query("admin::user").findOne({ where: { isActive: true } });
  const superAdmin = await strapi.service("admin::role").getSuperAdmin();
  const granted = await strapi.db
    .query("admin::permission")
    .findMany({ where: { role: superAdmin.id, subject: PRODUCT_UID } });
  const permissions = actions.map((name) => `plugin::content-manager.explorer.${name}`);
  const { accessKey } = await strapi.service("admin::api-token-admin").create(
    {
      name: `Route MCP ${Date.now()}`,
      description: "",
      lifespan: null,
      adminPermissions: permissions.map((action) => ({
        action,
        subject: PRODUCT_UID,
        properties: granted.find((permission) => permission.action === action)?.properties ?? {},
        conditions: [],
      })),
    },
    owner,
  );
  return accessKey;
};

const callTool = async (app, key, name, args) => {
  const response = await fetch(`${app.url}/mcp`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      authorization: `Bearer ${key}`,
      "mcp-protocol-version": "2025-06-18",
    },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name, arguments: args },
    }),
  });
  const text = await response.text();
  const payload = text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.slice(5))
    .join("");
  return JSON.parse(payload || text).result;
};

describe("product routes on Strapi 5 and PostgreSQL", { skip: SKIP_REASON }, () => {
  let app;
  let token;
  let catalog;
  let ids;

  before(async () => {
    app = await startStrapi({
      name: "product_routes",
      listen: true,
      env: { STOREFRONT_REVALIDATE_URL: "", MCP_ENABLED: "true" },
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

  test("writers of one composite ID wait for each other only at commit and settle on its latest winner", async () => {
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
    const first = await pgClient();
    const second = await pgClient();
    const committing = await pgClient();
    try {
      // Stands for another writer's commit in progress.
      await committing.query("BEGIN");
      await committing.query("SELECT pg_advisory_xact_lock($1, 0)", [routes.LOCK_KEY]);
      await first.query("BEGIN");
      await first.query("UPDATE products SET published_at = NULL WHERE id = $1", [rows[1].id]);
      await second.query("BEGIN");
      await second.query("UPDATE products SET od_id = 4040 WHERE id = $1", [rows[0].id]);
      const commits = [first.query("COMMIT"), second.query("COMMIT")];
      for (const client of [first, second]) {
        await waitFor(
          () => waitsOn(db, client.processID, "advisory"),
          "a commit waits for the commit before it",
        );
      }
      await committing.query("COMMIT");
      await Promise.all(commits);
    } finally {
      await first.end();
      await second.end();
      await committing.end();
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

  test("a snapshot-isolation session that missed a later catalog commit has its COMMIT rejected instead of keeping old routes", async () => {
    const db = app.strapi.db.connection;
    const [stale, fresh] = await db("products")
      .whereIn("composite_id", ["77-007", "77-008"])
      .where({ locale: "ru" })
      .whereNotNull("published_at")
      .orderBy("composite_id")
      .select("id");
    const writer = await pgClient();
    try {
      await writer.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await writer.query("SELECT 1");
      await db("products").where({ id: fresh.id }).update({ published_at: null });
      await writer.query("UPDATE products SET published_at = NULL WHERE id = $1", [stale.id]);
      await assert.rejects(writer.query("COMMIT"), /could not serialize access/);
      await writer.query("BEGIN ISOLATION LEVEL REPEATABLE READ");
      await writer.query("UPDATE products SET published_at = NULL WHERE id = $1", [stale.id]);
      await writer.query("COMMIT");
    } finally {
      await writer.end();
    }
    await assertRoutesMatchFullIndex(app, token, ["77-007", "77-008", "77-old"]);
  });

  test("a Strapi commit waits for its turn at the route lock past the caller's lock and statement timeouts", async () => {
    const strapi = app.strapi;
    const db = strapi.db.connection;
    const documentId = await catalog.add("520-patient", 520);
    const holder = await pgClient();
    let committed = false;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock($1, 0)", [routes.LOCK_KEY]);
      const write = strapi.db.transaction(async ({ trx, onCommit }) => {
        await trx.raw("SET LOCAL lock_timeout = '500ms'");
        await trx.raw("SET LOCAL statement_timeout = '500ms'");
        onCommit(() => {
          committed = true;
        });
        await strapi.documents(PRODUCT_UID).unpublish({ documentId, locale: "uk" });
      });
      await waitFor(() => commitWaitsForRouteLock(db), "the commit waits for the route lock");
      await new Promise((resolve) => setTimeout(resolve, 1_000));
      await holder.query("COMMIT");
      await write;
    } finally {
      await holder.end();
    }
    await strapi.db.settleTransactionHooks();
    assert.equal(await publishedRows(db, documentId, "uk"), 0, "the withdrawal was committed");
    assert.equal(committed, true);
    assert.equal(await resolve(app, token, "uk", "520-patient"), null);
    await assertRoutesMatchFullIndex(app, token, ["520-patient", "520-old"]);
  });

  test("a route update that fails at commit rejects the Strapi transaction and skips its commit hooks", async () => {
    const strapi = app.strapi;
    const db = strapi.db.connection;
    const withdraw = async (documentId, prepare = async () => {}) => {
      let committed = false;
      const outcome = await strapi.db
        .transaction(async ({ trx, onCommit }) => {
          await prepare(trx);
          onCommit(() => {
            committed = true;
          });
          await strapi.documents(PRODUCT_UID).unpublish({ documentId, locale: "uk" });
        })
        .then(() => "committed", failureCode);
      await strapi.db.settleTransactionHooks();
      return { outcome, committed, published: await publishedRows(db, documentId, "uk") };
    };
    const kept = { committed: false, published: 1 };

    // A snapshot-isolation writer that missed a later catalog commit.
    const serial = await catalog.add("521-serial", 521);
    const other = await catalog.add("522-other", 522);
    const outsider = await pgClient();
    try {
      assert.deepEqual(
        await withdraw(serial, async (trx) => {
          await trx.raw("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ");
          await trx.raw("SELECT 1");
          await outsider.query(
            "UPDATE products SET published_at = NULL WHERE document_id = $1 AND locale = 'ru'",
            [other],
          );
        }),
        { outcome: "STOCK_BUSY 40001", ...kept },
        "serialization failure",
      );
    } finally {
      await outsider.end();
    }

    // A deadlock between the commit and a session that holds the route lock.
    const locked = await catalog.add("523-deadlock", 523);
    const [{ id: draftRow }] = await db("products")
      .where({ document_id: locked, locale: "uk" })
      .whereNull("published_at")
      .select("id");
    const holder = await pgClient();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock($1, 0)", [routes.LOCK_KEY]);
      const write = withdraw(locked);
      await waitFor(() => commitWaitsForRouteLock(db), "the commit waits for the route lock");
      const blocked = holder.query("UPDATE products SET number_of = number_of WHERE id = $1", [
        draftRow,
      ]);
      assert.deepEqual(await write, { outcome: "STOCK_BUSY 40P01", ...kept }, "deadlock");
      await blocked;
      await holder.query("COMMIT");
    } finally {
      await holder.end();
    }

    // Any other error of the route update.
    const failing = await catalog.add("524-failing", 524);
    await db.raw(
      `CREATE OR REPLACE FUNCTION ${routes.FLUSH}() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN RAISE EXCEPTION 'route update failed'; END $$`,
    );
    try {
      assert.deepEqual(await withdraw(failing), { outcome: "P0001", ...kept }, "SQL error");
    } finally {
      assert.equal(await routes.installProductRoutes(strapi), true);
    }

    await assertRoutesMatchFullIndex(app, token, [
      "521-serial",
      "522-other",
      "523-deadlock",
      "524-failing",
      "521-old",
      "522-old",
      "523-old",
      "524-old",
    ]);
  });

  test("catalog commits that cannot get the route lock in time fail and leave rows and connections to orders", async () => {
    const strapi = app.strapi;
    const db = strapi.db.connection;
    const orders = await orderToken(strapi);
    const poolSize = strapi.config.get("database.connection.pool.max");
    const edited = [];
    for (let n = 560; n < 560 + poolSize; n++) edited.push(await catalog.add(`${n}-stuck`, n));
    await catalog.add("570-free", 570);
    const holder = await pgClient();
    const monitor = await pgClient();
    let committed = 0;
    let writes = [];
    let placed = [];
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock($1, 0)", [routes.LOCK_KEY]);
      const started = performance.now();
      const settled = new Map();
      writes = edited.map((documentId, index) =>
        strapi.db
          .transaction(async ({ onCommit }) => {
            onCommit(() => {
              committed++;
            });
            await strapi.documents(PRODUCT_UID).unpublish({ documentId, locale: "uk" });
          })
          .then(() => "committed", failureCode)
          .then((outcome) => {
            const result = { outcome, ms: performance.now() - started };
            settled.set(index, result);
            return result;
          }),
      );
      await waitFor(
        async () => settled.size + (await commitsWaitingOn(monitor, "advisory")) === poolSize,
        "every catalog commit waits for the route lock or has failed",
      );
      assert.equal(await commitsWaitingOn(monitor, "advisory"), routes.ROUTE_LOCK_SLOTS);
      for (const { outcome, ms } of settled.values()) {
        assert.deepEqual(
          [outcome, ms < 1_000],
          ["STOCK_BUSY 55P03", true],
          `failed after ${ms} ms`,
        );
      }
      const unrelatedMs = await within(placeOrder(app, orders, "570-free"), 5_000, "the order");
      assert.ok(unrelatedMs < 1_000, `an order for another product took ${unrelatedMs} ms`);
      const waiting = edited.findIndex((_, index) => !settled.has(index));
      placed = [placeOrder(app, orders, `${560 + waiting}-stuck`)];
      const outcomes = await within(Promise.all(writes), 8_000, "the waiting catalog commits");
      assert.deepEqual(
        outcomes.map(({ outcome }) => outcome),
        edited.map(() => "STOCK_BUSY 55P03"),
      );
      for (const { ms } of outcomes) {
        assert.ok(ms < 3_000, `a catalog commit failed after ${ms} ms`);
      }
      const [editedMs] = await within(Promise.all(placed), 8_000, "the order");
      assert.ok(editedMs < 3_000, `an order for an edited product took ${editedMs} ms`);
    } finally {
      await holder.query("COMMIT");
      await Promise.allSettled([...writes, ...placed]);
      await holder.end();
      await monitor.end();
    }
    await strapi.db.settleTransactionHooks();
    assert.equal(committed, 0);
    for (const documentId of edited) assert.equal(await publishedRows(db, documentId, "uk"), 1);
    await assertRoutesMatchFullIndex(app, token, ["560-stuck", "569-stuck", "570-free", "560-old"]);
  });

  test("editors, MCP callers and API writers are told to retry when a catalog commit gives up at the route lock", async () => {
    const strapi = app.strapi;
    const db = strapi.db.connection;
    const editor = await adminClient(strapi, app.url);
    const mcp = await mcpToken(strapi, ["read", "publish"]);
    const cm = `/content-manager/collection-types/${PRODUCT_UID}/`;
    const live = [];
    for (let n = 580; n < 586; n++) live.push(await catalog.add(`${n}-retry`, n));
    const draft = await catalog.add("586-retry", 586, { status: "draft" });
    let committed = 0;
    const apiWrite = (documentId) =>
      strapi.db
        .transaction(async ({ onCommit }) => {
          onCommit(() => {
            committed++;
          });
          await strapi.documents(PRODUCT_UID).unpublish({ documentId, locale: "uk" });
        })
        .then(
          () => null,
          (error) => error,
        );
    const holder = await pgClient();
    const monitor = await pgClient();
    let outcomes;
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock($1, 0)", [routes.LOCK_KEY]);
      const timedOut = [
        editor("POST", `${cm}${live[0]}/actions/unpublish?locale=uk`, {}),
        callTool(app, mcp, "unpublish_product", { documentId: live[1], locale: "uk" }),
        ...live.slice(2, 5).map(apiWrite),
      ];
      await waitFor(
        async () => (await commitsWaitingOn(monitor, "advisory")) === routes.ROUTE_LOCK_SLOTS,
        "every route lock slot is taken",
      );
      const slotless = [
        editor("POST", `${cm}${draft}/actions/publish?locale=uk`, {}),
        apiWrite(live[5]),
      ];
      outcomes = await within(
        Promise.all([...timedOut, ...slotless]),
        8_000,
        "the catalog commits",
      );
    } finally {
      await holder.query("COMMIT");
      await holder.end();
      await monitor.end();
    }
    const [cmUnpublish, mcpUnpublish, ...writes] = outcomes;
    const cmPublish = writes.splice(3, 1)[0];
    for (const { status, body } of [cmUnpublish, cmPublish]) {
      assert.equal(status, 400, JSON.stringify(body));
      assert.equal(body.error.details.code, "STOCK_BUSY");
      assert.match(body.error.message, /Try again in a moment/);
    }
    assert.equal(mcpUnpublish.isError, true, JSON.stringify(mcpUnpublish));
    assert.match(mcpUnpublish.content[0].text, /Try again in a moment/);
    for (const error of writes) assert.equal(failureCode(error), "STOCK_BUSY 55P03");
    await strapi.db.settleTransactionHooks();
    assert.equal(committed, 0);
    for (const documentId of live) assert.equal(await publishedRows(db, documentId, "uk"), 1);
    assert.equal(await publishedRows(db, draft, "uk"), 0);
    await assertRoutesMatchFullIndex(app, token, [
      "580-retry",
      "585-retry",
      "586-retry",
      "586-old",
    ]);
  });

  test("compatibility set locks never hold up the route lock or its slots", async () => {
    const documentId = await catalog.add("587-sets", 587);
    const sets = await pgClient();
    try {
      await sets.query("BEGIN");
      // The locks of compatibility sets whose references hash to the route lock's own keys.
      for (let key = 0; key <= routes.ROUTE_LOCK_SLOTS; key++) {
        await sets.query("SELECT pg_advisory_xact_lock($1, $2)", [SET_LOCK_KEY, key]);
      }
      const started = performance.now();
      await within(
        app.strapi.documents(PRODUCT_UID).unpublish({ documentId, locale: "uk" }),
        5_000,
        "the catalog commit",
      );
      const ms = performance.now() - started;
      assert.ok(ms < 1_000, `the catalog commit took ${ms} ms`);
    } finally {
      await sets.query("ROLLBACK");
      await sets.end();
    }
    assert.equal(await publishedRows(app.strapi.db.connection, documentId, "uk"), 0);
  });

  test("a burst of more catalog commits than route lock slots all commit while the lock is free", async () => {
    const db = app.strapi.db.connection;
    const burst = 2 * routes.ROUTE_LOCK_SLOTS;
    const ids = [];
    for (let n = 580; n < 580 + burst; n++) {
      await catalog.add(`${n}-burst`, n);
      const row = await db("products")
        .where({ composite_id: `${n}-burst`, locale: "uk" })
        .whereNotNull("published_at")
        .first("id");
      ids.push(row.id);
    }
    const writers = [];
    try {
      for (const id of ids) {
        const writer = await pgClient();
        writers.push(writer);
        await writer.query("BEGIN");
        await writer.query("UPDATE products SET published_at = NULL WHERE id = $1", [id]);
      }
      const outcomes = await Promise.all(
        writers.map((writer) =>
          writer.query("COMMIT").then(
            () => "committed",
            (error) => error.message,
          ),
        ),
      );
      assert.deepEqual(
        outcomes,
        ids.map(() => "committed"),
      );
    } finally {
      for (const writer of writers) await writer.end();
    }
    await assertRoutesMatchFullIndex(app, token, ["580-burst", "589-burst", "580-old"]);
  });

  test("a draft save that relinks only unpublished rows commits without the route lock", async () => {
    const strapi = app.strapi;
    const birch = await strapi
      .documents("api::brand.brand")
      .create({ status: "published", data: { name: "Birch", slug: "birch" } });
    const documentId = await catalog.add("571-draft-save", 571);
    const orders = await orderToken(strapi);
    const holder = await pgClient();
    try {
      await holder.query("BEGIN");
      await holder.query("SELECT pg_advisory_xact_lock($1, 0)", [routes.LOCK_KEY]);
      const started = performance.now();
      const save = strapi
        .documents(PRODUCT_UID)
        .update({ documentId, locale: "uk", data: { brand: birch.documentId } });
      await within(save, 5_000, "the draft save");
      const saveMs = performance.now() - started;
      const orderMs = await within(placeOrder(app, orders, "571-draft-save"), 5_000, "the order");
      assert.ok(saveMs < 1_000, `the draft save took ${saveMs} ms`);
      assert.ok(orderMs < 1_000, `the order took ${orderMs} ms`);
    } finally {
      await holder.query("COMMIT");
      await holder.end();
    }
    assert.deepEqual((await resolve(app, token, "uk", "571-draft-save")).path, [
      "hookah",
      "ember",
      "571-draft-save",
    ]);
    await strapi.documents(PRODUCT_UID).publish({ documentId, locale: "uk" });
    assert.deepEqual((await resolve(app, token, "uk", "571-draft-save")).path, [
      "hookah",
      "birch",
      "571-draft-save",
    ]);
    await assertRoutesMatchFullIndex(app, token, ["571-draft-save", "571-old"]);
  });

  test("a relink of a row whose in-place publication is still committing keeps the new link", async () => {
    const db = app.strapi.db.connection;
    const docs = (kind) => app.strapi.documents(`api::${kind}.${kind}`);
    const { hookah, ember } = catalog.records();
    const flint = await docs("brand").create({
      status: "published",
      data: { name: "Flint", slug: "flint" },
    });
    const documentId = await catalog.add("574-finishing", 574, { ru: false, status: "draft" });
    const [{ id }] = await db("products").where({ document_id: documentId }).select("id");
    const publishedId = async (table, { documentId: target }) =>
      (await db(table).where({ document_id: target }).whereNotNull("published_at").first("id")).id;
    await db("products_category_lnk")
      .where({ product_id: id })
      .update({ category_id: await publishedId("categories", hookah) });
    await db("products_brand_lnk")
      .where({ product_id: id })
      .update({ brand_id: await publishedId("brands", ember) });
    // Holds a commit after its route update has run but before it becomes visible.
    await db.raw(`CREATE TABLE route_commit_pause (id integer)`);
    await db.raw(
      `CREATE FUNCTION route_commit_pause() RETURNS trigger LANGUAGE plpgsql AS $$
       BEGIN PERFORM pg_advisory_xact_lock(424242); RETURN NULL; END $$`,
    );
    await db.raw(
      `CREATE CONSTRAINT TRIGGER route_commit_pause AFTER INSERT ON route_commit_pause
       DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE PROCEDURE route_commit_pause()`,
    );
    const pause = await pgClient();
    const publisher = await pgClient();
    const relinker = await pgClient();
    const commits = [];
    try {
      await pause.query("BEGIN");
      await pause.query("SELECT pg_advisory_xact_lock(424242)");
      await publisher.query("BEGIN");
      await publisher.query("UPDATE products SET published_at = now() WHERE id = $1", [id]);
      await publisher.query("INSERT INTO route_commit_pause VALUES (1)");
      commits.push(publisher.query("COMMIT"));
      await waitFor(
        () => waitsOn(db, publisher.processID, "advisory"),
        "the publication waits after its route update",
      );
      await relinker.query("BEGIN");
      await relinker.query("UPDATE products_brand_lnk SET brand_id = $1 WHERE product_id = $2", [
        await publishedId("brands", flint),
        id,
      ]);
      commits.push(relinker.query("COMMIT"));
      await new Promise((resolve) => setTimeout(resolve, 300));
      await pause.query("COMMIT");
      await within(Promise.all(commits), 5_000, "the commits");
    } finally {
      await pause.query("ROLLBACK").catch(() => {});
      await Promise.allSettled(commits);
      for (const client of [pause, publisher, relinker]) await client.end();
      await db.raw("DROP TABLE route_commit_pause");
      await db.raw("DROP FUNCTION route_commit_pause()");
    }
    assert.deepEqual((await resolve(app, token, "uk", "574-finishing"))?.path, [
      "hookah",
      "flint",
      "574-finishing",
    ]);
    await assertRoutesMatchFullIndex(app, token, ["574-finishing", "574-old"]);
  });

  test("a catalog commit that waits behind a schema change does not hold up the next one", async () => {
    const db = app.strapi.db.connection;
    const rowOf = async (compositeId) => {
      await catalog.add(compositeId, Number.parseInt(compositeId, 10));
      return (
        await db("products")
          .where({ composite_id: compositeId, locale: "uk" })
          .whereNotNull("published_at")
          .first("id")
      ).id;
    };
    const rows = [await rowOf("572-ddl"), await rowOf("573-ddl")];
    const schemaChange = await pgClient();
    const monitor = await pgClient();
    const writers = [await pgClient(), await pgClient()];
    const withdraw = async (client, id) => {
      await client.query("BEGIN");
      await client.query("UPDATE products SET published_at = NULL WHERE id = $1", [id]);
      const started = performance.now();
      const code = await client.query("COMMIT").then(
        () => "committed",
        (error) => error.code,
      );
      return { code, ms: performance.now() - started };
    };
    const commits = [];
    try {
      await schemaChange.query("BEGIN");
      await schemaChange.query("LOCK TABLE brands IN ACCESS EXCLUSIVE MODE");
      commits.push(withdraw(writers[0], rows[0]));
      await waitFor(
        async () => (await commitsWaitingOn(monitor, "relation")) === 1,
        "the first commit waits behind the schema change",
      );
      commits.push(withdraw(writers[1], rows[1]));
      const outcomes = await within(Promise.all(commits), 8_000, "the commits");
      assert.deepEqual(
        outcomes.map(({ code }) => code),
        ["55P03", "55P03"],
      );
      for (const { ms } of outcomes) assert.ok(ms < 3_000, `a commit failed after ${ms} ms`);
    } finally {
      await schemaChange.query("ROLLBACK");
      await Promise.allSettled(commits);
      for (const client of [schemaChange, monitor, ...writers]) await client.end();
    }
    const [{ published }] = await db("products")
      .whereIn("id", rows)
      .whereNotNull("published_at")
      .count({ published: "*" });
    assert.equal(Number(published), 2);
    await assertRoutesMatchFullIndex(app, token, ["572-ddl", "573-ddl"]);
  });

  test("a product publication and a translation that changes its type slug agree in either commit order", async () => {
    const strapi = app.strapi;
    const db = strapi.db.connection;
    const docs = (kind) => strapi.documents(`api::${kind}.${kind}`);
    const { coal, image } = catalog.records();
    const brand = await docs("brand").create({
      status: "published",
      data: { name: "Tinder", slug: "tinder" },
    });
    for (const [held, slugs] of [
      ["product", ["grain", "flakes"]],
      ["type", ["dust", "powder"]],
    ]) {
      const [before, after] = slugs;
      const type = await docs("type").create({
        locale: "uk",
        status: "published",
        data: { name: before, slug: before, slugType: before },
      });
      await docs("type").update({
        documentId: type.documentId,
        locale: "ru",
        status: "published",
        data: { name: `${before} ru`, slugType: before },
      });
      // slugType is shared by both locales: publishing the RU edit rewrites the UK row too.
      await docs("type").update({
        documentId: type.documentId,
        locale: "ru",
        data: { slugType: after },
      });
      const publishProduct = () =>
        docs("product").create({
          locale: "uk",
          status: "published",
          data: {
            name: `Coal ${after}`,
            slug: `coal-${after}`,
            price: 120,
            likes: 0,
            numberOf: 3,
            previewImage: image.id,
            category: coal.documentId,
            brand: brand.documentId,
            type: type.documentId,
            product: [{ __component: "products.coal" }],
          },
        });
      const publishType = () => docs("type").publish({ documentId: type.documentId, locale: "ru" });
      const open = holdOpen(strapi, held === "product" ? publishProduct : publishType);
      await open.done;
      await (held === "product" ? publishType() : publishProduct());
      open.release();
      await open.settled;
      const [{ composite_id: compositeId }] = await db("products")
        .where({ name: `Coal ${after}`, locale: "uk" })
        .whereNotNull("published_at")
        .select("composite_id");
      assert.deepEqual(
        (await resolve(app, token, "uk", compositeId)).path,
        ["coal", after, "tinder", compositeId],
        `${held} committed last`,
      );
      await assertRoutesMatchFullIndex(app, token, [compositeId]);
    }
  });

  test("relinking a product while its new category, brand or type changes agrees in either commit order", async () => {
    const strapi = app.strapi;
    const db = strapi.db.connection;
    const docs = (kind) => strapi.documents(`api::${kind}.${kind}`);
    const { coal, image } = catalog.records();
    const brand = await docs("brand").create({
      status: "published",
      data: { name: "Spruce", slug: "spruce" },
    });
    const type = await docs("type").create({
      locale: "uk",
      status: "published",
      data: { name: "Grit", slug: "grit", slugType: "grit" },
    });
    const product = await docs("product").create({
      locale: "uk",
      status: "published",
      data: {
        name: "Relinked coal",
        slug: "relinked-coal",
        price: 100,
        likes: 0,
        numberOf: 2,
        previewImage: image.id,
        category: coal.documentId,
        brand: brand.documentId,
        type: type.documentId,
        product: [{ __component: "products.coal" }],
      },
    });
    const [{ id: productId, composite_id: compositeId }] = await db("products")
      .where({ document_id: product.documentId, locale: "uk" })
      .whereNotNull("published_at")
      .select("id", "composite_id");
    const relations = [
      {
        kind: "category",
        table: "categories",
        link: "products_category_lnk",
        column: "category_id",
        field: "name",
        values: [
          ["tobacco", "accessory"],
          ["hookah", "coal"],
        ],
      },
      {
        kind: "brand",
        table: "brands",
        link: "products_brand_lnk",
        column: "brand_id",
        field: "slug",
        values: [
          ["spruce-a", "spruce-b"],
          ["spruce-c", "spruce-d"],
        ],
      },
      {
        kind: "type",
        table: "types",
        link: "products_type_lnk",
        column: "type_id",
        field: "slug_type",
        values: [
          ["grit-a", "grit-b"],
          ["grit-c", "grit-d"],
        ],
      },
    ];
    let serial = 0;
    for (const relation of relations) {
      for (const [index, held] of ["relink", "edit"].entries()) {
        const [initial, edited] = relation.values[index];
        const name = `Target ${++serial}`;
        const data = {
          category: { name },
          brand: { name, slug: `target-${serial}` },
          type: { name, slug: `target-${serial}`, slugType: `target-${serial}` },
        }[relation.kind];
        const created = await docs(relation.kind).create({
          status: "published",
          locale: relation.kind === "type" ? "uk" : undefined,
          data,
        });
        const [{ id: target }] = await db(relation.table)
          .where({ document_id: created.documentId })
          .whereNotNull("published_at")
          .select("id");
        await db(relation.table)
          .where({ id: target })
          .update({ [relation.field]: initial });
        const relinker = await pgClient();
        const editor = await pgClient();
        try {
          await relinker.query("BEGIN");
          await editor.query("BEGIN");
          const relink = () =>
            relinker.query(
              `UPDATE ${relation.link} SET ${relation.column} = $1 WHERE product_id = $2`,
              [target, productId],
            );
          const edit = () =>
            editor.query(`UPDATE ${relation.table} SET ${relation.field} = $1 WHERE id = $2`, [
              edited,
              target,
            ]);
          const [first, second, last] =
            held === "relink" ? [relink, edit, relinker] : [edit, relink, editor];
          await first();
          await second();
          await (last === relinker ? editor : relinker).query("COMMIT");
          await last.query("COMMIT");
        } finally {
          await relinker.end();
          await editor.end();
        }
        const label = `${relation.kind}, ${held} committed last`;
        await assert.doesNotReject(assertRoutesMatchFullIndex(app, token, [compositeId]), label);
        const answer = await resolve(app, token, "uk", compositeId);
        assert.ok(
          answer === null || answer.path.includes(edited),
          `${label}: ${JSON.stringify(answer)}`,
        );
      }
    }
    assert.deepEqual((await resolve(app, token, "uk", compositeId)).path, [
      "coal",
      "grit-d",
      "spruce-d",
      compositeId,
    ]);
  });

  test("a relink and an in-place publication or rename of the same product agree in either commit order", async () => {
    const strapi = app.strapi;
    const db = strapi.db.connection;
    const docs = (kind) => strapi.documents(`api::${kind}.${kind}`);
    const { coal, hookah } = catalog.records();
    const brand = (slug) =>
      docs("brand").create({ status: "published", data: { name: slug, slug } });
    const type = (slug) =>
      docs("type").create({
        locale: "uk",
        status: "published",
        data: { name: slug, slug, slugType: slug },
      });
    const [kiln, forge, lump, briquette] = [
      await brand("kiln"),
      await brand("forge"),
      await type("lump"),
      await type("briquette"),
    ];
    const publishedId = async (table, { documentId }) =>
      (await db(table).where({ document_id: documentId }).whereNotNull("published_at").first("id"))
        .id;
    const links = {
      products_category_lnk: ["category_id", await publishedId("categories", coal)],
      products_brand_lnk: ["brand_id", await publishedId("brands", kiln)],
      products_type_lnk: ["type_id", await publishedId("types", lump)],
    };
    const relinks = [
      ["products_category_lnk", await publishedId("categories", hookah), ["hookah", "kiln"]],
      ["products_brand_lnk", await publishedId("brands", forge), ["coal", "lump", "forge"]],
      ["products_type_lnk", await publishedId("types", briquette), ["coal", "briquette", "kiln"]],
    ];
    let number = 540;
    for (const change of ["publication", "rename"]) {
      for (const [link, target, path] of relinks) {
        for (const order of ["product first", "link first"]) {
          number++;
          const documentId = await catalog.add(`${number}-race`, number, {
            shape: {
              category: coal.documentId,
              brand: kiln.documentId,
              type: lump.documentId,
              product: [{ __component: "products.coal" }],
            },
            ru: false,
            status: "draft",
          });
          const [{ id }] = await db("products").where({ document_id: documentId }).select("id");
          // A published row links to published taxonomy rows.
          for (const [table, [column, value]] of Object.entries(links)) {
            await db(table)
              .where({ product_id: id })
              .update({ [column]: value });
          }
          if (change === "rename") {
            await db("products").where({ id }).update({ published_at: new Date() });
          }
          const compositeId = change === "rename" ? `${number}-renamed` : `${number}-race`;
          const changer = await pgClient();
          const relinker = await pgClient();
          try {
            await changer.query("BEGIN");
            await relinker.query("BEGIN");
            await changer.query(
              "UPDATE products SET published_at = now(), composite_id = $2 WHERE id = $1",
              [id, compositeId],
            );
            await relinker.query(
              `UPDATE ${link} SET ${links[link][0]} = $1 WHERE product_id = $2`,
              [target, id],
            );
            const [first, last] =
              order === "product first" ? [changer, relinker] : [relinker, changer];
            await first.query("COMMIT");
            await last.query("COMMIT");
          } finally {
            await changer.end();
            await relinker.end();
          }
          const label = `${change}, ${link}, ${order}`;
          assert.deepEqual(
            (await resolve(app, token, "uk", compositeId))?.path,
            [...path, compositeId],
            label,
          );
          await assert.doesNotReject(
            assertRoutesMatchFullIndex(app, token, [compositeId, `${number}-old`]),
            label,
          );
        }
      }
    }
  });

  test("two editors' bulk publications of distinct drafts both commit", async () => {
    const strapi = app.strapi;
    const db = strapi.db.connection;
    const docs = (kind) => strapi.documents(`api::${kind}.${kind}`);
    const editor = await adminClient(strapi, app.url);
    const { hookah, image } = catalog.records();
    const tobacco = await docs("category").create({
      status: "published",
      data: { name: "tobacco" },
    });
    const selections = [];
    for (const [category, slug] of [
      [hookah, "red"],
      [tobacco, "blue"],
    ]) {
      const brand = await docs("brand").create({ status: "published", data: { name: slug, slug } });
      const documentIds = [];
      for (let n = 0; n < 32; n++) {
        const draft = await docs("product").create({
          locale: "uk",
          data: {
            name: `Batch ${slug} ${n}`,
            slug: `batch-${slug}-${n}`,
            price: 100,
            likes: 0,
            numberOf: 2,
            previewImage: image.id,
            category: category.documentId,
            brand: brand.documentId,
            product: [{ __component: `products.${category.name}` }],
          },
        });
        documentIds.push(draft.documentId);
      }
      selections.push(documentIds);
    }
    const actions = `/content-manager/collection-types/${PRODUCT_UID}/actions/`;
    // As the admin panel does: publish the draft versions the editor has just reviewed.
    const publish = async (documentIds) => {
      const selection = { documentIds, locale: "uk" };
      const preview = await editor("POST", actions + "bulkFindForValidation", selection);
      assert.equal(preview.status, 200, JSON.stringify(preview.body));
      const reviewed = [{ model: PRODUCT_UID, rows: preview.body.results }];
      return editor("POST", actions + "bulkPublish", {
        ...selection,
        ...bulkVersions({ model: PRODUCT_UID, ...selection }, [], reviewed),
      });
    };
    for (const wave of ["first publication", "republication"]) {
      const responses = await Promise.all(selections.map(publish));
      assert.deepEqual(
        responses.map(({ status, body }) => [status, body.count]),
        [
          [200, 32],
          [200, 32],
        ],
        wave,
      );
    }
    const published = await db("products")
      .whereIn("document_id", selections.flat())
      .whereNotNull("published_at")
      .orderBy("id")
      .select("composite_id", "od_id");
    assert.equal(published.length, 64);
    await assertRoutesMatchFullIndex(
      app,
      token,
      published.flatMap((row) => [row.composite_id, `${row.od_id}-old`]),
    );
  });

  test("a catalog commit corrects its routes through the composite ID index", async (t) => {
    const db = app.strapi.db.connection;
    await db.raw(
      `INSERT INTO ${routes.ROUTES} (locale, composite_id, od_id, path)
       SELECT locale, n || '-filler', n, ARRAY['hookah', 'filler', n || '-filler']
       FROM generate_series(200000, 219999) n, (VALUES ('uk'), ('ru')) l(locale)`,
    );
    await db.raw(`ANALYZE ${routes.ROUTES}`);
    const writer = await pgClient();
    try {
      try {
        await writer.query("LOAD 'auto_explain'");
      } catch {
        t.skip("auto_explain is not available on this server");
        return;
      }
      for (const setting of [
        "auto_explain.log_min_duration = 0",
        "auto_explain.log_nested_statements = on",
        "auto_explain.log_analyze = on",
        "auto_explain.log_buffers = on",
        "auto_explain.log_level = notice",
      ])
        await writer.query(`SET ${setting}`);
      const plans = [];
      writer.on("notice", (notice) => plans.push(notice.message));
      const [{ id }] = await db("products")
        .where({ composite_id: "77-003", locale: "ru" })
        .whereNotNull("published_at")
        .select("id");
      await writer.query("BEGIN");
      await writer.query("UPDATE products SET published_at = NULL WHERE id = $1", [id]);
      await writer.query("COMMIT");
      const maintenance = plans.filter((plan) => /storefront_product_routes /.test(plan));
      assert.ok(maintenance.length >= 2, plans.join("\n\n"));
      for (const plan of maintenance) {
        assert.doesNotMatch(plan, /Seq Scan on storefront_product_routes/, plan);
      }
      assert.ok(
        maintenance.some((plan) =>
          /Index (Only )?Scan using storefront_product_routes_exact/.test(plan),
        ),
        maintenance.join("\n\n"),
      );
    } finally {
      await writer.end();
      await db.raw(`DELETE FROM ${routes.ROUTES} WHERE composite_id LIKE '%-filler'`);
    }
    assert.equal((await resolve(app, token, "ru", "77-003"))?.match, "number");
    await assertRoutesMatchFullIndex(app, token, ["77-003", "77-old"]);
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
        // The one-row state table may be read either way.
        assert.doesNotMatch(
          plan,
          /Seq Scan on storefront_product_routes |Sort|Rows Removed by Filter|InitPlan 4/,
          plan,
        );
      }
    } finally {
      await explain.end();
      await db.raw(`DELETE FROM ${routes.ROUTES} WHERE composite_id LIKE '%-filler'`);
    }
  });

  test("the route query needs the product, category, brand and type read permissions", async () => {
    const reader = async (permissions) =>
      (
        await app.strapi.service("admin::api-token-content-api").create({
          name: `Reader ${permissions.join(" ")}`,
          type: "custom",
          lifespan: null,
          permissions,
        })
      ).accessKey;
    const ask = (key) =>
      graphql(app, key, CATALOG_PATH, ROUTE_QUERY, { locale: "uk", compositeId: "77-000" });
    const anonymous = await ask(null);
    assert.ok(
      anonymous.status === 401 || anonymous.body.errors?.length,
      JSON.stringify(anonymous.body),
    );
    assert.equal(anonymous.body.data?.productRoute ?? null, null);
    const productOnly = await reader(["api::product.product.find"]);
    for (const key of [
      await reader(["api::brand.brand.find"]),
      productOnly,
      await reader(routes.READ_SCOPES.filter((scope) => scope !== "api::type.type.find")),
    ]) {
      const denied = await ask(key);
      assert.match(
        denied.body.errors?.[0]?.message ?? "",
        /Forbidden/i,
        JSON.stringify(denied.body),
      );
      assert.equal(denied.body.data?.productRoute ?? null, null);
    }
    // The published list the storefront used before also withheld these fields from that reader.
    const list = await graphql(app, productOnly, CATALOG_PATH, LIST_QUERY, {
      locale: "uk",
      page: 1,
    });
    assert.match(
      list.body.errors?.[0]?.message ?? "",
      /Forbidden/i,
      JSON.stringify(list.body.errors),
    );
    for (const key of [token, await reader(routes.READ_SCOPES)]) {
      const allowed = await ask(key);
      assert.equal(allowed.body.errors, undefined, JSON.stringify(allowed.body.errors));
      assert.equal(allowed.body.data.productRoute.exact.compositeId, "77-000");
    }
  });

  test("repairing a disabled trigger neither waits for open catalog reads nor holds up new ones", async () => {
    const db = app.strapi.db.connection;
    await db.raw(`ALTER TABLE products DISABLE TRIGGER ${routes.SYNC}`);
    const reader = await pgClient();
    const checkout = await pgClient();
    let repair;
    try {
      await reader.query("BEGIN");
      await reader.query("SELECT count(*) FROM products");
      repair = routes.installProductRoutes(app.strapi);
      const outcome = await Promise.race([
        repair,
        new Promise((resolve) => setTimeout(() => resolve("still waiting"), 2_000)),
      ]);
      await checkout.query("SET statement_timeout = '1s'");
      await checkout.query("SELECT number_of FROM products WHERE composite_id = '77-000'");
      assert.equal(outcome, true);
    } finally {
      await reader.query("COMMIT");
      await repair;
      await reader.end();
      await checkout.end();
    }
    assert.deepEqual(await syncTriggers(db), SYNCED_TABLES);
    assert.ok((await enabledTriggers(db)).every(({ enabled }) => enabled === "O"));
  });

  test("a published bong gets the four-segment route in both locales and keeps it through a rebuild", async () => {
    const strapi = app.strapi;
    const { bong } = await addBongCatalog(strapi);
    await assertBongRoutes(app, token);
    const stored = (await routeRows(strapi.db.connection))
      .filter((row) => row.composite_id.startsWith("93"))
      .map(({ locale, composite_id, od_id, path }) => ({ locale, composite_id, od_id, path }));
    assert.deepEqual(stored, [
      { locale: "ru", composite_id: "930-glass", od_id: 930, path: BONG_ROUTE },
      { locale: "uk", composite_id: "930-glass", od_id: 930, path: BONG_ROUTE },
    ]);

    await strapi.db.connection(routes.ROUTES).where({ composite_id: "930-glass" }).delete();
    assert.equal(await routes.installProductRoutes(strapi), true);
    await assertBongRoutes(app, token);

    await strapi.documents(PRODUCT_UID).unpublish({ documentId: bong, locale: "uk" });
    for (const locale of ["uk", "ru"]) {
      assert.deepEqual(await lookup(app, token, locale, "930-glass"), { exact: null, byNumber: null });
    }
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
  test("boots build, verify and repair the routes without catalog table locks; missing routes are reported", async () => {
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
      await dropRouteObjects(db);
      await db("products")
        .where({ composite_id: "702-oak", locale: "uk" })
        .update({ published_at: null });
      await db("products")
        .where({ composite_id: "808-present" })
        .update({ composite_id: "808-renamed" });
      assert.equal(await routeError(first, token), "Product routes are not ready");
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
        await next.db.raw(`ALTER TABLE types DISABLE TRIGGER ${routes.SYNC}`);
        await next.app.stop();
      }
      const last = await boot("product_route_repaired");
      assert.deepEqual(await syncTriggers(last.db), SYNCED_TABLES);
      assert.ok((await enabledTriggers(last.db)).every(({ enabled }) => enabled === "O"));
      await assertRoutesMatchFullIndex(last.app, last.token);

      // A routine install takes no lock that catalog writers or their commits hold, and rewrites no
      // correct route.
      const before = await routeRows(last.db);
      const writer = new Client({ connectionString: url });
      await writer.connect();
      try {
        await writer.query("BEGIN");
        await writer.query(
          "LOCK TABLE products, products_type_lnk, types IN SHARE ROW EXCLUSIVE MODE",
        );
        await writer.query("SELECT pg_advisory_xact_lock($1, 0)", [routes.LOCK_KEY]);
        assert.equal(await routes.installProductRoutes(last.app.strapi), true);
        await writer.query("COMMIT");
      } finally {
        await writer.end();
      }
      assert.deepEqual(await routeRows(last.db), before);

      await last.db(routes.STATE).update({ version: routes.VERSION + 1 });
      assert.equal(await routeError(last.app, last.token), "Product routes are not ready");
      assert.equal(await routes.installProductRoutes(last.app.strapi), true);
      assert.equal((await resolve(last.app, last.token, "uk", "77-000")).compositeId, "77-000");

      // A repair that cannot start in time gives up and leaves the current routes in service.
      await last.db.raw(`ALTER TABLE types DISABLE TRIGGER ${routes.SYNC}`);
      await last.db.raw(`DELETE FROM ${routes.ROUTES} WHERE composite_id = '77-006'`);
      const routesBefore = await routeRows(last.db);
      const logged = [];
      const log = last.app.strapi.log.error;
      last.app.strapi.log.error = (message) => logged.push(message);
      const committing = new Client({ connectionString: url });
      await committing.connect();
      try {
        await committing.query("BEGIN");
        await committing.query("SELECT pg_advisory_xact_lock($1, 0)", [routes.LOCK_KEY]);
        assert.equal(await routes.installProductRoutes(last.app.strapi), false);
        assert.equal((await resolve(last.app, last.token, "uk", "77-000")).compositeId, "77-000");
        await committing.query("COMMIT");
      } finally {
        last.app.strapi.log.error = log;
        await committing.end();
      }
      assert.deepEqual(logged, [
        "Product routes were not rebuilt: canceling statement due to lock timeout",
      ]);
      assert.deepEqual(await routeRows(last.db), routesBefore);
      assert.ok((await enabledTriggers(last.db)).every(({ enabled }) => enabled === "O"));
      assert.equal(await routes.installProductRoutes(last.app.strapi), true);
      await assertRoutesMatchFullIndex(last.app, last.token, ["77-006", "77-old"]);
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
      assert.equal(await routeError(last.app, last.token, "503-x"), "Product routes are not ready");
      assert.equal(await routes.installProductRoutes(last.app.strapi), true);
      await assertRoutesMatchFullIndex(last.app, last.token, ["501-present", "501-old", "503-x"]);
    } finally {
      if (firstRunning) await first.strapi.destroy().catch(() => {});
      for (const app of boots) await app.stop().catch(() => {});
      await dropDatabase(url);
    }
  });

  test("a first boot behind an open catalog edit leaves orders alone and becomes ready by itself", async () => {
    const previous = await startStrapi({
      name: "product_route_contended",
      env: { STOREFRONT_REVALIDATE_URL: "" },
    });
    const url = process.env.DATABASE_URL;
    let previousRunning = true;
    let app;
    const editor = new Client({ connectionString: url });
    await editor.connect();
    try {
      const catalog = createCatalog(previous.strapi);
      await catalog.setUp();
      await catalog.add("31-first", 31, { shape: catalog.records().typed });
      await dropRouteObjects(previous.strapi.db.connection);
      previousRunning = false;
      await previous.strapi.destroy();

      // An editor's draft save of a type, not yet committed.
      await editor.query("BEGIN");
      await editor.query("UPDATE types SET name = name || ' draft' WHERE published_at IS NULL");
      app = await startStrapi({
        name: "product_route_contended_boot",
        listen: true,
        env: { DATABASE_URL: url, STOREFRONT_REVALIDATE_URL: "" },
      });
      const token = await readerToken(app.strapi);
      assert.equal(await routeError(app, token, "31-first"), "Product routes are not ready");
      const orderMs = await placeOrder(app, await orderToken(app.strapi), "31-first");
      assert.ok(orderMs < 1_000, `the order took ${orderMs} ms`);
      await editor.query("COMMIT");
      await waitFor(async () => {
        const { body } = await graphql(app, token, CATALOG_PATH, ROUTE_QUERY, {
          locale: "uk",
          compositeId: "31-first",
        });
        return !body.errors;
      }, "the routes became ready without a restart");
      assert.deepEqual(await resolve(app, token, "uk", "31-old"), {
        match: "number",
        compositeId: "31-first",
        number: 31,
        path: ["coal", "pieces", "cedar", "31-first"],
      });
      assert.deepEqual(await syncTriggers(app.strapi.db.connection), SYNCED_TABLES);
    } finally {
      await editor.end();
      if (previousRunning) await previous.strapi.destroy().catch(() => {});
      await app?.stop().catch(() => {});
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

  test("a boot analyses the tables the routes are built from when they were never analysed", async () => {
    const first = await startStrapi({
      name: "product_route_analyze",
      env: { STOREFRONT_REVALIDATE_URL: "" },
    });
    const url = process.env.DATABASE_URL;
    const tables = [
      "brands",
      "categories",
      "products",
      "products_brand_lnk",
      "products_category_lnk",
      "products_type_lnk",
      routes.ROUTES,
      "types",
    ];
    const analyses = async (db) =>
      Object.fromEntries(
        (
          await db.query(
            `SELECT relname AS table, analyze_count + autoanalyze_count AS count
             FROM pg_stat_user_tables WHERE relname = ANY($1) ORDER BY relname`,
            [tables],
          )
        ).rows.map(({ table, count }) => [table, Number(count)]),
      );
    let firstRunning = true;
    let app;
    const server = new Client({ connectionString: url });
    await server.connect();
    try {
      await createCatalog(first.strapi).seed();
      firstRunning = false;
      await first.strapi.destroy();
      // As after a logical restore, except for one table analysed since.
      for (const table of tables) {
        await server.query("SELECT pg_stat_reset_single_table_counters($1::regclass)", [table]);
      }
      await server.query("ANALYZE brands");
      assert.deepEqual(
        await analyses(server),
        Object.fromEntries(tables.map((table) => [table, table === "brands" ? 1 : 0])),
      );
      app = await startStrapi({
        name: "product_route_analyze_boot",
        env: { DATABASE_URL: url, STOREFRONT_REVALIDATE_URL: "" },
      });
      assert.deepEqual(
        await analyses(server),
        Object.fromEntries(tables.map((table) => [table, 1])),
      );
    } finally {
      await server.end();
      if (firstRunning) await first.strapi.destroy().catch(() => {});
      await app?.stop().catch(() => {});
      await dropDatabase(url);
    }
  });

  test("a boot stops with a clear error when failed route updates could be reported as saved", async () => {
    const { Database } = require("@strapi/database");
    const Transaction = require("knex/lib/execution/transaction");
    const bootError = async (name) => {
      let app;
      const error = await startStrapi({ name, env: { STOREFRONT_REVALIDATE_URL: "" } }).then(
        (started) => {
          app = started;
        },
        (failure) => failure,
      );
      await app?.stop();
      return error?.message;
    };

    const onAcquire = Transaction.prototype._onAcquire;
    Transaction.prototype._onAcquire = function (container, connection) {
      const renamed = (transactor) => {
        delete transactor.executionPromise;
        return container(transactor);
      };
      return onAcquire.call(this, renamed, connection);
    };
    try {
      assert.equal(
        await bootError("product_route_no_execution_promise"),
        "Failed route updates could be reported as saved: knex transactions have no executionPromise",
      );
    } finally {
      Transaction.prototype._onAcquire = onAcquire;
    }

    const transaction = Database.prototype.transaction;
    Database.prototype.transaction = function (...args) {
      const wrapped = Object.getOwnPropertyDescriptor(this, "startTransaction");
      delete this.startTransaction;
      try {
        return transaction.apply(this, args);
      } finally {
        if (wrapped) Object.defineProperty(this, "startTransaction", wrapped);
      }
    };
    try {
      assert.equal(
        await bootError("product_route_bypassed_start"),
        "Failed route updates could be reported as saved: Strapi transactions do not start through db.startTransaction",
      );
    } finally {
      Database.prototype.transaction = transaction;
    }
  });
});

describe("product routes on SQLite", () => {
  let app;
  let token;
  let ids;

  before(async () => {
    app = await startStrapi({
      name: "product_routes_sqlite",
      listen: true,
      serverUrl: null,
      env: { STOREFRONT_REVALIDATE_URL: "" },
    });
    token = await readerToken(app.strapi);
    ids = await createCatalog(app.strapi).seed();
  });

  after(async () => {
    await app?.stop();
  });

  test("lookups read the published catalog and match the former full index", async () => {
    assert.equal(app.dialect, "sqlite");
    assert.equal(await routes.installProductRoutes(app.strapi), true);
    await assertRoutesMatchFullIndex(app, token);
    assert.deepEqual(await lookup(app, token, "uk", "808"), {
      exact: { compositeId: "808", number: 809, path: ["hookah", "ember", "808"] },
      byNumber: {
        compositeId: "808-present",
        number: 808,
        path: ["coal", "pieces", "cedar", "808-present"],
      },
    });
    assert.equal((await resolve(app, token, "ru", "77-old")).compositeId, "77-009");
    const products = app.strapi.documents(PRODUCT_UID);
    await products.unpublish({ documentId: ids.amber, locale: "ru" });
    await app.strapi.db
      .connection("products")
      .where({ document_id: ids.legacy })
      .update({ composite_id: "808-renamed" });
    await assertRoutesMatchFullIndex(app, token, [
      "701-amber",
      "701-old",
      "808-present",
      "808-renamed",
    ]);
    const denied = await graphql(app, null, CATALOG_PATH, ROUTE_QUERY, {
      locale: "uk",
      compositeId: "77-000",
    });
    assert.equal(denied.body.data?.productRoute ?? null, null);
  });

  test("a published bong gets the four-segment route in both locales", async () => {
    await addBongCatalog(app.strapi);
    await assertBongRoutes(app, token);
  });

  test("a published pod gets the four-segment route and a pod without a type gets none", async () => {
    await addPodCatalog(app.strapi);
    await assertPodRoutes(app, token);
  });
});
