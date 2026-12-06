import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";

import { adminForm } from "./support/admin-form.mjs";
import { SKIP_REASON, adminClient, createTestImage, startStrapi } from "./support/strapi.mjs";

const PRODUCT = "api::product.product";
const CM = `/content-manager/collection-types/${PRODUCT}`;

describe("product slug on create", { skip: SKIP_REASON }, () => {
  let strapi;
  let stop;
  let baseUrl;
  let admin;
  let token;
  let image;

  const products = () => strapi.documents(PRODUCT);

  const rowsOf = (documentId) =>
    strapi.db.query(PRODUCT).findMany({
      select: ["locale", "publishedAt", "slug", "odId", "compositeId"],
      where: { documentId },
      orderBy: [{ locale: "asc" }, { publishedAt: "asc" }],
    });

  const draftFields = (name, slug) => ({
    name,
    slug,
    previewImage: image.id,
    price: 10,
    numberOf: 1,
    product: [{ __component: "products.hookah" }],
  });

  const adminCreate = async (name, slug, locale = "uk") => {
    const created = await admin("POST", `${CM}?locale=${locale}`, draftFields(name, slug));
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return created.body.data;
  };

  const contentApi = async (path, body) => {
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
    });
    return { status: response.status, body: await response.json() };
  };

  before(async () => {
    ({ strapi, stop, url: baseUrl } = await startStrapi({ name: "product_slug", listen: true }));
    admin = await adminClient(strapi, baseUrl);
    image = await createTestImage(strapi);
    token = (
      await strapi.service("admin::api-token-content-api").create({
        name: `token-${randomUUID()}`,
        description: "",
        type: "custom",
        lifespan: null,
        permissions: ["api::product.product.create"],
      })
    ).accessKey;
  });

  after(async () => {
    await stop?.();
  });

  test("an admin create with the placeholder slug gets the slug and compositeId from the name", async () => {
    const created = await adminCreate("Кальян Тест Їжак", "product");
    assert.equal(created.slug, "kalyan-test-yizhak");
    assert.equal(created.compositeId, `${created.odId}-kalyan-test-yizhak`);

    const numbered = await adminCreate("Кальян Тест Два", "product-395");
    assert.equal(numbered.slug, "kalyan-test-dva");
    assert.equal(numbered.compositeId, `${numbered.odId}-kalyan-test-dva`);
  });

  test("an empty slug from the Document Service, REST or GraphQL is filled from the name", async () => {
    const service = await products().create({ locale: "uk", data: draftFields("Service Made") });
    assert.equal(service.slug, "service-made");
    assert.equal(service.compositeId, `${service.odId}-service-made`);

    const rest = await contentApi("/api/products?locale=uk&status=draft", { data: draftFields("Rest Made", "product") });
    assert.equal(rest.status, 201, JSON.stringify(rest.body));
    assert.equal(rest.body.data.slug, "rest-made");
    assert.equal(rest.body.data.compositeId, `${rest.body.data.odId}-rest-made`);

    const graphql = await contentApi("/graphql", {
      query: `mutation { createProduct(locale: "uk", status: DRAFT, data: { name: "Graph Made", slug: "product-7", price: 1, numberOf: 1, previewImage: ${image.id}, product: [{ __typename: "ComponentProductsHookah" }] }) { slug compositeId odId } }`,
    });
    assert.equal(graphql.status, 200, JSON.stringify(graphql.body));
    const made = graphql.body.data.createProduct;
    assert.deepEqual(made, { slug: "graph-made", compositeId: `${made.odId}-graph-made`, odId: made.odId });
  });

  test("the Content Manager does not ask for compositeId and the server still fills it", async () => {
    const types = await admin("GET", "/content-manager/content-types");
    assert.equal(types.status, 200, JSON.stringify(types.body));
    const product = types.body.data.find((type) => type.uid === PRODUCT);
    assert.equal(product.attributes.compositeId.required, false);
    assert.equal(product.attributes.slug.required, true);

    const created = await adminCreate("No Composite Sent", "product");
    assert.equal(created.compositeId, `${created.odId}-no-composite-sent`);
  });

  test("a slug the client chose is kept", async () => {
    for (const slug of ["own-slug", "product-x", "products", "my-product-1"]) {
      const created = await adminCreate(`Chosen ${slug}`, slug);
      assert.equal(created.slug, slug);
      assert.equal(created.compositeId, `${created.odId}-${slug}`);
    }
  });

  test("a name that gives no slug keeps what the client sent", async () => {
    const created = await adminCreate("!!!", "product-12");
    assert.equal(created.slug, "product-12");
    assert.equal(created.compositeId, `${created.odId}-product-12`);
  });

  test("two products with the same name get unique slugs per locale", async () => {
    const first = await adminCreate("Same Name", "product");
    const second = await adminCreate("Same Name", "product");
    const third = await adminCreate("Same Name", "product-2");
    assert.deepEqual(
      [first.slug, second.slug, third.slug],
      ["same-name", "same-name-1", "same-name-2"]
    );
    assert.equal(second.compositeId, `${second.odId}-same-name-1`);

    const ru = await adminCreate("Same Name", "product", "ru");
    assert.equal(ru.slug, "same-name");
  });

  test("concurrent creates with the same name still get unique slugs", async () => {
    const created = await Promise.all(
      Array.from({ length: 5 }, () => products().create({ locale: "uk", data: draftFields("Busy Name", "product") }))
    );
    const slugs = created.map((product) => product.slug).sort();
    assert.deepEqual(slugs, ["busy-name", "busy-name-1", "busy-name-2", "busy-name-3", "busy-name-4"]);
  });

  test("a ru locale added later gets its own slug and keeps the shared compositeId", async () => {
    const created = await adminCreate("Табак Основа", "product");
    assert.equal(created.slug, "tabak-osnova");
    const { documentId, odId } = created;
    await admin("POST", `${CM}/${documentId}/actions/publish?locale=uk`, adminForm(strapi, PRODUCT, created));

    const ru = await admin("PUT", `${CM}/${documentId}?locale=ru`, draftFields("Табак Ґрейп ру", "product"));
    assert.equal(ru.status, 200, JSON.stringify(ru.body));
    assert.equal(ru.body.data.slug, "tabak-grejp-ru");

    const rows = await rowsOf(documentId);
    assert.deepEqual(
      rows.map(({ locale, slug, compositeId }) => ({ locale, slug, compositeId })),
      [
        { locale: "ru", slug: "tabak-grejp-ru", compositeId: `${odId}-tabak-osnova` },
        { locale: "uk", slug: "tabak-osnova", compositeId: `${odId}-tabak-osnova` },
        { locale: "uk", slug: "tabak-osnova", compositeId: `${odId}-tabak-osnova` },
      ]
    );
  });

  test("a ru locale added with its own slug keeps it", async () => {
    const created = await adminCreate("Own Ru Base", "own-ru-base");
    const ru = await products().update({
      documentId: created.documentId,
      locale: "ru",
      data: draftFields("Own Ru", "own-ru-slug"),
    });
    assert.equal(ru.slug, "own-ru-slug");
    assert.equal(ru.compositeId, created.compositeId);
  });

  test("saving and publishing an existing product with a placeholder slug changes neither slug nor compositeId", async () => {
    const created = await adminCreate("Legacy Name", "legacy-name");
    const { documentId, odId } = created;
    await strapi.db.query(PRODUCT).updateMany({
      where: { documentId },
      data: { slug: "product-395", compositeId: `${odId}-product-395` },
    });
    const legacy = { slug: "product-395", compositeId: `${odId}-product-395` };
    const current = (await admin("GET", `${CM}/${documentId}?locale=uk`)).body.data;

    const saved = await admin("PUT", `${CM}/${documentId}?locale=uk`, adminForm(strapi, PRODUCT, current, { price: 11 }));
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const published = await admin(
      "POST",
      `${CM}/${documentId}/actions/publish?locale=uk`,
      adminForm(strapi, PRODUCT, saved.body.data, { price: 12 })
    );
    assert.equal(published.status, 200, JSON.stringify(published.body));
    await products().update({ documentId, locale: "uk", data: { name: "Legacy Renamed", slug: "" } });

    const rows = await rowsOf(documentId);
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.compositeId, legacy.compositeId);
    }
    assert.equal(rows.find((row) => row.publishedAt !== null).slug, legacy.slug);
  });
});
