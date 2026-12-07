import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON, createTestImage, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { assignBowlSubtype } = require("../scripts/assign-bowl-subtype.js");

const PRODUCT = "api::product.product";
const SUBTYPE = "api::subtype.subtype";
const TYPE = "api::type.type";
const SCHEMA = "public";

describe("assigning bowls to the clay subtype", { skip: SKIP_REASON }, () => {
  let app, strapi, db, image, category;
  const types = {};
  const subtypes = {};
  const bowls = {};

  const products = () => strapi.documents(PRODUCT);
  const linkRows = () => db("products_subtype_lnk").orderBy("id");

  const createType = async (slugType) => {
    const data = { name: slugType, slug: slugType, slugType };
    const { documentId } = await strapi.documents(TYPE).create({ locale: "uk", status: "published", data });
    await strapi.documents(TYPE).update({ documentId, locale: "ru", status: "published", data });
    return documentId;
  };

  const createSubtype = async (slug, uk, ru) => {
    const documents = strapi.documents(SUBTYPE);
    const data = { slug, type: types.chasha };
    const { documentId } = await documents.create({ locale: "uk", status: "published", data: { name: uk, ...data } });
    await documents.update({ documentId, locale: "ru", status: "published", data: { name: ru, ...data } });
    return documentId;
  };

  const productData = (name, type, extra = {}) => ({
    name,
    price: 100,
    numberOf: 2,
    previewImage: image.id,
    category,
    type,
    product: [{ __component: "products.accessory" }],
    ...extra,
  });

  const createProduct = async (name, type, { ru = false, status = "published", extra } = {}) => {
    const created = await products().create({ locale: "uk", status, data: productData(name, type, extra) });
    if (ru) {
      await products().update({
        documentId: created.documentId,
        locale: "ru",
        status,
        data: productData(`${name} RU`, type, { slug: `${created.slug}-ru`, ...extra }),
      });
    }
    return created.documentId;
  };

  const read = (documentId, locale, status) =>
    products().findOne({ documentId, locale, status, populate: { subtype: { fields: ["slug", "name"] } } });

  const subtypeOf = async (documentId, locale, status) => (await read(documentId, locale, status))?.subtype ?? null;

  const run = (apply, extra = {}) => assignBowlSubtype(db, SCHEMA, { apply, ...extra });

  before(async () => {
    app = await startStrapi({ name: "assign_bowl_subtype", seedLocalesBeforeBootstrap: true });
    strapi = app.strapi;
    db = strapi.db.connection;
    image = await createTestImage(strapi);
    category = (
      await strapi.documents("api::category.category").create({ status: "published", data: { name: "accessory" } })
    ).documentId;
    types.chasha = await createType("chasha");
    types.kolbi = await createType("kolbi");
    subtypes.hlyniani = await createSubtype("hlyniani", "Глиняні", "Глиняные");
    subtypes.sylikonovi = await createSubtype("sylikonovi", "Силіконові", "Силиконовые");

    bowls.b1 = await createProduct("Чаша B1", types.chasha, { ru: true });
    bowls.b2 = await createProduct("Чаша B2", types.chasha);
    await products().update({ documentId: bowls.b2, locale: "uk", data: { name: "Чаша B2 нова" } });
    bowls.b3 = await createProduct("Чаша B3", types.chasha, { extra: { subtype: subtypes.sylikonovi } });
    bowls.b4 = await createProduct("Чаша B4", types.chasha, { status: "draft" });
    bowls.k1 = await createProduct("Колба K1", types.kolbi);
  });

  after(async () => {
    await app?.stop();
  });

  test("dry run writes nothing and reports what it would link", async () => {
    const before = await linkRows();
    const result = await run(false);
    assert.deepEqual(result.linked, { uk: { draft: 3, published: 2 }, ru: { draft: 1, published: 1 } });
    assert.equal(result.alreadySet, 2);
    assert.deepEqual(await linkRows(), before);
  });

  test("apply links every bowl version without a subtype to the same locale and state", async () => {
    const result = await run(true);
    assert.deepEqual(result.linked, { uk: { draft: 3, published: 2 }, ru: { draft: 1, published: 1 } });
    for (const status of ["draft", "published"]) {
      assert.equal((await subtypeOf(bowls.b1, "uk", status))?.name, "Глиняні", status);
      assert.equal((await subtypeOf(bowls.b1, "ru", status))?.name, "Глиняные", status);
      assert.equal((await subtypeOf(bowls.b3, "uk", status))?.slug, "sylikonovi", status);
      assert.equal(await subtypeOf(bowls.k1, "uk", status), null, status);
    }
    assert.equal((await subtypeOf(bowls.b4, "uk", "draft"))?.slug, "hlyniani");
    assert.equal(await read(bowls.b4, "uk", "published"), null);

    const targets = await db("products_subtype_lnk as l")
      .join("products as p", "p.id", "l.product_id")
      .join("subtypes as s", "s.id", "l.subtype_id")
      .where("s.slug", "hlyniani")
      .select({ productLocale: "p.locale", productPublished: "p.published_at", locale: "s.locale", published: "s.published_at" });
    assert.equal(targets.length, 7);
    for (const row of targets) {
      assert.equal(row.locale, row.productLocale);
      assert.equal(Boolean(row.published), Boolean(row.productPublished));
    }
  });

  test("apply never publishes pending drafts", async () => {
    const published = await read(bowls.b2, "uk", "published");
    const draft = await read(bowls.b2, "uk", "draft");
    assert.equal(published.name, "Чаша B2");
    assert.equal(draft.name, "Чаша B2 нова");
    assert.equal(published.subtype?.slug, "hlyniani");
    assert.equal(draft.subtype?.slug, "hlyniani");
  });

  test("link rows match what Strapi writes", async () => {
    const rowsOf = (documentId) =>
      db("products_subtype_lnk as l")
        .join("products as p", "p.id", "l.product_id")
        .where("p.document_id", documentId)
        .select("l.*");
    const [script] = await rowsOf(bowls.b1);
    const [strapiRow] = await rowsOf(bowls.b3);
    assert.ok(script && strapiRow);
    const shape = (row) =>
      Object.fromEntries(Object.entries(row).map(([key, value]) => [key, value === null ? null : typeof value]));
    assert.deepEqual(shape(script), shape(strapiRow));
    const columns = Object.keys(await db("products_subtype_lnk").columnInfo()).sort();
    assert.ok(columns.includes("product_ord"), columns.join(", "));
    const orders = await db("products_subtype_lnk").whereNotNull("product_ord").count({ count: "*" });
    assert.equal(Number(orders[0].count), (await linkRows()).length);
  });

  test("a later publish keeps the subtype", async () => {
    await products().update({ documentId: bowls.b1, locale: "uk", data: { name: "Чаша B1 нова" } });
    await products().publish({ documentId: bowls.b1, locale: "uk" });
    const published = await read(bowls.b1, "uk", "published");
    assert.equal(published.name, "Чаша B1 нова");
    assert.equal(published.subtype?.slug, "hlyniani");
  });

  test("a second apply links nothing", async () => {
    const before = await linkRows();
    const result = await run(true);
    assert.deepEqual(result.linked, { uk: { draft: 0, published: 0 }, ru: { draft: 0, published: 0 } });
    assert.deepEqual(await linkRows(), before);
  });

  test("refuses when the subtype is missing in a locale", async () => {
    const b5 = await createProduct("Чаша B5", types.chasha, { ru: true });
    await strapi.documents(SUBTYPE).delete({ documentId: subtypes.hlyniani, locale: "ru" });
    const before = await linkRows();
    await assert.rejects(run(true), /hlyniani/);
    assert.deepEqual(await linkRows(), before);
    assert.equal(await subtypeOf(b5, "uk", "published"), null);
  });
});
