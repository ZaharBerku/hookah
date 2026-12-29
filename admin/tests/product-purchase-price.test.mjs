import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { createOrderFixtures } from "./order-fixtures.mjs";
import { SKIP_REASON, adminClient, startStrapi } from "./support/strapi.mjs";

const PRODUCT = "api::product.product";
const PURCHASE_PRICE = 230;

describe("purchase price stays inside the admin", { skip: SKIP_REASON }, () => {
  let app, admin, product;
  const clients = { public: null };

  before(async () => {
    app = await startStrapi({
      name: "product_purchase_price",
      listen: true,
      seedLocalesBeforeBootstrap: true,
      env: { REQUEST_GATE_MODE: "off" },
    });
    const { strapi } = app;
    product = await createOrderFixtures(strapi).createProduct({ name: "Secret cost", ruName: "Секрет", price: 350 });
    await strapi.documents(PRODUCT).update({
      documentId: product.documentId,
      locale: "uk",
      status: "published",
      data: { purchasePrice: PURCHASE_PRICE },
    });
    const role = await strapi.db.query("plugin::users-permissions.role").findOne({ where: { type: "public" } });
    for (const action of ["api::product.product.find", "api::product.product.findOne"]) {
      await strapi.db.query("plugin::users-permissions.permission").create({ data: { action, role: role.id } });
    }
    clients.token = (
      await strapi.service("admin::api-token-content-api").create({ name: "Storefront", type: "read-only", lifespan: null })
    ).accessKey;
    admin = await adminClient(strapi, app.url);
  });
  after(() => app?.stop());

  const headers = (key) => (key ? { authorization: `Bearer ${key}` } : {});
  const rest = async (path, key) => {
    const response = await fetch(app.url + path, { headers: headers(key) });
    return { status: response.status, text: await response.text() };
  };
  const graphql = async (query, key) => {
    const response = await fetch(`${app.url}/graphql`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers(key) },
      body: JSON.stringify({ query }),
    });
    return response.json();
  };

  const readable = (id) => [
    "/api/products?locale=uk",
    `/api/products/${id}?locale=uk`,
    "/api/products?locale=uk&populate=*",
  ];
  const refused = (id) => [
    "/api/products?fields[0]=purchasePrice",
    `/api/products/${id}?fields[0]=purchasePrice`,
    "/api/products?filters[purchasePrice][$gt]=0",
    "/api/products?filters[$or][0][purchasePrice][$lt]=1000000",
    "/api/products?sort=purchasePrice",
    "/api/products?sort=purchasePrice:desc",
  ];
  const queries = [
    `{ products(locale: "uk") { data { id attributes { name purchasePrice } } } }`,
    `{ products_connection(locale: "uk", filters: { purchasePrice: { gt: 0 } }) { meta { pagination { total } } } }`,
    `{ products_connection(locale: "uk", filters: { or: [{ purchasePrice: { lt: 1000000 } }] }) { meta { pagination { total } } } }`,
    `{ products(locale: "uk", sort: "purchasePrice:asc") { data { id } } }`,
    `{ productFacets(locale: "uk", filters: {}, groups: [{ field: "purchasePrice.gt", values: [0] }]) { total } }`,
    `{ productFacets(locale: "uk", filters: { purchasePrice: { gt: 0 } }, groups: []) { total } }`,
  ];

  for (const who of ["public", "token"]) {
    test(`${who}: REST reads return the product without its purchase price`, async () => {
      for (const path of readable(product.documentId)) {
        const { status, text } = await rest(path, clients[who]);
        assert.equal(status, 200, `${path}: ${text}`);
        assert.ok(text.includes(product.documentId), path);
        assert.ok(!/purchase/i.test(text), `${path}: ${text}`);
      }
    });

    test(`${who}: REST fields, filters and sort on the purchase price are refused`, async () => {
      for (const path of refused(product.documentId)) {
        const { status, text } = await rest(path, clients[who]);
        assert.equal(status, 400, `${path}: ${text}`);
      }
    });

    test(`${who}: GraphQL cannot select, filter, sort or facet by the purchase price`, async () => {
      for (const query of queries) {
        const body = await graphql(query, clients[who]);
        assert.ok(body.errors?.length, `${query}: ${JSON.stringify(body)}`);
        assert.ok(!JSON.stringify(body.data ?? null).includes(String(PURCHASE_PRICE)), query);
      }
      const { data } = await graphql(`{ __type(name: "Product") { fields { name } } }`, clients[who]);
      if (data?.__type) assert.ok(!data.__type.fields.some(({ name }) => name === "purchasePrice"));
    });
  }

  test("the Content Manager returns the purchase price to an admin", async () => {
    const { status, body } = await admin("GET", `/content-manager/collection-types/${PRODUCT}/${product.documentId}?locale=uk`);
    assert.equal(status, 200);
    assert.equal(Number(body.data.purchasePrice), PURCHASE_PRICE);
  });
});
