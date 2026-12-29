import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { PRODUCT_UID, createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, TEST_PG_URL, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const {
  INSTALL_LOCK,
  MAX_LISTS,
  MAX_SCOPES,
  TABLE,
  VISIBILITY_TABLE,
  ensureCatalogState,
  mergeChanges,
  normalizeChange,
  priceChangeOfDocuments,
  stockChangeOfProducts,
  productNumbers,
  publishCatalog,
  readCatalogState,
  scopeKeys,
} = require("../src/storefront/catalog-state.js");

test("a change keeps exact composite IDs, numbers and tobacco groups; anything else is a full refresh", () => {
  assert.deepEqual(
    normalizeChange({
      products: [
        { odId: 5, compositeId: "5-a" },
        { odId: 5, compositeId: "5-a" },
      ],
    }),
    { products: [{ odId: 5, compositeId: "5-a" }] }
  );
  assert.deepEqual(normalizeChange({ products: [{ compositeId: "legacy-fixture-plain" }] }), {
    products: [{ compositeId: "legacy-fixture-plain" }],
  });
  assert.deepEqual(normalizeChange({ products: [{ odId: 809, compositeId: "808" }] }), {
    products: [{ odId: 809, compositeId: "808" }],
  });
  assert.deepEqual(
    normalizeChange({
      products: [{ odId: 1 }],
      groups: [
        "tobacco:swipe",
        "tobacco:swipe",
        "brand:x",
        "tobacco:Bad Slug",
        7,
        "tobacco:al-fakher",
      ],
    }),
    { products: [{ odId: 1 }], groups: ["tobacco:al-fakher", "tobacco:swipe"] }
  );
  for (const change of [
    undefined,
    {},
    { all: true },
    { products: [] },
    { products: [{}] },
    { products: [{ compositeId: "" }] },
    { products: [{ odId: 0 }] },
    { products: Array.from({ length: 201 }, (_, index) => ({ odId: index + 1 })) },
  ]) {
    assert.deepEqual(normalizeChange(change), { all: true }, JSON.stringify(change));
  }
  assert.deepEqual(
    mergeChanges(
      { products: [{ odId: 1 }], groups: ["tobacco:b"] },
      { products: [{ odId: 2 }], groups: ["tobacco:a"] }
    ),
    { products: [{ odId: 1 }, { odId: 2 }], groups: ["tobacco:a", "tobacco:b"] }
  );
  assert.deepEqual(
    mergeChanges({ products: [{ odId: 1 }], groups: ["tobacco:a"] }, { all: true }),
    { all: true }
  );
  assert.deepEqual(
    productNumbers([{ odId: 809, compositeId: "808" }, { compositeId: "0012-x" }]),
    [12, 808, 809]
  );
  assert.deepEqual(
    scopeKeys([
      { odId: 65, compositeId: "65-x" },
      { odId: 3, compositeId: "legacy-fixture-plain" },
      { odId: 809, compositeId: "808" },
    ]),
    ["c:65-x", "c:808", "c:legacy-fixture-plain", "n:3", "n:65", "n:808", "n:809"]
  );
});

test("a change keeps the listings it is limited to only while every one of them is known", () => {
  const products = [{ odId: 1, compositeId: "1-a" }];
  assert.deepEqual(
    normalizeChange({
      products,
      lists: ["hookah:b:amy", "hookah", "hookah:t:shafts", "hookah"],
      stockLists: ["hookah:b:amy", "hookah", "hookah"],
    }),
    { products, lists: ["hookah", "hookah:b:amy", "hookah:t:shafts"], stockLists: ["hookah", "hookah:b:amy"] }
  );
  assert.deepEqual(normalizeChange({ products, lists: [], stockLists: [] }), { products, lists: [] });
  for (const lists of [
    undefined,
    "hookah",
    ["hookah", "Hookah"],
    ["hookah", 7],
    ["hookah:x:amy"],
    ["hookah:b:"],
    [`hookah:b:${"a".repeat(61)}`],
    Array.from({ length: MAX_LISTS + 1 }, (_, index) => `hookah:b:brand-${index}`),
  ]) {
    assert.deepEqual(normalizeChange({ products, lists, stockLists: ["hookah"] }), { products }, JSON.stringify(lists));
  }
  for (const stockLists of [null, "hookah", true, ["Hookah"], [7]]) {
    assert.deepEqual(normalizeChange({ products, lists: ["hookah"], stockLists }), { products }, JSON.stringify(stockLists));
  }
  assert.deepEqual(
    normalizeChange({ products, lists: ["hookah"], stockLists: ["hookah"], stockProducts: [9, 1, 9] }),
    { products, lists: ["hookah"], stockLists: ["hookah"], stockProducts: [1, 9] }
  );
  for (const stockProducts of [null, 9, ["9"], [0], [1.5], [-3]]) {
    assert.deepEqual(
      normalizeChange({ products, lists: ["hookah"], stockProducts }),
      { products },
      JSON.stringify(stockProducts)
    );
  }
  assert.deepEqual(normalizeChange({ all: true, lists: ["hookah"] }), { all: true });
  assert.deepEqual(
    mergeChanges(
      { products: [{ odId: 1 }], lists: ["coal", "coal:b:x"] },
      { products: [{ odId: 2 }], lists: ["hookah", "coal"], stockLists: ["hookah"] }
    ),
    { products: [{ odId: 1 }, { odId: 2 }], lists: ["coal", "coal:b:x", "hookah"], stockLists: ["hookah"] }
  );
  assert.deepEqual(
    mergeChanges(
      { products: [{ odId: 1 }], lists: ["coal"], stockLists: ["coal"], stockProducts: [1] },
      { products: [{ odId: 2 }], lists: ["hookah"], stockLists: ["hookah"], stockProducts: [2] }
    ),
    {
      products: [{ odId: 1 }, { odId: 2 }],
      lists: ["coal", "hookah"],
      stockLists: ["coal", "hookah"],
      stockProducts: [1, 2],
    }
  );
  assert.deepEqual(
    mergeChanges({ products: [{ odId: 1 }], lists: ["coal"] }, { products: [{ odId: 2 }], lists: [] }),
    { products: [{ odId: 1 }, { odId: 2 }], lists: ["coal"] }
  );
  for (const [a, b] of [
    [{ products: [{ odId: 1 }], lists: ["coal"], stockLists: ["coal"] }, { products: [{ odId: 2 }] }],
    [{ products: [{ odId: 1 }] }, { products: [{ odId: 2 }], lists: ["coal"], stockLists: ["coal"] }],
  ]) {
    assert.deepEqual(mergeChanges(a, b), { products: [{ odId: 1 }, { odId: 2 }] });
  }
  const many = (prefix) => Array.from({ length: MAX_LISTS }, (_, index) => `coal:b:${prefix}-${index}`);
  assert.deepEqual(
    mergeChanges({ products: [{ odId: 1 }], lists: many("a") }, { products: [{ odId: 2 }], lists: many("b") }),
    { products: [{ odId: 1 }, { odId: 2 }] }
  );
});

test("a change merged with its own repeat stays limited to its listings", () => {
  const numbers = Array.from({ length: 110 }, (_, index) => index + 1);
  const change = normalizeChange({
    products: numbers.map((odId) => ({ odId })),
    lists: ["coal", "coal:b:ember"],
    stockLists: ["coal"],
    stockProducts: numbers,
  });
  assert.deepEqual(change.stockProducts, numbers);
  assert.deepEqual(mergeChanges(change, change), change);
});

test("a change naming more tobacco groups than it can carry refreshes everything", () => {
  const products = [{ odId: 1, compositeId: "1-a" }];
  const groups = (count) => Array.from({ length: count }, (_, index) => `tobacco:brand-${index}`);
  assert.deepEqual(normalizeChange({ products, groups: groups(50) }).groups.length, 50);
  assert.deepEqual(normalizeChange({ products, groups: groups(51) }), { all: true });
  assert.deepEqual(
    mergeChanges({ products, groups: groups(50) }, { products: [{ odId: 2 }], groups: ["tobacco:other"] }),
    { all: true }
  );
});

const dropDatabase = async (url) => {
  const { Client } = require("pg");
  const database = new URL(url).pathname.slice(1);
  const client = new Client({ connectionString: TEST_PG_URL });
  await client.connect();
  try {
    await client.query(`drop database if exists "${database}" with (force)`);
  } finally {
    await client.end();
  }
};

const msOf = (state) => Date.parse(state.publishedAt);

describe("storefront publication state in PostgreSQL", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let f;
  let token;

  before(async () => {
    app = await startStrapi({ name: "catalog_state_routes", listen: true });
    strapi = app.strapi;
    f = createOrderFixtures(strapi);
    token = (
      await strapi.service("admin::api-token-content-api").create({
        name: `state ${randomUUID()}`,
        description: "",
        type: "read-only",
        lifespan: null,
      })
    ).accessKey;
  });
  after(() => app?.stop());

  test("publications record exact scopes, the lists and full refreshes at strictly later times", async () => {
    const before = await readCatalogState(strapi);
    const scoped = await publishCatalog(strapi, { products: [{ odId: 65, compositeId: "65-x" }] });
    const entry = [before.revision + 1, msOf(scoped.state)];
    assert.ok(entry[1] > msOf(before));
    assert.deepEqual(scoped.scope, { products: [{ odId: 65, compositeId: "65-x" }] });
    assert.deepEqual(scoped.state.lists, entry);
    assert.deepEqual(scoped.state.scopes["c:65-x"], entry);
    assert.deepEqual(scoped.state.scopes["n:65"], entry);
    assert.equal(scoped.state.scopes["n:1"], undefined);
    assert.deepEqual(scoped.state.all, before.all);
    assert.equal(scoped.state.epoch, before.epoch);

    const full = await publishCatalog(strapi, { all: true });
    const fullEntry = [entry[0] + 1, msOf(full.state)];
    assert.ok(fullEntry[1] > entry[1]);
    assert.deepEqual(full.scope, { all: true });
    assert.deepEqual(full.state.all, fullEntry);
    assert.deepEqual(full.state.lists, fullEntry);
    assert.deepEqual(full.state.scopes, {});
    assert.equal(full.state.floor, null);
    assert.deepEqual(await readCatalogState(strapi), full.state);
  });

  test("a product named by its number is published under its composite IDs, and tobacco brings its brand group", async () => {
    const { tobacco, image } = await f.sharedRecords();
    const slug = `swipe-${randomUUID().slice(0, 8)}`;
    const brand = await strapi.documents("api::brand.brand").create({
      data: { name: "Swipe", slug, categories: [tobacco.documentId] },
      status: "published",
    });
    const pack = await strapi.documents(PRODUCT_UID).create({
      locale: "uk",
      status: "published",
      data: {
        name: "Orchard 50",
        slug: `orchard-${randomUUID().slice(0, 8)}`,
        price: 250,
        numberOf: 3,
        likes: 0,
        category: tobacco.documentId,
        brand: brand.documentId,
        previewImage: image.id,
        product: [{ __component: "products.coal" }],
      },
    });
    const [row] = await f.rowsOf(pack.documentId);
    const coal = await f.catalog.coal();
    const { scope, state } = await publishCatalog(strapi, {
      products: [{ odId: Number(row.od_id) }, { odId: coal.odId }],
    });
    assert.deepEqual(
      [...scope.products].sort((a, b) => a.odId - b.odId),
      [
        { odId: Number(row.od_id), compositeId: row.composite_id },
        { odId: coal.odId, compositeId: coal.compositeId },
      ].sort((a, b) => a.odId - b.odId)
    );
    assert.deepEqual(scope.groups, [`tobacco:${slug}`]);
    for (const key of [
      `c:${row.composite_id}`,
      `c:${coal.compositeId}`,
      `n:${row.od_id}`,
      `n:${coal.odId}`,
    ]) {
      assert.deepEqual(state.scopes[key], [state.revision, msOf(state)], key);
    }
  });

  test("a price change of published products is limited to the listings of their category, type and brand", async () => {
    const { coal: category, image } = await f.sharedRecords();
    const suffix = randomUUID().slice(0, 8);
    const brand = await strapi.documents("api::brand.brand").create({
      data: { name: "Ember", slug: `ember-${suffix}`, categories: [category.documentId] },
      status: "published",
    });
    const type = await strapi.documents("api::type.type").create({
      locale: "uk",
      data: { name: "Cubes", slug: `cubes-${suffix}`, slugType: `cubes-${suffix}` },
      status: "published",
    });
    await strapi.documents("api::type.type").update({
      documentId: type.documentId,
      locale: "ru",
      data: { name: "Cubes", slug: `cubes-${suffix}` },
      status: "published",
    });
    const create = async (data, status = "published") => {
      const fields = (name) => ({
        name,
        slug: `${name.toLowerCase().replaceAll(" ", "-")}-${randomUUID().slice(0, 8)}`,
        price: 250,
        numberOf: 3,
        likes: 0,
        previewImage: image.id,
        product: [{ __component: "products.coal" }],
        ...data,
      });
      const created = await strapi.documents(PRODUCT_UID).create({ locale: "uk", status, data: fields("Placed") });
      await strapi
        .documents(PRODUCT_UID)
        .update({ documentId: created.documentId, locale: "ru", status, data: fields("Placed ru") });
      const [row] = await f.rowsOf(created.documentId);
      return { documentId: created.documentId, odId: Number(row.od_id), compositeId: row.composite_id };
    };
    const placed = await create({
      category: category.documentId,
      brand: brand.documentId,
      type: type.documentId,
    });
    const plain = await f.catalog.coal();
    const draft = await create({ category: category.documentId }, "draft");
    const unplaced = await create({ brand: brand.documentId });

    const identity = ({ odId, compositeId }) => ({ odId: Number(odId), compositeId });
    const byNumber = (a, b) => a.odId - b.odId;
    const change = await priceChangeOfDocuments(strapi, [placed.documentId, plain.documentId, draft.documentId]);
    assert.deepEqual([...change.products].sort(byNumber), [identity(placed), identity(plain)].sort(byNumber));
    assert.deepEqual(change.lists, ["coal", `coal:b:ember-${suffix}`, `coal:t:cubes-${suffix}`]);
    assert.equal(change.stockLists, undefined);
    const restocked = await priceChangeOfDocuments(strapi, [placed.documentId, plain.documentId, draft.documentId], {
      stockDocumentIds: [plain.documentId, draft.documentId],
    });
    assert.deepEqual(restocked.lists, change.lists);
    assert.deepEqual(restocked.stockLists, ["coal"]);
    assert.deepEqual(restocked.stockProducts, [Number(plain.odId)]);

    assert.equal(await priceChangeOfDocuments(strapi, [draft.documentId]), null);
    const unlimited = await priceChangeOfDocuments(strapi, [placed.documentId, unplaced.documentId]);
    assert.deepEqual([...unlimited.products].sort(byNumber), [identity(placed), identity(unplaced)].sort(byNumber));
    assert.equal(unlimited.lists, undefined);
    assert.deepEqual(
      await priceChangeOfDocuments(
        strapi,
        Array.from({ length: 201 }, () => placed.documentId)
      ),
      { all: true }
    );

    const moved = (products) => stockChangeOfProducts(strapi, strapi.db.connection, products);
    const sold = await moved([{ odId: placed.odId }, { compositeId: plain.compositeId }]);
    assert.deepEqual(sold.products, [{ odId: placed.odId }, { compositeId: plain.compositeId }]);
    assert.deepEqual(sold.lists, change.lists);
    assert.deepEqual(sold.stockLists, change.lists);
    assert.deepEqual(sold.stockProducts, [placed.odId, Number(plain.odId)].sort((a, b) => a - b));
    assert.deepEqual(await moved([{ compositeId: draft.compositeId }]), {
      products: [{ compositeId: draft.compositeId }],
      lists: [],
    });
    assert.equal((await moved([identity(placed), identity(unplaced)])).lists, undefined);
    const withDraft = [identity(placed), { compositeId: draft.compositeId }];
    assert.deepEqual((await moved(withDraft)).lists, change.lists);
    const allPublished = (products) =>
      stockChangeOfProducts(strapi, strapi.db.connection, products, { allPublished: true });
    assert.deepEqual(await allPublished(withDraft), { products: withDraft }, "a product without a published row");
    assert.deepEqual(await allPublished([{ odId: placed.odId }, { compositeId: plain.compositeId }]), sold);
    const renamed = [{ odId: placed.odId, compositeId: draft.compositeId }];
    assert.deepEqual(await allPublished(renamed), { products: renamed }, "only another product has the number");

    const { scope } = await publishCatalog(strapi, restocked);
    assert.deepEqual(scope.lists, restocked.lists);
    assert.deepEqual(scope.stockLists, ["coal"]);
    assert.deepEqual(scope.stockProducts, [Number(plain.odId)]);
  });

  test("tobacco of a brand whose slug cannot name a group refreshes everything", async () => {
    const { tobacco, image } = await f.sharedRecords();
    const brand = await strapi.documents("api::brand.brand").create({
      data: {
        name: "Dark Side",
        slug: `Dark_Side.${randomUUID().slice(0, 6)}`,
        categories: [tobacco.documentId],
      },
      status: "published",
    });
    const pack = await strapi.documents(PRODUCT_UID).create({
      locale: "uk",
      status: "published",
      data: {
        name: "Orchard 100",
        slug: `orchard-${randomUUID().slice(0, 8)}`,
        price: 250,
        numberOf: 3,
        likes: 0,
        category: tobacco.documentId,
        brand: brand.documentId,
        previewImage: image.id,
        product: [{ __component: "products.coal" }],
      },
    });
    const [row] = await f.rowsOf(pack.documentId);
    const { scope, state } = await publishCatalog(strapi, {
      products: [{ odId: Number(row.od_id), compositeId: row.composite_id }],
    });
    assert.deepEqual(scope, { all: true });
    assert.deepEqual(state.all, [state.revision, msOf(state)]);
  });

  test("a lock held on brands never holds a publication: it refreshes everything instead", async () => {
    const coal = await f.catalog.coal();
    const knex = strapi.db.connection;
    const lock = await knex.transaction();
    let result;
    const started = Date.now();
    try {
      await lock.raw("lock table brands in access exclusive mode");
      result = await publishCatalog(strapi, { products: [{ odId: coal.odId }] });
    } finally {
      await lock.rollback();
    }
    assert.ok(Date.now() - started < 1500, `waited ${Date.now() - started} ms`);
    assert.deepEqual(result.scope, { all: true });
    assert.deepEqual(result.state.all, [result.state.revision, msOf(result.state)]);
  });

  test("inside a caller's transaction a lock on brands neither aborts it nor changes its lock timeout", async () => {
    const coal = await f.catalog.coal();
    const inCaller = (locked) =>
      strapi.db.transaction(async ({ trx }) => {
        await trx.raw("set local lock_timeout = '7s'");
        const { scope } = await publishCatalog(strapi, { products: [{ odId: coal.odId }] });
        const { rows } = await trx.raw("select current_setting('lock_timeout') as value");
        await trx(TABLE).first();
        return { locked, all: scope.all === true, timeout: rows[0].value };
      });
    assert.deepEqual(await inCaller(false), { locked: false, all: false, timeout: "7s" });
    const lock = await strapi.db.connection.transaction();
    try {
      await lock.raw("lock table brands in access exclusive mode");
      assert.deepEqual(await inCaller(true), { locked: true, all: true, timeout: "7s" });
    } finally {
      await lock.rollback();
    }
  });

  test("withdrawn and republished identities are recorded per locale at the publication time", async () => {
    const product = await f.createProduct({ name: "Visible", ruName: "Видимый" });
    const uk = `uk:${product.compositeId}`;
    const ru = `ru:${product.compositeId}`;
    const listed = await publishCatalog(strapi, { products: [{ odId: product.odId }] });
    assert.equal(listed.state.visibility[uk], undefined);

    // A live product change also publishes on its own, so a change may be recorded by that publication.
    const recordedBetween = ([changedMs, visible], expected, after, state) => {
      assert.equal(visible, expected);
      assert.ok(changedMs > msOf(after) && changedMs <= msOf(state), `${changedMs}`);
    };
    await strapi.documents(PRODUCT_UID).unpublish({ documentId: product.documentId, locale: "uk" });
    const withdrawn = await publishCatalog(strapi, { products: [{ odId: product.odId }] });
    recordedBetween(withdrawn.state.visibility[uk], 0, listed.state, withdrawn.state);
    assert.equal(withdrawn.state.visibility[ru], undefined);

    await strapi.documents(PRODUCT_UID).publish({ documentId: product.documentId, locale: "uk" });
    await strapi.documents(PRODUCT_UID).unpublish({ documentId: product.documentId, locale: "ru" });
    const full = await publishCatalog(strapi, { all: true });
    recordedBetween(full.state.visibility[uk], 1, withdrawn.state, full.state);
    recordedBetween(full.state.visibility[ru], 0, withdrawn.state, full.state);
    assert.deepEqual((await readCatalogState(strapi)).visibility[ru], full.state.visibility[ru]);
  });

  test("a product published and withdrawn between publications is still recorded as withdrawn", async () => {
    const product = await f.createProduct({ name: "Brief", ruName: "Краткий" });
    await strapi.db.settleTransactionHooks();
    const before = await readCatalogState(strapi);
    await strapi.documents(PRODUCT_UID).unpublish({ documentId: product.documentId, locale: "uk" });
    const { state } = await publishCatalog(strapi, { all: true });
    // The withdrawal also publishes on its own, so that publication may record it first.
    const [changedMs, visible] = state.visibility[`uk:${product.compositeId}`];
    assert.equal(visible, 0);
    assert.ok(changedMs > msOf(before) && changedMs <= msOf(state), `${changedMs}`);
    assert.equal(state.visibility[`ru:${product.compositeId}`], undefined);
  });

  test("exact scopes stay bounded: the oldest fold into a floor that covers every product without its own", async () => {
    let oldest;
    for (let round = 0; round * 200 <= MAX_SCOPES; round++) {
      const products = Array.from({ length: 200 }, (_, index) => ({
        odId: 100_000 + round * 200 + index,
      }));
      const { state } = await publishCatalog(strapi, { products });
      oldest ??= [state.revision, msOf(state)];
    }
    const { state } = await publishCatalog(strapi, { products: [{ odId: 1 }] });
    assert.ok(Object.keys(state.scopes).length <= MAX_SCOPES);
    assert.equal(state.scopes["n:100000"], undefined);
    assert.ok(state.floor[1] >= oldest[1]);
    assert.ok(state.floor[1] < msOf(state));
    assert.deepEqual(state.scopes["n:1"], [state.revision, msOf(state)]);
    await publishCatalog(strapi, { all: true });
  });

  test("state reads answer with a validator of the state they return", async () => {
    const get = (headers = {}) =>
      fetch(`${app.url}/api/storefront/catalog-state`, {
        headers: { authorization: `Bearer ${token}`, ...headers },
      });
    const first = await get();
    assert.equal(first.status, 200);
    const state = await first.json();
    const tag = first.headers.get("etag");
    assert.equal(tag, `"${state.revision}-${msOf(state)}"`);
    const unchanged = await get({ "if-none-match": tag });
    assert.equal(unchanged.status, 304);
    assert.equal(unchanged.headers.get("etag"), tag);

    await publishCatalog(strapi, { products: [{ odId: 77 }] });
    const changed = await get({ "if-none-match": tag });
    assert.equal(changed.status, 200);
    const next = await changed.json();
    assert.equal(next.revision, state.revision + 1);
    assert.equal(changed.headers.get("etag"), `"${next.revision}-${msOf(next)}"`);
  });

  test("a state read that starts after a publication never answers with a read from before it", async () => {
    const get = () =>
      fetch(`${app.url}/api/storefront/catalog-state`, {
        headers: { authorization: `Bearer ${token}` },
      }).then(async (response) => ({
        tag: response.headers.get("etag"),
        state: await response.json(),
      }));
    const knex = strapi.db.connection;
    const before = await readCatalogState(strapi);
    const lock = await knex.transaction();
    let early;
    let late;
    try {
      await lock.raw(`lock table ?? in access exclusive mode`, [VISIBILITY_TABLE]);
      early = get();
      await delay(250);
      await knex(TABLE)
        .where({ id: 1 })
        .update({
          revision: before.revision + 1,
          published_at: new Date(Math.max(Date.now(), msOf(before) + 1)),
        });
      late = get();
      await delay(250);
    } finally {
      await lock.rollback();
    }
    const [earlyAnswer, lateAnswer] = await Promise.all([early, late]);
    for (const { tag, state } of [earlyAnswer, lateAnswer]) {
      assert.equal(tag, `"${state.revision}-${msOf(state)}"`);
    }
    assert.equal(lateAnswer.state.revision, before.revision + 1);
    await publishCatalog(strapi, { all: true });
  });

  test("a restored state row continues with publications later than any it lost", async () => {
    const knex = strapi.db.connection;
    const saved = await knex(TABLE).first();
    const lost = await publishCatalog(strapi, { products: [{ odId: 4 }] });
    await knex(TABLE).update(saved);
    const restored = await readCatalogState(strapi);
    assert.ok(msOf(restored) < msOf(lost.state));
    await delay(5);
    const { state } = await publishCatalog(strapi, { products: [{ odId: 4 }] });
    assert.equal(state.revision, lost.state.revision);
    assert.equal(state.epoch, lost.state.epoch);
    assert.ok(msOf(state) > msOf(lost.state));
    assert.deepEqual(state.scopes["n:4"], [state.revision, msOf(state)]);
  });

  test("a start installs the publication state only after another process releases the install lock", async () => {
    const knex = strapi.db.connection;
    await knex.schema.dropTable(VISIBILITY_TABLE);
    await knex.schema.dropTable(TABLE);
    const { Client } = require("pg");
    const other = new Client({ connectionString: process.env.DATABASE_URL });
    await other.connect();
    try {
      await other.query("begin");
      await other.query("select pg_advisory_xact_lock($1)", [INSTALL_LOCK]);
      let installed = false;
      const install = ensureCatalogState(strapi).then(() => {
        installed = true;
      });
      await delay(300);
      assert.equal(installed, false);
      assert.equal(await knex.schema.hasTable(TABLE), false);
      await other.query("commit");
      await install;
    } finally {
      await other.end();
    }
    assert.equal((await readCatalogState(strapi)).revision, 1);
  });

  test("simultaneous installs on a fresh database both succeed and keep the published identities", async () => {
    const knex = strapi.db.connection;
    const product = await f.createProduct({ name: "Installed", ruName: "Установлен" });
    await knex.schema.dropTable(VISIBILITY_TABLE);
    await knex.schema.dropTable(TABLE);
    await Promise.all([ensureCatalogState(strapi), ensureCatalogState(strapi)]);
    const rows = await knex(VISIBILITY_TABLE).where({ composite_id: product.compositeId });
    assert.deepEqual(rows.map(({ locale }) => locale).sort(), ["ru", "uk"]);
    assert.equal((await readCatalogState(strapi)).revision, 1);
  });
});

