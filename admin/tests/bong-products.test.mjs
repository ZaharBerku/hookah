import assert from "node:assert/strict";
import { createServer } from "node:http";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON, createTestImage, startStrapi } from "./support/strapi.mjs";

const PRODUCT = "api::product.product";
const BONG = "api::bong.bong";
const MESSAGE = "Bongs need a published bong entry with a material and a height in cm before publishing.";

const refused = (error) => {
  assert.equal(error.name, "ValidationError", error.stack);
  assert.equal(error.message, MESSAGE);
  assert.deepEqual(error.details.errors[0].path, ["currentProduct"]);
  return true;
};

describe("bong products on PostgreSQL", { skip: SKIP_REASON }, () => {
  let strapi, stop, url, image, token, category, brand, glassBong, glassProduct, sink;
  let refreshes = 0;
  const types = {};

  const expectRefresh = async (count, operation) => {
    await strapi.db.settleTransactionHooks();
    const previous = refreshes;
    const result = await operation();
    await strapi.db.settleTransactionHooks();
    assert.equal(refreshes - previous, count);
    return result;
  };

  const products = () => strapi.documents(PRODUCT);

  const rowsOf = (uid, documentId) =>
    strapi.db.query(uid).findMany({
      where: { documentId },
      orderBy: [{ locale: "asc" }, { publishedAt: "asc" }],
    });

  const publishedRows = async (documentId) =>
    (await rowsOf(PRODUCT, documentId)).filter((row) => row.publishedAt !== null);

  const heightsOf = async (documentId) =>
    (await rowsOf(BONG, documentId)).map((row) => [row.locale, row.heightCm, row.height]);

  const createBong = (data) => strapi.documents(BONG).create({ locale: "uk", status: "published", data });

  const updateBong = (documentId, data, locale = "uk") =>
    strapi.documents(BONG).update({ documentId, locale, status: "published", data });

  const productData = (name, { type = "bonhy", bong, ...extra } = {}) => ({
    name,
    price: 100,
    numberOf: 2,
    previewImage: image.id,
    category,
    brand,
    type: types[type],
    product: [{ __component: "products.bong", ...(bong && { bong }) }],
    ...(bong && { currentProduct: { bong } }),
    ...extra,
  });

  const createProduct = (name, options, status) =>
    products().create({ locale: "uk", ...(status && { status }), data: productData(name, options) });

  const graphql = async (query, variables) => {
    const response = await fetch(url + "/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", authorization: "Bearer " + token.accessKey },
      body: JSON.stringify({ query, variables }),
    });
    const result = await response.json();
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    return result.data;
  };

  const listed = async (bong) => {
    const data = await graphql(
      `query($filters: ProductFiltersInput) { products_connection(locale: "uk", filters: $filters) { nodes { documentId } } }`,
      { filters: { currentProduct: { bong } } }
    );
    return data.products_connection.nodes.map((node) => node.documentId);
  };

  before(async () => {
    sink = createServer((_request, response) => {
      refreshes++;
      response.writeHead(200).end("{}");
    });
    await new Promise((resolve) => sink.listen(0, "127.0.0.1", resolve));
    ({ strapi, stop, url } = await startStrapi({
      name: "bong_products",
      seedLocalesBeforeBootstrap: true,
      listen: true,
      env: {
        STOREFRONT_REVALIDATE_URL: `http://127.0.0.1:${sink.address().port}`,
        STOREFRONT_REVALIDATE_SECRET: "fixture",
      },
    }));
    image = await createTestImage(strapi);
    token = await strapi.service("admin::api-token").create({ name: "Bong reader", type: "read-only", lifespan: null });
    category = (
      await strapi.documents("api::category.category").create({ status: "published", data: { name: "bong" } })
    ).documentId;
    for (const [slug, uk, ru] of [
      ["bonhy", "Бонги", "Бонги"],
      ["hryndery", "Гриндери", "Гриндеры"],
    ]) {
      const documents = strapi.documents("api::type.type");
      const data = { name: uk, slug, slugType: slug, categories: [category] };
      const { documentId } = await documents.create({ locale: "uk", status: "published", data });
      await documents.update({ documentId, locale: "ru", status: "published", data: { ...data, name: ru } });
      types[slug] = documentId;
    }
    brand = (
      await strapi.documents("api::brand.brand").create({
        status: "published",
        data: { name: "Storm Hookah", slug: "storm-hookah" },
      })
    ).documentId;
  });

  after(async () => {
    await stop?.();
    await new Promise((resolve) => sink.close(resolve));
  });

  test("the height range follows the centimetres and cannot be set by hand", async () => {
    const { documentId } = await createBong({ name: "Range bong", heightCm: 25, material: "glass" });
    assert.deepEqual(await heightsOf(documentId), [
      ["uk", 25, "from21to35"],
      ["uk", 25, "from21to35"],
    ]);

    await updateBong(documentId, { heightCm: 18 });
    await updateBong(documentId, { height: "from36" });
    assert.deepEqual(await heightsOf(documentId), [
      ["uk", 18, "to20"],
      ["uk", 18, "to20"],
    ]);

    await updateBong(documentId, { name: "Range bong ru" }, "ru");
    assert.deepEqual(await heightsOf(documentId), [
      ["ru", 18, "to20"],
      ["ru", 18, "to20"],
      ["uk", 18, "to20"],
      ["uk", 18, "to20"],
    ]);

    await updateBong(documentId, { heightCm: 40 }, "ru");
    const rows = await heightsOf(documentId);
    assert.deepEqual(rows.slice(0, 2), [
      ["ru", 40, "from36"],
      ["ru", 40, "from36"],
    ]);
    for (const [locale, heightCm, height] of rows) {
      assert.equal(height, heightCm === 40 ? "from36" : "to20", `${locale} ${heightCm}`);
    }
  });

  test("publishing a bong of type bonhy needs a material and a height", async () => {
    const bare = await createBong({ name: "Bare bong", heightCm: 18 });
    const draft = await createProduct("Bare material product", { bong: bare.documentId });
    await assert.rejects(products().publish({ documentId: draft.documentId, locale: "uk" }), refused);
    assert.deepEqual(await publishedRows(draft.documentId), []);

    const unlinked = await createProduct("Unlinked product");
    await assert.rejects(products().publish({ documentId: unlinked.documentId, locale: "uk" }), refused);
    assert.deepEqual(await publishedRows(unlinked.documentId), []);

    const plain = await createBong({ name: "Plain bong" });
    const grinder = await createProduct("Grinder product", { type: "hryndery", bong: plain.documentId });
    await products().publish({ documentId: grinder.documentId, locale: "uk" });
    assert.equal((await publishedRows(grinder.documentId)).length, 1);

    await updateBong(bare.documentId, { material: "glass", heightCm: 18 });
    await products().publish({ documentId: draft.documentId, locale: "uk" });
    assert.equal((await publishedRows(draft.documentId)).length, 1);
    glassBong = bare.documentId;
    glassProduct = draft.documentId;
  });

  test("creating or updating straight to published with an incomplete bong leaves nothing behind", async () => {
    const heightless = await createBong({ name: "Heightless bong", material: "metal" });
    await assert.rejects(
      createProduct("Heightless product", { bong: heightless.documentId }, "published"),
      refused
    );
    assert.equal(await strapi.db.query(PRODUCT).count({ where: { name: "Heightless product" } }), 0);

    const draft = await createProduct("Kept draft", { bong: heightless.documentId });
    await assert.rejects(
      products().update({
        documentId: draft.documentId,
        locale: "uk",
        status: "published",
        data: { price: 999 },
      }),
      refused
    );
    assert.deepEqual(
      (await rowsOf(PRODUCT, draft.documentId)).map((row) => [Number(row.price), row.publishedAt]),
      [[100, null]]
    );
  });

  test("centimetres written as a string of digits get their range", async () => {
    const { documentId } = await createBong({ name: "Text height bong", material: "wood", heightCm: "25" });
    assert.deepEqual(await heightsOf(documentId), [
      ["uk", 25, "from21to35"],
      ["uk", 25, "from21to35"],
    ]);

    await updateBong(documentId, { heightCm: "40" });
    assert.deepEqual(await heightsOf(documentId), [
      ["uk", 40, "from36"],
      ["uk", 40, "from36"],
    ]);
  });

  test("a bong without a height range does not pass the publish check", async () => {
    const { documentId } = await createBong({ name: "Rangeless bong", material: "wood" });
    assert.deepEqual(await heightsOf(documentId), [
      ["uk", null, null],
      ["uk", null, null],
    ]);

    const draft = await createProduct("Rangeless product", { bong: documentId });
    await assert.rejects(products().publish({ documentId: draft.documentId, locale: "uk" }), refused);
    assert.deepEqual(await publishedRows(draft.documentId), []);
  });

  test("a bong that exists only as a draft does not pass the publish check", async () => {
    const { documentId } = await strapi
      .documents(BONG)
      .create({ locale: "uk", data: { name: "Draft only bong", material: "glass", heightCm: 25 } });

    const draft = await createProduct("Draft bong product", { bong: documentId });
    await assert.rejects(products().publish({ documentId: draft.documentId, locale: "uk" }), refused);
    assert.deepEqual(await publishedRows(draft.documentId), []);
  });

  test("products filter by the bong fields", async () => {
    assert.deepEqual(await listed({ material: { eq: "glass" } }), [glassProduct]);
    assert.deepEqual(await listed({ height: { eq: "to20" } }), [glassProduct]);
    assert.deepEqual(await listed({ percolator: { eq: true } }), []);
  });

  test("facet counts follow the bong material", async () => {
    const data = await graphql(
      `query($locale: I18NLocaleCode!, $filters: ProductFiltersInput!, $groups: [ProductFacetGroupInput!]!) {
        productFacets(locale: $locale, filters: $filters, groups: $groups) { total groups { field counts { value count } } }
      }`,
      {
        locale: "uk",
        filters: { category: { name: { eq: "bong" } }, type: { slugType: { eq: "bonhy" } } },
        groups: [{ field: "currentProduct.bong.material.in", values: ["glass", "acrylic"] }],
      }
    );
    assert.equal(data.productFacets.total, 1);
    assert.deepEqual(data.productFacets.groups[0].counts, [
      { value: "glass", count: 1 },
      { value: "acrylic", count: 0 },
    ]);
  });

  test("products of one bong share a group key per locale", async () => {
    const first = await createProduct("Variant one", { bong: glassBong });
    const second = await createProduct("Variant two", { bong: glassBong });
    assert.ok(first.productOdId);
    assert.equal(second.productOdId, first.productOdId);

    await updateBong(glassBong, { name: "Bare bong ru" }, "ru");
    const translations = [];
    for (const [index, product] of [first, second].entries()) {
      translations.push(
        await products().update({
          documentId: product.documentId,
          locale: "ru",
          data: productData(`Variant ru ${index}`, { bong: glassBong, slug: `variant-ru-${index}` }),
        })
      );
    }
    assert.ok(translations[0].productOdId);
    assert.equal(translations[1].productOdId, translations[0].productOdId);
    assert.notEqual(translations[0].productOdId, first.productOdId);
  });

  test("publishing a bong refreshes the storefront and draft edits leave it alone", async () => {
    const documents = strapi.documents(BONG);
    const data = { name: "Refresh bong", material: "ceramics", heightCm: 25 };
    const { documentId } = await expectRefresh(0, () => documents.create({ locale: "uk", data }));
    const ref = { documentId, locale: "uk" };
    await expectRefresh(1, () => documents.publish(ref));
    const product = await createProduct("Refresh product", { bong: documentId }, "published");

    await expectRefresh(0, () => documents.update({ ...ref, data: { material: "silicone" } }));
    await expectRefresh(0, () =>
      assert.rejects(
        strapi.db.transaction(async () => {
          await documents.publish(ref);
          throw Error("undo bong publication");
        }),
        /undo bong publication/
      )
    );
    assert.deepEqual(await listed({ material: { eq: "ceramics" } }), [product.documentId]);
    await expectRefresh(1, () => documents.publish(ref));
    assert.deepEqual(await listed({ material: { eq: "silicone" } }), [product.documentId]);

    await expectRefresh(1, () => updateBong(documentId, { percolator: true }));
    assert.deepEqual(await listed({ percolator: { eq: true } }), [product.documentId]);

    await expectRefresh(1, () => documents.unpublish(ref));
    await expectRefresh(0, () => documents.delete(ref));

    const live = await expectRefresh(1, () => createBong(data));
    await expectRefresh(1, () => documents.delete({ documentId: live.documentId, locale: "uk" }));
  });
});
