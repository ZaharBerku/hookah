import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";

import { createOrderFixtures } from "./order-fixtures.mjs";
import { adminForm } from "./support/admin-form.mjs";
import { SKIP_REASON, adminClient, startStrapi } from "./support/strapi.mjs";

const PRODUCT = "api::product.product";

describe("product documents on Strapi 5", { skip: SKIP_REASON }, () => {
  let strapi;
  let stop;
  let admin;
  let baseUrl;
  let hookahCategory;
  let accessoryCategory;
  let orders;

  const products = () => strapi.documents(PRODUCT);

  const rowsOf = (documentId) =>
    strapi.db.query(PRODUCT).findMany({
      select: ["id", "locale", "publishedAt", "odId", "compositeId", "productOdId", "numberOf", "stockBase", "slug"],
      where: { documentId },
      orderBy: [{ locale: "asc" }, { publishedAt: "asc" }],
    });

  const idsOf = async (documentId) => {
    const rows = await rowsOf(documentId);
    return {
      count: rows.length,
      odIds: [...new Set(rows.map((row) => row.odId))],
      compositeIds: [...new Set(rows.map((row) => row.compositeId))],
    };
  };

  const groupKeys = async (documentId, locale) => [
    ...new Set((await rowsOf(documentId)).filter((row) => row.locale === locale).map((row) => row.productOdId)),
  ];

  const createEntry = async (uid, name, locale = "uk") =>
    strapi.documents(uid).create({ data: { name }, locale, status: "published" });

  const addLocale = async (uid, documentId, name, locale = "ru") =>
    strapi.documents(uid).update({ documentId, locale, data: { name }, status: "published" });

  const hookahZone = (hookah) => [{ __component: "products.hookah", hookah: hookah.documentId }];

  const productData = ({ name, slug, category, component, field, target, numberOf = 5 }) => ({
    name,
    slug,
    price: 100,
    numberOf,
    category: category.documentId,
    product: [{ __component: component, [field]: target }],
  });

  const createHookahProduct = (name, hookah, locale = "uk", extra = {}) =>
    products().create({
      locale,
      data: {
        ...productData({
          name,
          slug: name.toLowerCase().replace(/\s+/g, "-"),
          category: hookahCategory,
          component: "products.hookah",
          field: "hookah",
          target: hookah.documentId,
        }),
        ...extra,
      },
    });

  before(async () => {
    ({ strapi, stop, url: baseUrl } = await startStrapi({ name: "product_documents", listen: true }));
    admin = await adminClient(strapi, baseUrl);
    orders = createOrderFixtures(strapi);
    hookahCategory = await createEntry("api::category.category", "hookah");
    accessoryCategory = await createEntry("api::category.category", "accessory");
  });

  after(async () => {
    await stop?.();
  });

  test("a new product gets the next odId and odId-slug as compositeId", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Plain hookah");
    const first = await createHookahProduct("First one", hookah);
    const second = await createHookahProduct("Second one", hookah);
    assert.equal(second.odId, first.odId + 1);
    assert.equal(first.compositeId, `${first.odId}-first-one`);
    assert.equal(second.compositeId, `${second.odId}-second-one`);
  });

  test("ids ignore values sent by the client on create", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Client ids hookah");
    const product = await createHookahProduct("Client ids", hookah, "uk", {
      odId: 1,
      compositeId: "1-taken",
      productOdId: 1,
    });
    assert.notEqual(product.odId, 1);
    assert.equal(product.compositeId, `${product.odId}-client-ids`);
  });

  test("publish, a new locale, republish, unpublish and discard draft keep the ids on every row", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Lifecycle hookah");
    await addLocale("api::hookah.hookah", hookah.documentId, "Lifecycle hookah ru");
    const created = await createHookahProduct("Lifecycle", hookah);
    const expected = { odIds: [created.odId], compositeIds: [`${created.odId}-lifecycle`] };
    const { documentId } = created;

    await products().publish({ documentId, locale: "uk" });
    assert.deepEqual(await idsOf(documentId), { count: 2, ...expected });

    await products().update({
      documentId,
      locale: "ru",
      data: { name: "Lifecycle ru", slug: "lifecycle-ru", product: hookahZone(hookah) },
    });
    assert.deepEqual(await idsOf(documentId), { count: 3, ...expected });

    await products().publish({ documentId, locale: "ru" });
    await products().publish({ documentId, locale: "uk" });
    await products().publish({ documentId, locale: "*" });
    assert.deepEqual(await idsOf(documentId), { count: 4, ...expected });

    await products().unpublish({ documentId, locale: "uk" });
    await products().publish({ documentId, locale: "uk" });
    await products().update({ documentId, locale: "uk", data: { name: "Lifecycle draft edit" } });
    await products().discardDraft({ documentId, locale: "uk" });
    assert.deepEqual(await idsOf(documentId), { count: 4, ...expected });
  });

  test("editing the slug or sending other ids on update changes neither odId nor compositeId", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Slug hookah");
    const created = await createHookahProduct("Old slug", hookah);
    const { documentId } = created;
    await products().publish({ documentId, locale: "uk" });

    await products().update({
      documentId,
      locale: "uk",
      data: { slug: "new-slug", odId: 999999, compositeId: "999999-new-slug" },
      status: "published",
    });

    const rows = await rowsOf(documentId);
    assert.deepEqual(
      rows.map(({ slug, odId, compositeId }) => ({ slug, odId, compositeId })),
      [
        { slug: "new-slug", odId: created.odId, compositeId: `${created.odId}-old-slug` },
        { slug: "new-slug", odId: created.odId, compositeId: `${created.odId}-old-slug` },
      ]
    );
  });

  test("concurrent creates never share an odId", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Busy hookah");
    const created = await Promise.all(
      Array.from({ length: 8 }, (_, index) => createHookahProduct(`Concurrent ${index}`, hookah))
    );
    const odIds = created.map((product) => product.odId);
    assert.equal(new Set(odIds).size, odIds.length);
    const keys = new Set(created.map((product) => product.documentId));
    const groups = await Promise.all([...keys].map((documentId) => groupKeys(documentId, "uk")));
    assert.equal(new Set(groups.flat()).size, 1, "all colour variants share one group key");
  });

  test("a row without odId does not reset the next odId", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Null id hookah");
    const before = await createHookahProduct("Before null", hookah);
    const orphan = await createHookahProduct("Null odId", hookah);
    await strapi.db.query(PRODUCT).updateMany({
      where: { documentId: orphan.documentId },
      data: { odId: null },
    });
    await strapi.store.delete({ type: "api", name: "product", key: "last-odId" });
    const next = await createHookahProduct("After null", hookah);
    assert.ok(next.odId > before.odId, `${next.odId} > ${before.odId}`);
  });

  test("a product created in ru first shares its ids with the uk locale added later", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Ru first hookah", "ru");
    await addLocale("api::hookah.hookah", hookah.documentId, "Ru first hookah uk", "uk");
    const created = await createHookahProduct("Ru first", hookah, "ru");
    assert.equal(created.compositeId, `${created.odId}-ru-first`);
    await products().publish({ documentId: created.documentId, locale: "ru" });
    await products().update({
      documentId: created.documentId,
      locale: "uk",
      data: { name: "Uk later", slug: "uk-later", product: hookahZone(hookah) },
      status: "published",
    });
    assert.deepEqual(await idsOf(created.documentId), {
      count: 4,
      odIds: [created.odId],
      compositeIds: [`${created.odId}-ru-first`],
    });
  });

  test("deleting the newest product does not free its odId", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Deleted hookah");
    const newest = await createHookahProduct("Deleted newest", hookah);
    await products().delete({ documentId: newest.documentId, locale: "*" });
    const next = await createHookahProduct("After delete", hookah);
    assert.equal(next.odId, newest.odId + 1);
  });

  test("colour variants share productOdId per locale and keep it after the hookah is republished", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Variant hookah");
    await addLocale("api::hookah.hookah", hookah.documentId, "Variant hookah ru");
    const other = await createEntry("api::hookah.hookah", "Other hookah");

    const red = await createHookahProduct("Red variant", hookah);
    const blue = await createHookahProduct("Blue variant", hookah);
    const unrelated = await createHookahProduct("Unrelated", other);
    for (const variant of [red, blue]) {
      await products().publish({ documentId: variant.documentId, locale: "uk" });
      await products().update({
        documentId: variant.documentId,
        locale: "ru",
        data: {
          name: `${variant.slug} ru`,
          slug: `${variant.slug}-ru`,
          product: [{ __component: "products.hookah", hookah: { documentId: hookah.documentId, locale: "ru" } }],
        },
        status: "published",
      });
    }

    const [redUk] = await groupKeys(red.documentId, "uk");
    const [redRu] = await groupKeys(red.documentId, "ru");
    assert.ok(Number.isInteger(redUk) && Number.isInteger(redRu));
    assert.deepEqual(await groupKeys(blue.documentId, "uk"), [redUk]);
    assert.deepEqual(await groupKeys(blue.documentId, "ru"), [redRu]);
    assert.notDeepEqual(await groupKeys(unrelated.documentId, "uk"), [redUk]);

    await strapi.documents("api::hookah.hookah").update({
      documentId: hookah.documentId,
      locale: "uk",
      data: { name: "Variant hookah renamed" },
      status: "published",
    });
    await strapi.documents("api::hookah.hookah").publish({ documentId: hookah.documentId, locale: "*" });
    await products().publish({ documentId: red.documentId, locale: "*" });

    const green = await createHookahProduct("Green variant", hookah);
    for (const variant of [red, blue, green]) {
      assert.deepEqual(await groupKeys(variant.documentId, "uk"), [redUk]);
    }
    assert.deepEqual(await groupKeys(blue.documentId, "ru"), [redRu]);

    const published = await products().findMany({
      locale: "uk",
      status: "published",
      filters: { productOdId: { $eq: redUk }, category: { name: { $eq: "hookah" } } },
    });
    assert.deepEqual(published.map((row) => row.documentId).sort(), [red.documentId, blue.documentId].sort());
  });

  test("an accessory variant joins the group of its accessory", async () => {
    const accessory = await createEntry("api::accessory.accessory", "Shared bowl");
    const create = (name) =>
      products().create({
        locale: "uk",
        data: productData({
          name,
          slug: name.toLowerCase().replace(/\s+/g, "-"),
          category: accessoryCategory,
          component: "products.accessory",
          field: "accessory",
          target: accessory.documentId,
        }),
      });
    const black = await create("Black bowl");
    const white = await create("White bowl");
    const [key] = await groupKeys(black.documentId, "uk");
    assert.ok(Number.isInteger(key));
    assert.deepEqual(await groupKeys(white.documentId, "uk"), [key]);
  });

  test("a clone gets new ids and stays in the group of its hookah", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Clone hookah");
    const source = await createHookahProduct("Clone source", hookah);
    const clone = await products().clone({
      documentId: source.documentId,
      locale: "uk",
      data: { name: "Clone copy", slug: "clone-copy" },
    });
    const ids = await idsOf(clone.documentId);
    assert.equal(ids.odIds.length, 1);
    assert.notEqual(ids.odIds[0], source.odId);
    assert.deepEqual(ids.compositeIds, [`${ids.odIds[0]}-clone-copy`]);
    const [key] = await groupKeys(source.documentId, "uk");
    assert.ok(Number.isInteger(key));
    assert.deepEqual(await groupKeys(clone.documentId, "uk"), [key]);
  });

  test("duplicating a product in the admin gives the copy its own ids", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Admin clone hookah");
    const source = await createHookahProduct("Admin clone source", hookah);
    const [sourceKey] = await groupKeys(source.documentId, "uk");
    const cloned = await admin(
      "POST",
      `/content-manager/collection-types/api::product.product/clone/${source.documentId}?locale=uk`,
      {
        name: "Admin clone copy",
        slug: "admin-clone-copy",
        odId: source.odId,
        compositeId: source.compositeId,
        productOdId: sourceKey,
      }
    );
    assert.equal(cloned.status, 200, JSON.stringify(cloned.body));
    const copy = cloned.body.data;
    assert.notEqual(copy.documentId, source.documentId);
    assert.notEqual(copy.odId, source.odId);
    assert.equal(copy.compositeId, `${copy.odId}-admin-clone-copy`);
    assert.deepEqual(await idsOf(copy.documentId), {
      count: 1,
      odIds: [copy.odId],
      compositeIds: [copy.compositeId],
    });
    assert.deepEqual(await idsOf(source.documentId), {
      count: 1,
      odIds: [source.odId],
      compositeIds: [source.compositeId],
    });
    assert.deepEqual(await groupKeys(copy.documentId, "uk"), [sourceKey]);
  });

  test("a product created without its hookah gets a group key once the hookah is set", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Late hookah");
    const sibling = await createHookahProduct("Late sibling", hookah);
    const draft = await products().create({
      locale: "uk",
      data: {
        name: "Late draft",
        slug: "late-draft",
        price: 1,
        numberOf: 1,
        category: hookahCategory.documentId,
        productOdId: 777777,
        product: [{ __component: "products.hookah" }],
      },
    });
    assert.equal(draft.productOdId, null);
    assert.deepEqual(await groupKeys(draft.documentId, "uk"), [null]);
    await products().update({
      documentId: draft.documentId,
      locale: "uk",
      data: { product: hookahZone(hookah) },
    });
    const [key] = await groupKeys(sibling.documentId, "uk");
    assert.ok(Number.isInteger(key));
    assert.deepEqual(await groupKeys(draft.documentId, "uk"), [key]);
  });

  test("a locale saved before its hookah is chosen drops the copied key and joins its locale group later", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Copied key hookah");
    await addLocale("api::hookah.hookah", hookah.documentId, "Copied key hookah ru");
    const ruHookah = { documentId: hookah.documentId, locale: "ru" };
    const sibling = await createHookahProduct("Copied sibling", hookah);
    await products().update({
      documentId: sibling.documentId,
      locale: "ru",
      data: {
        name: "Copied sibling ru",
        slug: "copied-sibling-ru",
        product: [{ __component: "products.hookah", hookah: ruHookah }],
      },
      status: "published",
    });
    const [ukKey] = await groupKeys(sibling.documentId, "uk");
    const [ruKey] = await groupKeys(sibling.documentId, "ru");
    assert.ok(Number.isInteger(ukKey) && Number.isInteger(ruKey));
    assert.notEqual(ukKey, ruKey);

    const variant = await createHookahProduct("Copied variant", hookah);
    assert.deepEqual(await groupKeys(variant.documentId, "uk"), [ukKey]);
    const withoutHookah = {
      name: "Copied variant ru",
      slug: "copied-variant-ru",
      productOdId: ukKey,
      product: [{ __component: "products.hookah" }],
    };
    const saved = await products().update({ documentId: variant.documentId, locale: "ru", data: withoutHookah });
    assert.equal(saved.productOdId, null);
    assert.deepEqual(await groupKeys(variant.documentId, "ru"), [null]);
    await products().update({ documentId: variant.documentId, locale: "ru", data: withoutHookah });
    assert.deepEqual(await groupKeys(variant.documentId, "ru"), [null]);

    await products().update({
      documentId: variant.documentId,
      locale: "ru",
      data: { productOdId: ukKey, product: [{ __component: "products.hookah", hookah: ruHookah }] },
    });
    assert.deepEqual(await groupKeys(variant.documentId, "ru"), [ruKey]);
    assert.deepEqual(await groupKeys(variant.documentId, "uk"), [ukKey]);
  });

  test("a draft created without a name or slug gets odId-slug once the slug is set", async () => {
    const hookah = await createEntry("api::hookah.hookah", "No slug hookah");
    const draft = await products().create({
      locale: "uk",
      data: {
        price: 1,
        numberOf: 1,
        category: hookahCategory.documentId,
        product: hookahZone(hookah),
      },
    });
    assert.equal(draft.compositeId, String(draft.odId));
    const named = await products().update({
      documentId: draft.documentId,
      locale: "uk",
      data: { name: "No slug", slug: "late-slug", compositeId: "1-stolen" },
    });
    assert.equal(named.compositeId, `${draft.odId}-late-slug`);
    await products().publish({ documentId: draft.documentId, locale: "uk" });
    await products().update({ documentId: draft.documentId, locale: "uk", data: { slug: "renamed-slug" } });
    assert.deepEqual(await idsOf(draft.documentId), {
      count: 2,
      odIds: [draft.odId],
      compositeIds: [`${draft.odId}-late-slug`],
    });
  });

  test("an existing group key is kept when the product is edited", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Kept hookah");
    const product = await createHookahProduct("Kept key", hookah);
    await strapi.db.query(PRODUCT).updateMany({
      where: { documentId: product.documentId },
      data: { productOdId: 424242 },
    });
    await products().update({ documentId: product.documentId, locale: "uk", data: { name: "Kept key edited" } });
    await products().publish({ documentId: product.documentId, locale: "uk" });
    assert.deepEqual(await groupKeys(product.documentId, "uk"), [424242]);
  });

  const placeOrder = (compositeId, quantity) => orders.createOrder([{ compositeId, quantity }]);

  const stockOf = async (documentId) => {
    const rows = await rowsOf(documentId);
    for (const row of rows) {
      assert.equal(row.stockBase, row.numberOf, `stockBase of row ${row.id}`);
    }
    return [...new Set(rows.map((row) => row.numberOf))];
  };

  test("publishing and discarding drafts keep the stock an order wrote to every row", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Stock hookah");
    await addLocale("api::hookah.hookah", hookah.documentId, "Stock hookah ru");
    const created = await createHookahProduct("Stock", hookah, "uk", { numberOf: 10 });
    const { documentId, compositeId } = created;
    await products().publish({ documentId, locale: "uk" });
    await products().update({
      documentId,
      locale: "ru",
      data: { name: "Stock ru", slug: "stock-ru", product: hookahZone(hookah) },
      status: "published",
    });
    assert.deepEqual(await stockOf(documentId), [10]);

    await placeOrder(compositeId, 3);
    assert.deepEqual(await stockOf(documentId), [7]);

    await products().publish({ documentId, locale: "*" });
    assert.deepEqual(await stockOf(documentId), [7]);
    await products().update({ documentId, locale: "uk", data: { name: "Stock renamed" } });
    await products().publish({ documentId, locale: "uk" });
    assert.deepEqual(await stockOf(documentId), [7]);
    await products().discardDraft({ documentId, locale: "*" });
    assert.deepEqual(await stockOf(documentId), [7]);
    await products().unpublish({ documentId, locale: "ru" });
    await placeOrder(compositeId, 2);
    await products().publish({ documentId, locale: "ru" });
    assert.deepEqual(await stockOf(documentId), [5]);
  });

  test("stock the owner changes in a draft reaches every row at once", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Restock hookah");
    await addLocale("api::hookah.hookah", hookah.documentId, "Restock hookah ru");
    const created = await createHookahProduct("Restock", hookah, "uk", { numberOf: 1 });
    const { documentId } = created;
    await products().publish({ documentId, locale: "uk" });
    await products().update({
      documentId,
      locale: "ru",
      data: { name: "Restock ru", slug: "restock-ru", product: hookahZone(hookah) },
      status: "published",
    });
    await products().update({ documentId, locale: "uk", data: { numberOf: 12, stockBase: 1 } });
    assert.deepEqual(await stockOf(documentId), [12]);
    assert.equal((await rowsOf(documentId)).length, 4);
    await products().publish({ documentId, locale: "uk" });
    assert.deepEqual(await stockOf(documentId), [12]);
  });

  test("a draft saved from an admin form opened before an order does not overwrite the order's stock", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Stale form hookah");
    await addLocale("api::hookah.hookah", hookah.documentId, "Stale form hookah ru");
    const created = await createHookahProduct("Stale form", hookah, "uk", { numberOf: 3 });
    const { documentId, compositeId } = created;
    await products().publish({ documentId, locale: "uk" });
    await products().update({
      documentId,
      locale: "ru",
      data: { name: "Stale form ru", slug: "stale-form-ru", product: hookahZone(hookah) },
      status: "published",
    });
    const base = `/content-manager/collection-types/${PRODUCT}`;
    const opened = await admin("GET", `${base}/${documentId}?locale=uk`);
    assert.equal(opened.status, 200, JSON.stringify(opened.body));
    const form = adminForm(strapi, PRODUCT, opened.body.data, { descriptions: "Edited in a stale form" });
    assert.equal(form.numberOf, 3);
    assert.equal(form.stockBase, 3);

    await placeOrder(compositeId, 1);
    assert.deepEqual(await stockOf(documentId), [2]);

    const saved = await admin("PUT", `${base}/${documentId}?locale=uk`, form);
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    assert.equal(saved.body.data.numberOf, 2);
    assert.equal(saved.body.data.descriptions, "Edited in a stale form");
    assert.deepEqual(await stockOf(documentId), [2]);

    const published = await admin("POST", `${base}/${documentId}/actions/publish?locale=uk`, form);
    assert.equal(published.status, 200, JSON.stringify(published.body));
    assert.deepEqual(await stockOf(documentId), [2]);
    const live = await products().findOne({ documentId, locale: "uk", status: "published" });
    assert.equal(live.descriptions, "Edited in a stale form");
    assert.equal(live.numberOf, 2);
    assert.equal((await rowsOf(documentId)).length, 4);
  });

  const LIKES_MUTATION = `mutation UpdateProductLikes($odId: Int!, $data: ProductInput!) {
    updateProductByOdId(odId: $odId, data: $data) { data { attributes { likes } } }
  }`;

  const fullAccessCall = async (path, body) => {
    const { accessKey } = await strapi.service("admin::api-token").create({
      name: `likes ${Date.now()} ${Math.random()}`,
      type: "full-access",
      lifespan: null,
    });
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${accessKey}`, "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  };

  const likeProduct = (odId, data) =>
    fullAccessCall("/graphql", { query: LIKES_MUTATION, variables: { odId, data } });

  const likeProductRest = (odId, body) => fullAccessCall(`/api/product/updateProductByOdId/${odId}`, body);

  const snapshotOf = (documentId) =>
    strapi.db.query(PRODUCT).findMany({
      select: ["id", "locale", "publishedAt", "likes", "price", "numberOf", "stockBase", "odId", "compositeId", "productOdId", "slug", "name"],
      where: { documentId },
      orderBy: { id: "asc" },
    });

  const likedProduct = async (name) => {
    const hookah = await createEntry("api::hookah.hookah", `${name} hookah`);
    await addLocale("api::hookah.hookah", hookah.documentId, `${name} hookah ru`);
    const created = await createHookahProduct(name, hookah, "uk", { likes: 3 });
    const { documentId } = created;
    await products().publish({ documentId, locale: "uk" });
    await products().update({
      documentId,
      locale: "ru",
      data: { name: `${name} ru`, slug: `${created.slug}-ru`, product: hookahZone(hookah) },
      status: "published",
    });
    const rows = await snapshotOf(documentId);
    assert.equal(rows.length, 4);
    return { ...created, rows };
  };

  const withoutLikes = (rows) => rows.map(({ likes, ...rest }) => rest);

  test("likes by odId reach every locale and status and change nothing else", async () => {
    const product = await likedProduct("Liked");

    const graphql = await likeProduct(product.odId, { likes: 7 });
    assert.equal(graphql.status, 200, JSON.stringify(graphql.body));
    assert.equal(graphql.body.errors, undefined, JSON.stringify(graphql.body.errors));
    assert.equal(graphql.body.data.updateProductByOdId.data.attributes.likes, 7);
    let rows = await snapshotOf(product.documentId);
    assert.deepEqual([...new Set(rows.map((row) => row.likes))], [7]);
    assert.deepEqual(withoutLikes(rows), withoutLikes(product.rows));

    const rest = await likeProductRest(product.odId, { data: { likes: 8 } });
    assert.equal(rest.status, 200, JSON.stringify(rest.body));
    assert.deepEqual(rest.body, { data: { ok: true } });
    rows = await snapshotOf(product.documentId);
    assert.deepEqual([...new Set(rows.map((row) => row.likes))], [8]);
    assert.deepEqual(withoutLikes(rows), withoutLikes(product.rows));
  });

  test("a likes update that carries any other field is rejected and writes nothing", async () => {
    const product = await likedProduct("Extra keys");
    const graphqlBodies = [
      { likes: 9, price: 1 },
      { likes: 9, compositeId: "anon" },
      { likes: 9, odId: 1 },
      { numberOf: 0 },
      { likes: 9, stockBase: 0 },
      { likes: 9, name: "Renamed" },
    ];
    for (const data of graphqlBodies) {
      const response = await likeProduct(product.odId, data);
      assert.ok(response.body.errors?.length, JSON.stringify(data));
      assert.equal(response.body.data?.updateProductByOdId ?? null, null);
    }
    const restBodies = [
      { data: { likes: 9, numberOf: 0 } },
      { data: { likes: 9, price: 1 } },
      { data: { likes: 9 }, odId: 1 },
      { likes: 9 },
    ];
    for (const body of restBodies) {
      const response = await likeProductRest(product.odId, body);
      assert.equal(response.status, 400, JSON.stringify(body));
    }
    assert.deepEqual(await snapshotOf(product.documentId), product.rows);
  });

  test("invalid likes values are rejected", async () => {
    const product = await likedProduct("Bad likes");
    for (const likes of [-1, 1_000_001, 1.5, null]) {
      const response = await likeProduct(product.odId, { likes });
      assert.ok(response.body.errors?.length, String(likes));
    }
    const missing = await likeProduct(product.odId, {});
    assert.ok(missing.body.errors?.length);
    for (const likes of ["5", null, 1.5, -1, 1_000_001, true]) {
      const response = await likeProductRest(product.odId, { data: { likes } });
      assert.equal(response.status, 400, JSON.stringify(likes));
    }
    const infinite = await likeProductRest(product.odId, '{"data":{"likes":1e309}}');
    assert.equal(infinite.status, 400);
    const badId = await likeProductRest("1x", { data: { likes: 1 } });
    assert.equal(badId.status, 400);
    assert.deepEqual(await snapshotOf(product.documentId), product.rows);
  });

  test("REST and GraphQL writes get the same ids", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Api hookah");
    const { accessKey } = await strapi.service("admin::api-token").create({
      name: `full access ${Date.now()}`,
      type: "full-access",
      lifespan: null,
    });
    const call = async (path, body) => {
      const response = await fetch(`${baseUrl}${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${accessKey}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: await response.json() };
    };

    const rest = await call("/api/products?locale=uk&status=published", {
      data: {
        name: "Rest product",
        slug: "rest-product",
        price: 1,
        numberOf: 1,
        compositeId: "1-rest-product",
        category: hookahCategory.documentId,
        product: hookahZone(hookah),
      },
    });
    assert.equal(rest.status, 201, JSON.stringify(rest.body));
    const restIds = await idsOf(rest.body.data.documentId);
    assert.equal(restIds.count, 2);
    assert.deepEqual(restIds.compositeIds, [`${restIds.odIds[0]}-rest-product`]);

    const graphql = await call("/graphql", {
      query: `mutation Create($data: ProductInput!) {
        createProduct(data: $data, locale: "uk", status: PUBLISHED) { data { attributes { odId compositeId } } }
      }`,
      variables: {
        data: {
          name: "Graphql product",
          slug: "graphql-product",
          price: 1,
          numberOf: 1,
          compositeId: "1-graphql-product",
          category: hookahCategory.documentId,
          product: [{ __typename: "ComponentProductsHookah", hookah: hookah.documentId }],
        },
      },
    });
    assert.equal(graphql.status, 200, JSON.stringify(graphql.body));
    assert.equal(graphql.body.errors, undefined, JSON.stringify(graphql.body.errors));
    const created = graphql.body.data.createProduct.data.attributes;
    assert.equal(created.odId, restIds.odIds[0] + 1);
    assert.equal(created.compositeId, `${created.odId}-graphql-product`);
    const [restKey] = await groupKeys(rest.body.data.documentId, "uk");
    assert.ok(Number.isInteger(restKey));
  });

  test("the admin API creates, edits, publishes and unpublishes a product without loops", async () => {
    const hookah = await createEntry("api::hookah.hookah", "Admin hookah");
    const base = "/content-manager/collection-types/api::product.product";
    const created = await admin("POST", `${base}?locale=uk`, {
      name: "Admin product",
      slug: "admin-product",
      price: 10,
      numberOf: 3,
      category: { connect: [{ documentId: hookahCategory.documentId, locale: "uk" }] },
      product: [
        {
          __component: "products.hookah",
          hookah: { connect: [{ documentId: hookah.documentId, locale: "uk" }] },
        },
      ],
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const { documentId, odId, compositeId } = created.body.data;
    assert.equal(compositeId, `${odId}-admin-product`);

    const edited = await admin("PUT", `${base}/${documentId}?locale=uk`, {
      name: "Admin product edited",
      slug: "admin-product-edited",
      odId,
      compositeId,
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.body));

    const published = await admin("POST", `${base}/${documentId}/actions/publish?locale=uk`, {});
    assert.equal(published.status, 200, JSON.stringify(published.body));
    const unpublished = await admin("POST", `${base}/${documentId}/actions/unpublish?locale=uk`, {});
    assert.equal(unpublished.status, 200, JSON.stringify(unpublished.body));
    const republished = await admin("POST", `${base}/${documentId}/actions/publish?locale=uk`, {});
    assert.equal(republished.status, 200, JSON.stringify(republished.body));

    const rows = await rowsOf(documentId);
    assert.equal(rows.length, 2);
    assert.deepEqual([...new Set(rows.map((row) => row.compositeId))], [`${odId}-admin-product`]);
    assert.equal(new Set(rows.map((row) => row.productOdId)).size, 1);
    assert.ok(rows[0].productOdId);
  });
});
