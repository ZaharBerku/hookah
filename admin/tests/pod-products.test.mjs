import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON, createTestImage, startStrapi } from "./support/strapi.mjs";

const PRODUCT = "api::product.product";
const POD = "api::pod.pod";
const DEVICE_MESSAGE = "Pod devices need battery, power and cartridge volume before publishing.";
const CARTRIDGE_MESSAGE = "Pod cartridges need resistance, volume and a compatible series before publishing.";
const DISCOUNT_MESSAGE = "Pod products cannot have a discount.";

const refusedWith = (message, path) => (error) => {
  assert.equal(error.name, "ValidationError", error.stack);
  assert.equal(error.message, message);
  assert.deepEqual(error.details.errors[0].path, path);
  return true;
};

describe("pod products on PostgreSQL", { skip: SKIP_REASON }, () => {
  let strapi, stop, url, image, token, brand;
  const categories = {};
  const types = {};

  const products = () => strapi.documents(PRODUCT);

  const rowsOf = (uid, documentId) =>
    strapi.db.query(uid).findMany({
      where: { documentId },
      orderBy: [{ locale: "asc" }, { publishedAt: "asc" }],
    });

  const publishedRows = async (documentId) =>
    (await rowsOf(PRODUCT, documentId)).filter((row) => row.publishedAt !== null);

  const createPod = (data) => strapi.documents(POD).create({ locale: "uk", status: "published", data });

  const productData = (name, { category = "pod", type = "pod-systemy", pod, ...extra } = {}) => ({
    name,
    price: 100,
    numberOf: 2,
    previewImage: image.id,
    category: categories[category],
    brand,
    type: types[type],
    product: [{ __component: "products.pod", ...(pod && { pod }) }],
    ...(pod && { currentProduct: { pod } }),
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

  const listed = async (pod) => {
    const data = await graphql(
      `query($filters: ProductFiltersInput) { products_connection(locale: "uk", filters: $filters) { nodes { documentId } } }`,
      { filters: { currentProduct: { pod } } }
    );
    return data.products_connection.nodes.map((node) => node.documentId);
  };

  before(async () => {
    ({ strapi, stop, url } = await startStrapi({
      name: "pod_products",
      seedLocalesBeforeBootstrap: true,
      listen: true,
    }));
    image = await createTestImage(strapi);
    token = await strapi.service("admin::api-token").create({ name: "Pod reader", type: "read-only", lifespan: null });
    for (const name of ["pod", "hookah"]) {
      categories[name] = (
        await strapi.documents("api::category.category").create({ status: "published", data: { name } })
      ).documentId;
    }
    for (const [slug, uk, ru, category] of [
      ["pod-systemy", "Под-системи", "Под-системы", "pod"],
      ["kartrydzhi", "Картриджі", "Картриджи", "pod"],
      ["kalyany", "Кальяни", "Кальяны", "hookah"],
    ]) {
      const documents = strapi.documents("api::type.type");
      const data = { name: uk, slug, slugType: slug, categories: [categories[category]] };
      const { documentId } = await documents.create({ locale: "uk", status: "published", data });
      await documents.update({ documentId, locale: "ru", status: "published", data: { ...data, name: ru } });
      types[slug] = documentId;
    }
    brand = (
      await strapi.documents("api::brand.brand").create({
        status: "published",
        data: { name: "Elf Bar", slug: "elf-bar" },
      })
    ).documentId;
  });

  after(async () => {
    await stop?.();
  });

  test("battery and power ranges follow the numbers", async () => {
    const { documentId } = await createPod({ name: "Range pod", batteryMah: 1000, powerW: 30, cartridgeMl: 3 });
    const rows = await rowsOf(POD, documentId);
    assert.ok(rows.length > 0);
    for (const row of rows) {
      assert.equal(row.battery, "from1000to1499");
      assert.equal(row.power, "from21to40");
    }
  });

  test("publishing a pod device needs battery, power and volume", async () => {
    const bare = await createPod({ name: "Bare pod", batteryMah: 500, cartridgeMl: 2 });
    const draft = await createProduct("Bare pod product", { pod: bare.documentId });
    await assert.rejects(
      products().publish({ documentId: draft.documentId, locale: "uk" }),
      refusedWith(DEVICE_MESSAGE, ["currentProduct"])
    );
    assert.deepEqual(await publishedRows(draft.documentId), []);

    await strapi.documents(POD).update({
      documentId: bare.documentId,
      locale: "uk",
      status: "published",
      data: { powerW: 12 },
    });
    await products().publish({ documentId: draft.documentId, locale: "uk" });
    assert.equal((await publishedRows(draft.documentId)).length, 1);
  });

  test("publishing a pod cartridge needs resistance, volume and a series", async () => {
    const bare = await createPod({ name: "Bare cartridge", resistanceOhm: 1.2, cartridgeMl: 3 });
    const draft = await createProduct("Bare cartridge product", { type: "kartrydzhi", pod: bare.documentId });
    await assert.rejects(
      products().publish({ documentId: draft.documentId, locale: "uk" }),
      refusedWith(CARTRIDGE_MESSAGE, ["currentProduct"])
    );
    assert.deepEqual(await publishedRows(draft.documentId), []);

    await strapi.documents(POD).update({
      documentId: bare.documentId,
      locale: "uk",
      status: "published",
      data: { compatibleSeries: "elfx" },
    });
    await products().publish({ documentId: draft.documentId, locale: "uk" });
    assert.equal((await publishedRows(draft.documentId)).length, 1);
  });

  test("a pod product cannot carry a discount", async () => {
    const full = await createPod({ name: "Discount pod", batteryMah: 800, powerW: 15, cartridgeMl: 2 });
    const discounted = { pod: full.documentId, discount: "10" };

    await assert.rejects(
      createProduct("Discounted pod", discounted, "published"),
      refusedWith(DISCOUNT_MESSAGE, ["discount"])
    );
    assert.equal(await strapi.db.query(PRODUCT).count({ where: { name: "Discounted pod" } }), 0);

    const draft = await createProduct("Later discounted pod", { pod: full.documentId });
    await products().update({ documentId: draft.documentId, locale: "uk", data: { discount: "10" } });
    await assert.rejects(
      products().publish({ documentId: draft.documentId, locale: "uk" }),
      refusedWith(DISCOUNT_MESSAGE, ["discount"])
    );
    assert.deepEqual(await publishedRows(draft.documentId), []);

    const hookah = await createProduct(
      "Discounted hookah",
      { category: "hookah", type: "kalyany", discount: "10" },
      "published"
    );
    assert.equal((await publishedRows(hookah.documentId)).length, 1);
  });

  test("products filter by the pod fields", async () => {
    const device = await createPod({
      name: "Filter pod",
      batteryMah: 1000,
      powerW: 30,
      cartridgeMl: 3,
      screen: true,
    });
    const cartridge = await createPod({
      name: "Filter cartridge",
      resistanceOhm: 0.8,
      cartridgeMl: 3,
      compatibleSeries: "elfx",
    });
    const deviceProduct = await createProduct("Filter pod product", { pod: device.documentId }, "published");
    const cartridgeProduct = await createProduct(
      "Filter cartridge product",
      { type: "kartrydzhi", pod: cartridge.documentId },
      "published"
    );
    assert.deepEqual(await listed({ battery: { eq: "from1000to1499" } }), [deviceProduct.documentId]);
    assert.deepEqual(await listed({ resistanceOhm: { eq: 0.8 } }), [cartridgeProduct.documentId]);
  });

  test("facet counts work for boolean and decimal fields", async () => {
    const data = await graphql(
      `query($locale: I18NLocaleCode!, $filters: ProductFiltersInput!, $groups: [ProductFacetGroupInput!]!) {
        productFacets(locale: $locale, filters: $filters, groups: $groups) { total groups { field counts { value count } } }
      }`,
      {
        locale: "uk",
        filters: { category: { name: { eq: "pod" } } },
        groups: [
          { field: "currentProduct.pod.screen.in", values: [true] },
          { field: "currentProduct.pod.resistanceOhm.in", values: [0.6, 0.8] },
        ],
      }
    );
    const counts = data.productFacets.groups.map(({ counts }) =>
      Object.fromEntries(counts.map(({ value, count }) => [value, count]))
    );
    assert.equal(counts[0].true, 1);
    assert.deepEqual(counts[1], { 0.8: 1, 0.6: 0 });
  });

  test("products of one pod share a group key per locale", async () => {
    const shared = await createPod({ name: "Shared pod", batteryMah: 600, powerW: 10, cartridgeMl: 2 });
    const first = await createProduct("Pod variant one", { pod: shared.documentId });
    const second = await createProduct("Pod variant two", { pod: shared.documentId });
    assert.ok(first.productOdId);
    assert.equal(second.productOdId, first.productOdId);

    await strapi.documents(POD).update({
      documentId: shared.documentId,
      locale: "ru",
      status: "published",
      data: { name: "Shared pod ru" },
    });
    const translations = [];
    for (const [index, product] of [first, second].entries()) {
      translations.push(
        await products().update({
          documentId: product.documentId,
          locale: "ru",
          data: productData(`Pod variant ru ${index}`, { pod: shared.documentId, slug: `pod-variant-ru-${index}` }),
        })
      );
    }
    assert.ok(translations[0].productOdId);
    assert.equal(translations[1].productOdId, translations[0].productOdId);
  });
});
