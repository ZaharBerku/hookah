import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";

import { adminForm } from "./support/admin-form.mjs";
import { SKIP_REASON, adminClient, createTestImage, startStrapi } from "./support/strapi.mjs";

const PRODUCT = "api::product.product";
const CM = `/content-manager/collection-types/${PRODUCT}`;

describe("product preview image on Strapi 5", { skip: SKIP_REASON }, () => {
  let strapi;
  let stop;
  let baseUrl;
  let admin;
  let token;

  const products = () => strapi.documents(PRODUCT);

  const fields = (name, extra = {}) => ({
    name,
    slug: name.toLowerCase().replace(/\s+/g, "-"),
    price: 10,
    numberOf: 2,
    product: [{ __component: "products.hookah" }],
    ...extra,
  });

  const rowsOf = (documentId) =>
    strapi.db.query(PRODUCT).findMany({
      select: ["locale", "publishedAt", "price"],
      where: { documentId },
      populate: { previewImage: { select: ["id"] }, gallery: { select: ["id"] } },
      orderBy: [{ locale: "asc" }, { publishedAt: "asc" }],
    });

  const graphql = async (query) => {
    const response = await fetch(`${baseUrl}/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ query }),
    });
    return { status: response.status, body: await response.json() };
  };

  const publishedProduct = async (name, extra = {}) => {
    const created = await products().create({ locale: "uk", data: fields(name, extra), status: "published" });
    return created;
  };

  before(async () => {
    ({ strapi, stop, url: baseUrl } = await startStrapi({ name: "product_preview", listen: true }));
    admin = await adminClient(strapi, baseUrl);
    token = (
      await strapi.service("admin::api-token-content-api").create({
        name: `token-${randomUUID()}`,
        description: "",
        type: "custom",
        lifespan: null,
        permissions: ["api::product.product.find", "api::product.product.findOne"],
      })
    ).accessKey;
  });

  after(async () => {
    await stop?.();
  });

  test("a draft can be saved without a preview but not published", async () => {
    const created = await admin("POST", `${CM}?locale=uk`, fields("Draft without preview"));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const { documentId } = created.body.data;

    const published = await admin(
      "POST",
      `${CM}/${documentId}/actions/publish?locale=uk`,
      adminForm(strapi, PRODUCT, created.body.data)
    );
    assert.equal(published.status, 400, JSON.stringify(published.body));
    assert.equal(published.body.error.name, "ValidationError");
    assert.deepEqual(published.body.error.details.errors[0].path, ["previewImage"]);
    assert.equal((await rowsOf(documentId)).length, 1);

    const image = await createTestImage(strapi);
    const withImage = await admin(
      "POST",
      `${CM}/${documentId}/actions/publish?locale=uk`,
      adminForm(strapi, PRODUCT, created.body.data, { previewImage: image.id })
    );
    assert.equal(withImage.status, 200, JSON.stringify(withImage.body));
    assert.equal((await rowsOf(documentId)).length, 2);
  });

  test("creating or updating straight to published without a preview is refused and leaves nothing behind", async () => {
    await assert.rejects(publishedProduct("Published without preview"), { name: "ValidationError" });
    const leftovers = await strapi.db.query(PRODUCT).count({ where: { name: "Published without preview" } });
    assert.equal(leftovers, 0);

    const image = await createTestImage(strapi);
    const product = await publishedProduct("Published with preview", { previewImage: image.id });
    await assert.rejects(
      products().update({
        documentId: product.documentId,
        locale: "uk",
        data: { price: 99, previewImage: null },
        status: "published",
      }),
      { name: "ValidationError" }
    );
    const rows = await rowsOf(product.documentId);
    assert.deepEqual(
      rows.map((row) => [Number(row.price), row.previewImage?.id]),
      [
        [10, image.id],
        [10, image.id],
      ]
    );
  });

  test("deleting a published product's preview and gallery files in the Media Library keeps the storefront queries working", async () => {
    const preview = await createTestImage(strapi, "preview.png");
    const galleryKept = await createTestImage(strapi, "kept.png");
    const galleryGone = await createTestImage(strapi, "gone.png");
    const product = await publishedProduct("Lost preview", {
      previewImage: preview.id,
      gallery: [galleryKept.id, galleryGone.id],
    });
    const { documentId, odId } = product;

    for (const file of [preview, galleryGone]) {
      const removed = await admin("DELETE", `/upload/files/${file.id}`);
      assert.equal(removed.status, 200, JSON.stringify(removed.body));
    }
    const rows = await rowsOf(documentId);
    assert.ok(rows.every((row) => row.previewImage === null));
    assert.ok(rows.every((row) => row.gallery.map((file) => file.id).join() === String(galleryKept.id)));

    const list = await graphql(
      `{ products(locale: "uk", filters: { odId: { eq: ${odId} } }) { name previewImage { url } gallery { url } } }`
    );
    assert.equal(list.status, 200, JSON.stringify(list.body));
    assert.equal(list.body.errors, undefined, JSON.stringify(list.body.errors));
    assert.deepEqual(list.body.data.products, [
      { name: "Lost preview", previewImage: null, gallery: [{ url: "/uploads/kept.png" }] },
    ]);
    const connection = await graphql(
      `{ products_connection(locale: "uk", filters: { compositeId: { eq: "${product.compositeId}" } }) { nodes { previewImage { url } } } }`
    );
    assert.equal(connection.body.errors, undefined, JSON.stringify(connection.body.errors));
    assert.deepEqual(connection.body.data.products_connection.nodes, [{ previewImage: null }]);

    const current = (await admin("GET", `${CM}/${documentId}?locale=uk`)).body.data;
    const saved = await admin("PUT", `${CM}/${documentId}?locale=uk`, adminForm(strapi, PRODUCT, current, { price: 15 }));
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const refused = await admin(
      "POST",
      `${CM}/${documentId}/actions/publish?locale=uk`,
      adminForm(strapi, PRODUCT, current, { price: 15 })
    );
    assert.equal(refused.status, 400, JSON.stringify(refused.body));
    assert.deepEqual(refused.body.error.details.errors[0].path, ["previewImage"]);

    const replacement = await createTestImage(strapi, "new.png");
    const republished = await admin(
      "POST",
      `${CM}/${documentId}/actions/publish?locale=uk`,
      adminForm(strapi, PRODUCT, current, { price: 15, previewImage: replacement.id })
    );
    assert.equal(republished.status, 200, JSON.stringify(republished.body));
    const live = await rowsOf(documentId);
    assert.ok(live.every((row) => row.previewImage?.id === replacement.id && Number(row.price) === 15));
  });
});
