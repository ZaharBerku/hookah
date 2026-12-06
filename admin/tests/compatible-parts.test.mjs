import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON, adminClient, createTestImage, startStrapi } from "./support/strapi.mjs";

const PRODUCT = "api::product.product";
const SET = "api::compatibility-set.compatibility-set";
const cm = "/content-manager/collection-types/";
const item = (product) => ({
  targetDocumentId: product.documentId,
  fitUk: "32 mm",
  fitRu: "32 mm",
  verificationNote: "Bench fit",
});

describe("compatible parts on PostgreSQL", { skip: SKIP_REASON }, () => {
  let strapi, stop, admin, url, image;
  const categories = {};
  const products = () => strapi.documents(PRODUCT);
  const sets = () => strapi.documents(SET);
  const createProduct = (name, category = "accessory", stock = 2) =>
    products().create({
      status: "published",
      locale: "uk",
      data: {
        name,
        category: categories[category],
        numberOf: stock,
        previewImage: image.id,
        product: [{ __component: "products." + category }],
      },
    });
  const translate = (p, category = "hookah") =>
    products().update({
      documentId: p.documentId,
      locale: "ru",
      status: "published",
      data: {
        name: p.name + " RU",
        slug: p.slug + "-ru",
        category: categories[category],
        product: [{ __component: "products." + category }],
      },
    });
  const assign = (p, set) =>
    products().update({
      documentId: p.documentId,
      locale: "uk",
      data: { compatibilitySetRef: set?.documentId ?? null },
    });
  const read = async (p, locale = "uk") => {
    const { readPublishedParts } = await import("../src/compatibility/read.js");
    return readPublishedParts(strapi, p.documentId, locale);
  };
  const names = async (p, locale) => (await read(p, locale)).map(({ target }) => target.name);
  before(async () => {
    ({ strapi, stop, url } = await startStrapi({ name: "compatible_parts", listen: true }));
    admin = await adminClient(strapi, url);
    image = await createTestImage(strapi);
    for (const name of ["accessory", "hookah", "coal", "tobacco"]) {
      categories[name] = (
        await strapi.documents("api::category.category").create({ status: "published", data: { name } })
      ).documentId;
    }
  });
  after(async () => stop?.());

  test("shared publication, locale-specific targets, exceptions and independent drafts", async () => {
    const first = await createProduct("Silver", "hookah");
    assert.equal(first.compatibilitySetRef, null);
    const second = await createProduct("Black", "hookah");
    const exception = await createProduct("Limited", "hookah");
    const part = await createProduct("Ring");
    const sold = await createProduct("Stem", "accessory", 0);
    await translate(sold, "accessory");
    await translate(first);
    await products().update({
      documentId: first.documentId,
      locale: "ru",
      data: { name: "Unreleased title" },
    });
    const set = await sets().create({
      status: "published",
      data: { name: "Series", items: [item(part), item(sold)] },
    });
    for (const owner of [first, second, exception]) {
      await assign(owner, set);
      assert.deepEqual(await names(owner), []);
      await products().publish({ documentId: owner.documentId, locale: "uk" });
    }
    assert.deepEqual(await names(first), ["Ring", "Stem"]);
    assert.deepEqual(await names(first, "ru"), ["Stem RU"]);
    const ru = await products().findOne({
      documentId: first.documentId,
      locale: "ru",
      status: "published",
    });
    assert.equal(ru.name, "Silver RU");
    assert.equal(
      (await products().findOne({ documentId: first.documentId, locale: "ru" })).name,
      "Unreleased title"
    );
    await translate(second);
    assert.deepEqual(await names(second, "ru"), ["Stem RU"]);
    const custom = await sets().create({
      status: "published",
      data: { name: "Override", items: [item(part)] },
    });
    await assign(exception, custom);
    await products().publish({ documentId: exception.documentId });
    await sets().update({ documentId: set.documentId, data: { items: [item(sold)] } });
    assert.deepEqual(await names(second), ["Ring", "Stem"]);
    await sets().publish({ documentId: set.documentId });
    assert.deepEqual(await names(first), ["Stem"]);
    assert.deepEqual(await names(second), ["Stem"]);
    assert.deepEqual(await names(exception), ["Ring"]);
    await sets().unpublish({ documentId: set.documentId });
    assert.deepEqual(await names(first), []);
    await sets().publish({ documentId: set.documentId });
    assert.deepEqual(await names(first), ["Stem"]);
    await products().unpublish({ documentId: sold.documentId, locale: "ru" });
    assert.deepEqual(await names(first, "ru"), []);
    await assign(second, null);
    await products().publish({ documentId: second.documentId });
    assert.deepEqual(await names(second), []);
    await sets().delete({ documentId: set.documentId });
    assert.deepEqual(await names(first), []);
  });

  test("editor saves and bulk publication validate the persisted component values atomically", async () => {
    const create = await admin("POST", cm + SET, { name: "Editor set", items: [] });
    assert.equal(create.status, 201, JSON.stringify(create.body));
    const { documentId } = create.body.data;
    const target = await createProduct("Adapter");
    const valid = await sets().create({ data: { name: "Other", items: [item(target)] } });
    const bulk = await admin("POST", cm + SET + "/actions/bulkPublish", {
      documentIds: [valid.documentId, documentId],
    });
    assert.equal(bulk.status, 400, JSON.stringify(bulk.body));
    assert.equal(await sets().findOne({ documentId: valid.documentId, status: "published" }), null);
    const path = cm + SET + "/" + documentId;
    const save = await admin("PUT", path, { items: [item(target)] });
    assert.equal(save.status, 200, JSON.stringify(save.body));
    assert.equal(save.body.data.items[0].verificationNote, "Bench fit");
    const { id } = save.body.data.items[0];
    await sets().update({ documentId, data: { items: [{ id, fitUk: "33 mm" }] } });
    await sets().publish({ documentId });
    const entry = await sets().findOne({ documentId, status: "published", populate: ["items"] });
    assert.equal(entry.items[0].fitUk, "33 mm");
    assert.equal(entry.items[0].verificationNote, "Bench fit");
    for (const field of ["fitUk", "fitRu", "verificationNote", "targetDocumentId"]) {
      await sets()
        .update({ documentId, data: { items: [{ id, [field]: " " }] } })
        .then(
          () => assert.rejects(sets().publish({ documentId }), { name: "ValidationError" }),
          (err) => assert.equal(err.name, "ValidationError")
        );
      await sets().update({ documentId, data: { items: [{ id, ...item(target) }] } });
    }
    for (const items of [
      [item(target), item(target)],
      Array(5).fill(item(target)),
      [{ ...item(target), targetDocumentId: "missing" }],
      [{ ...item(target), fitRu: "x".repeat(101) }],
    ]) {
      await assert.rejects(sets().update({ documentId, status: "published", data: { items } }), {
        name: "ValidationError",
      });
    }
  });

  test("every owner and both set versions participate in pair validation", async () => {
    const target = await createProduct("Connector");
    const blocked = await createProduct("Mixture", "tobacco");
    const owner = await createProduct("Source", "hookah");
    const set = await sets().create({
      status: "published",
      data: { name: "Rules", items: [item(target)] },
    });
    await assert.rejects(assign(blocked, set), { name: "ValidationError" });
    await assert.rejects(assign(owner, { documentId: "missing" }), { name: "ValidationError" });
    await assign(owner, set);
    await products().publish({ documentId: owner.documentId });
    await assign(owner, null);
    for (const invalid of [owner, blocked]) {
      await assert.rejects(
        sets().update({ documentId: set.documentId, data: { items: [item(invalid)] } }),
        { name: "ValidationError" }
      );
    }
    await sets().update({ documentId: set.documentId, data: { items: [] } });
    await assert.rejects(assign(target, set), { name: "ValidationError" });
    await products().update({
      documentId: target.documentId,
      status: "published",
      data: { category: categories.tobacco },
    });
    assert.deepEqual(await names(owner), []);
  });

  test("a combined save and first publication cannot hide an invalid locale draft", async () => {
    const owner = await createProduct("Late translation", "hookah");
    const path = cm + PRODUCT + "/" + owner.documentId;
    const target = await createProduct("Spare");
    const set = await sets().create({ data: { name: "Translation set", items: [item(target)] } });
    const saved = await admin("PUT", path + "?locale=uk", { compatibilitySetRef: set.documentId });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.data.compatibilitySetRef, set.documentId);
    await products().publish({ documentId: owner.documentId, locale: "uk" });
    await assert.rejects(
      products().update({
        documentId: owner.documentId,
        locale: "ru",
        status: "published",
        data: {
          name: "Translation",
          slug: "translation",
          category: categories.hookah,
          product: [{ __component: "products.hookah" }],
          compatibilitySetRef: "missing",
        },
      }),
      { name: "ValidationError" }
    );
    assert.equal(await products().findOne({ documentId: owner.documentId, locale: "ru" }), null);
  });

  test("racing assignment and component edit cannot create a self reference", async () => {
    const source = await createProduct("Concurrent source");
    const other = await createProduct("Concurrent target");
    const set = await sets().create({ data: { name: "Concurrent set", items: [item(other)] } });
    const outcomes = await Promise.allSettled([
      assign(source, set),
      sets().update({ documentId: set.documentId, data: { items: [item(source)] } }),
    ]);
    assert.equal(outcomes.filter((result) => result.status === "fulfilled").length, 1);
    assert.equal(outcomes.find((result) => result.status === "rejected").reason.name, "ValidationError");
  });

  test("an importer can recover from invalid rows within its transaction", async () => {
    const target = await createProduct("Nested target");
    const set = await sets().create({ data: { name: "Import", items: [item(target)] } });
    await strapi.db.transaction(async () => {
      await assert.rejects(
        sets().update({
          documentId: set.documentId,
          data: { items: [item(target), item(target)] },
        }),
        { name: "ValidationError" }
      );
      await sets().update({ documentId: set.documentId, data: { name: "Imported" } });
    });
    const saved = await sets().findOne({ documentId: set.documentId, populate: ["items"] });
    assert.equal(saved.name, "Imported");
    assert.equal(saved.items.length, 1);
  });

  test("a picker cleared to an empty string removes only the draft assignment", async () => {
    const owner = await createProduct("Clearable");
    const set = await sets().create({ data: { name: "Clearable set" } });
    await assign(owner, set);
    await products().publish({ documentId: owner.documentId });
    const draft = await products().update({
      documentId: owner.documentId,
      data: { compatibilitySetRef: "" },
    });
    assert.equal(draft.compatibilitySetRef, null);
    assert.equal(
      (await products().findOne({ documentId: owner.documentId, status: "published" }))
        .compatibilitySetRef,
      set.documentId
    );
  });

  test("four ordered parts are valid but a fifth or another document with the same SKU is rejected", async () => {
    const owner = await createProduct("Heater", "coal");
    const parts = [];
    for (const name of ["Tray", "Clamp", "Mesh", "Shield", "Handle"])
      parts.push(await createProduct(name));
    const set = await sets().create({
      status: "published",
      data: { name: "Heat parts", items: parts.slice(0, 4).map(item) },
    });
    await assign(owner, set);
    await products().publish({ documentId: owner.documentId });
    assert.deepEqual(await names(owner), ["Tray", "Clamp", "Mesh", "Shield"]);
    await assert.rejects(
      sets().update({ documentId: set.documentId, data: { items: parts.map(item) } }),
      { name: "ValidationError" }
    );
    await strapi.db
      .query(PRODUCT)
      .updateMany({ where: { documentId: parts[4].documentId }, data: { odId: parts[0].odId } });
    await assert.rejects(
      sets().update({ documentId: set.documentId, data: { items: [item(parts[0]), item(parts[4])] } }),
      { name: "ValidationError" }
    );
    await products().delete({ documentId: parts[1].documentId, locale: "*" });
    assert.deepEqual(await names(owner), ["Tray", "Mesh", "Shield"]);
  });

  test("owner lookup is indexed and editorial sets have no content API", async () => {
    const indexes = await strapi.db.connection("pg_indexes").where({ tablename: "products" });
    assert.ok(indexes.some(({ indexdef }) => indexdef.includes("(compatibility_set_ref)")));
    const { accessKey } = await strapi
      .service("admin::api-token")
      .create({ name: "Compatibility test", type: "full-access", lifespan: null });
    const headers = { authorization: "Bearer " + accessKey, "content-type": "application/json" };
    assert.equal(
      (await fetch(url + "/api/compatibility-sets?status=draft&populate=*", { headers })).status,
      404
    );
    const gql = await fetch(url + "/graphql", {
      method: "POST",
      headers,
      body: JSON.stringify({
        query: "{ compatibilitySets { data { id } } }",
      }),
    });
    assert.match((await gql.json()).errors[0].message, /Cannot query field "compatibilitySets"/);
  });
});
