import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";

import { SKIP_REASON, createTestImage, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { syncPackWeights } = require("../src/api/product/utils/pack-weight.js");

const PRODUCT = "api::product.product";
const TOBACCO = "api::tobacco.tobacco";
const WEIGHT = "api::weight.weight";

describe("product pack weight", { skip: SKIP_REASON }, () => {
  let app;
  let strapi;
  let db;
  let image;
  let category;
  let weights;
  let flavour;

  const products = () => strapi.documents(PRODUCT);
  const slugOf = (name) => `${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}-${randomUUID().slice(0, 6)}`;

  const zone = (weight, locale = "uk") => [
    {
      __component: "products.tobacco",
      tobacco: { documentId: flavour.documentId, locale },
      ...(weight ? { weight: weights[weight].documentId } : {}),
    },
  ];

  const createProduct = async (name, weight, extra = {}) => {
    const created = await products().create({
      locale: "uk",
      data: {
        name,
        slug: slugOf(name),
        price: 100,
        numberOf: 3,
        previewImage: image.id,
        category: category.documentId,
        product: zone(weight),
        ...extra,
      },
      status: "published",
    });
    await products().update({
      documentId: created.documentId,
      locale: "ru",
      data: { name: `${name} ru`, slug: slugOf(`${name} ru`), product: zone(weight, "ru") },
      status: "published",
    });
    return created;
  };

  const packWeightsOf = async (documentId) =>
    (
      await db("products")
        .where("document_id", documentId)
        .orderBy([{ column: "locale" }, { column: "published_at", order: "asc", nulls: "first" }])
        .select("locale", "published_at", "pack_weight")
    ).map((row) => `${row.locale}/${row.published_at ? "published" : "draft"}=${row.pack_weight}`);

  before(async () => {
    app = await startStrapi({ name: "pack_weight" });
    strapi = app.strapi;
    db = strapi.db.connection;
    image = await createTestImage(strapi);
    category = await strapi
      .documents("api::category.category")
      .create({ locale: "uk", data: { name: "tobacco" }, status: "published" });
    weights = {};
    for (const size of [50, 100, 250]) {
      weights[size] = await strapi.documents(WEIGHT).create({ data: { size }, status: "published" });
    }
    flavour = await strapi
      .documents(TOBACCO)
      .create({ locale: "uk", data: { name: "Shared flavour", weights: [weights[100].documentId] }, status: "published" });
    await strapi.documents(TOBACCO).update({
      documentId: flavour.documentId,
      locale: "ru",
      data: { name: "Shared flavour ru", weights: [weights[100].documentId] },
      status: "published",
    });
  });

  after(async () => {
    await app?.stop();
  });

  test("takes the pack's own weight, not the weights of its flavour entry", async () => {
    const product = await createProduct("Pack 50", 50);
    assert.deepEqual(await packWeightsOf(product.documentId), [
      "ru/draft=50",
      "ru/published=50",
      "uk/draft=50",
      "uk/published=50",
    ]);
  });

  test("follows a weight change and ignores a value sent by the client", async () => {
    const product = await createProduct("Pack moved", 50, { packWeight: 999 });
    assert.ok(!(await packWeightsOf(product.documentId)).some((row) => row.endsWith("=999")));
    await products().update({
      documentId: product.documentId,
      locale: "uk",
      data: { product: zone(250), packWeight: 7 },
      status: "published",
    });
    const rows = await packWeightsOf(product.documentId);
    assert.deepEqual(rows.filter((row) => row.startsWith("uk/")), ["uk/draft=250", "uk/published=250"]);
    assert.deepEqual(rows.filter((row) => row.startsWith("ru/")), ["ru/draft=50", "ru/published=50"]);
  });

  test("a pack without a weight has none", async () => {
    const product = await createProduct("Pack bare", null);
    assert.deepEqual(await packWeightsOf(product.documentId), [
      "ru/draft=null",
      "ru/published=null",
      "uk/draft=null",
      "uk/published=null",
    ]);
  });

  test("the catalog filters packs by their own weight", async () => {
    const fifty = await createProduct("Filter 50", 50);
    const hundred = await createProduct("Filter 100", 100);
    const found = await products().findMany({
      locale: "uk",
      status: "published",
      filters: { packWeight: { $in: [50] }, documentId: { $in: [fifty.documentId, hundred.documentId] } },
      fields: ["name"],
    });
    assert.deepEqual(
      found.map((row) => row.name),
      ["Filter 50"]
    );
  });

  test("returns the stored value from create, update and clone", async () => {
    const created = await products().create({
      locale: "uk",
      data: {
        name: "Pack result",
        slug: slugOf("Pack result"),
        price: 100,
        numberOf: 3,
        previewImage: image.id,
        category: category.documentId,
        product: zone(50),
        packWeight: 999,
      },
    });
    assert.equal(created.packWeight, 50);
    const updated = await products().update({
      documentId: created.documentId,
      locale: "uk",
      data: { product: zone(100) },
    });
    assert.equal(updated.packWeight, 100);
    const cloned = await products().clone({
      documentId: created.documentId,
      locale: "uk",
      data: { packWeight: 999 },
    });
    assert.deepEqual(
      cloned.entries.map((entry) => entry.packWeight),
      cloned.entries.map(() => 100)
    );
  });

  test("the first tobacco component gives the weight", async () => {
    const product = await createProduct("Pack two parts", 100);
    await products().update({
      documentId: product.documentId,
      locale: "uk",
      data: { product: [...zone(100), ...zone(50)] },
      status: "published",
    });
    const rows = await packWeightsOf(product.documentId);
    assert.deepEqual(rows.filter((row) => row.startsWith("uk/")), ["uk/draft=100", "uk/published=100"]);
  });

  const inUse = { name: "ValidationError", message: /used by tobacco packs/ };

  test("a weight entry that packs use keeps its size", async () => {
    const entry = await strapi.documents(WEIGHT).create({ data: { size: 60 }, status: "published" });
    weights[60] = entry;
    const product = await createProduct("Pack odd", 60);
    const before = await packWeightsOf(product.documentId);
    await assert.rejects(
      strapi.documents(WEIGHT).update({ documentId: entry.documentId, data: { size: 75 }, status: "published" }),
      inUse
    );
    await assert.rejects(strapi.documents(WEIGHT).update({ documentId: entry.documentId, data: { size: 75 } }), inUse);
    await assert.rejects(strapi.documents(WEIGHT).unpublish({ documentId: entry.documentId }), inUse);
    await assert.rejects(strapi.documents(WEIGHT).delete({ documentId: entry.documentId }), inUse);
    const sizes = await db("weights").where("document_id", entry.documentId).pluck("size");
    assert.deepEqual([...new Set(sizes)], [60]);
    assert.deepEqual(await packWeightsOf(product.documentId), before);
    await db("products").where("document_id", product.documentId).update({ pack_weight: null });
    await assert.rejects(strapi.documents(WEIGHT).delete({ documentId: entry.documentId }), inUse);
    await syncPackWeights(strapi);
  });

  test("a weight only a product draft uses cannot be unpublished", async () => {
    const entry = await strapi.documents(WEIGHT).create({ data: { size: 110 }, status: "published" });
    weights[110] = entry;
    const product = await createProduct("Pack draft only", 100);
    await products().update({ documentId: product.documentId, locale: "uk", data: { product: zone(110) } });
    await assert.rejects(strapi.documents(WEIGHT).unpublish({ documentId: entry.documentId }), inUse);
    await assert.rejects(strapi.documents(WEIGHT).delete({ documentId: entry.documentId }), inUse);
  });

  test("a weight entry no pack uses can still change", async () => {
    const entry = await strapi.documents(WEIGHT).create({ data: { size: 30 }, status: "published" });
    await strapi.documents(WEIGHT).update({ documentId: entry.documentId, data: { size: 35 }, status: "published" });
    await strapi.documents(WEIGHT).unpublish({ documentId: entry.documentId });
    await strapi.documents(WEIGHT).delete({ documentId: entry.documentId });
  });

  test("a weight change waits for a product still being saved with it", async () => {
    const entry = await strapi.documents(WEIGHT).create({ data: { size: 80 }, status: "published" });
    weights[80] = entry;
    let release;
    let ready;
    const gate = new Promise((resolve) => (release = resolve));
    const started = new Promise((resolve) => (ready = resolve));
    let product;
    const saving = strapi.db.transaction(async () => {
      product = await createProduct("Pack racing", 80);
      ready();
      await gate;
    });
    await started;
    const changing = strapi.documents(WEIGHT).update({
      documentId: entry.documentId,
      data: { size: 85 },
      status: "published",
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    release();
    await saving;
    await assert.rejects(changing, inUse);
    assert.deepEqual(await packWeightsOf(product.documentId), [
      "ru/draft=80",
      "ru/published=80",
      "uk/draft=80",
      "uk/published=80",
    ]);
  });

  test("a weight edit does not wait on product rows locked by an order", async () => {
    const entry = await strapi.documents(WEIGHT).create({ data: { size: 90 }, status: "published" });
    weights[90] = entry;
    await createProduct("Pack order lock", 90);
    let release;
    let ready;
    const gate = new Promise((resolve) => (release = resolve));
    const started = new Promise((resolve) => (ready = resolve));
    const holding = db.transaction(async (trx) => {
      await trx("products").orderBy("id", "desc").forNoKeyUpdate().pluck("id");
      ready();
      await gate;
    });
    await started;
    const outcome = await Promise.race([
      strapi.documents(WEIGHT).unpublish({ documentId: entry.documentId }).then(
        () => "done",
        (error) => error.name
      ),
      new Promise((resolve) => setTimeout(() => resolve("blocked"), 2000)),
    ]);
    release();
    await holding;
    assert.equal(outcome, "ValidationError");
  });

  test("the boot backfill retries rows another transaction holds instead of waiting", async () => {
    const product = await createProduct("Pack held", 100);
    await db("products").where("document_id", product.documentId).update({ pack_weight: null });
    let release;
    let ready;
    const gate = new Promise((resolve) => (release = resolve));
    const started = new Promise((resolve) => (ready = resolve));
    const holding = db.transaction(async (trx) => {
      await trx("products").where("document_id", product.documentId).forNoKeyUpdate().pluck("id");
      ready();
      await gate;
    });
    await started;
    setTimeout(release, 300);
    await syncPackWeights(strapi);
    await holding;
    assert.deepEqual(await packWeightsOf(product.documentId), [
      "ru/draft=100",
      "ru/published=100",
      "uk/draft=100",
      "uk/published=100",
    ]);
  });

  test("the boot backfill fills missing and stale values", async () => {
    const product = await createProduct("Pack backfill", 100);
    await db("products").where("document_id", product.documentId).update({ pack_weight: null });
    await db("products").where({ document_id: product.documentId, locale: "ru" }).update({ pack_weight: 40 });
    assert.ok((await syncPackWeights(strapi)) >= 4);
    assert.deepEqual(await packWeightsOf(product.documentId), [
      "ru/draft=100",
      "ru/published=100",
      "uk/draft=100",
      "uk/published=100",
    ]);
    assert.equal(await syncPackWeights(strapi), 0);
  });
});