describe("storefront publication state across restarts", { skip: SKIP_REASON }, () => {
  test("the state survives restarts; an older format reads as one publication and a lost row gets a new epoch", async () => {
    const first = await startStrapi({ name: "catalog_state" });
    const url = process.env.DATABASE_URL;
    let running = first.strapi;
    try {
      await publishCatalog(running, { products: [{ odId: 3, compositeId: "3-a" }] });
      const { state: saved } = await publishCatalog(running, { all: true });
      await ensureCatalogState(running);
      assert.deepEqual(await readCatalogState(running), saved);
      await running.destroy();
      running = null;

      const second = await startStrapi({
        name: "catalog_state_reboot",
        env: { DATABASE_URL: url },
      });
      running = second.strapi;
      assert.deepEqual(await readCatalogState(running), saved);
      const { state: continued } = await publishCatalog(running, { products: [{ odId: 4 }] });
      assert.equal(continued.revision, saved.revision + 1);
      assert.equal(continued.epoch, saved.epoch);

      const knex = running.db.connection;
      const publishedAt = new Date(msOf(continued) + 5000);
      await knex(TABLE).update({
        revision: 9,
        published_at: publishedAt,
        state: JSON.stringify({
          epoch: "tokens",
          origin: [1, "t1"],
          all: [[9, "t9"]],
          lists: [],
          products: {},
        }),
      });
      const older = await readCatalogState(running);
      assert.equal(older.epoch, "unversioned");
      assert.deepEqual(older.all, [9, publishedAt.getTime()]);
      assert.deepEqual(older.scopes, {});
      const { state: upgraded } = await publishCatalog(running, { products: [{ odId: 4 }] });
      assert.equal(upgraded.revision, 10);
      assert.notEqual(upgraded.epoch, "unversioned");
      assert.ok(msOf(upgraded) > publishedAt.getTime());

      await knex.schema.dropTable(TABLE);
      await running.destroy();
      running = null;
      const third = await startStrapi({ name: "catalog_state_lost", env: { DATABASE_URL: url } });
      running = third.strapi;
      const recreated = await readCatalogState(running);
      assert.equal(recreated.revision, 1);
      assert.notEqual(recreated.epoch, upgraded.epoch);
    } finally {
      await running?.destroy().catch(() => {});
      await dropDatabase(url);
    }
  });
});
