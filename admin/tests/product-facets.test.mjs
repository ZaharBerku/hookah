import { createRequire } from "node:module";
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { SKIP_REASON, adminClient, createTestImage, startStrapi } from "./support/strapi.mjs";

const require = createRequire(import.meta.url);
const { facetFilter, withoutPath } = require("../src/facets/paths.js");

const PRODUCT = "api::product.product";

test("withoutPath drops one leaf and prunes emptied objects", () => {
  const filters = { brand: { slug: { in: ["a"], eq: "x" } }, price: { between: [1, 2] } };
  assert.deepEqual(withoutPath(filters, "brand.slug.in"), { brand: { slug: { eq: "x" } }, price: { between: [1, 2] } });
  assert.deepEqual(filters.brand.slug.in, ["a"], "the input is not changed");
  assert.deepEqual(withoutPath({ brand: { slug: { in: ["a"] } } }, "brand.slug.in"), {});
  assert.deepEqual(withoutPath({ numberOf: { gt: 0 } }, "brand.slug.in"), { numberOf: { gt: 0 } });
});

describe("product facets on PostgreSQL", { skip: SKIP_REASON }, () => {
  let strapi, stop, url, admin, image, token;
  const categories = {};
  const types = {};
  const brands = {};
  const products = () => strapi.documents(PRODUCT);

  const routeData = ({ category, type, brand }) => ({
    category: categories[category],
    brand: brands[brand],
    ...(type && { type: types[type] }),
    product: [{ __component: "products." + category }],
  });
  const createProduct = (name, route, data = {}, status = "published") =>
    products().create({
      status,
      locale: "uk",
      data: { name, price: 100, previewImage: image.id, ...routeData(route), ...data },
    });
  const translate = (product, route) =>
    products().update({
      documentId: product.documentId,
      locale: "ru",
      status: "published",
      data: { name: product.name + " RU", slug: product.slug + "-ru", ...routeData(route) },
    });

  const graphql = async (query, variables, key = token.accessKey) => {
    const response = await fetch(url + "/graphql", {
      method: "POST",
      headers: { "content-type": "application/json", ...(key && { authorization: "Bearer " + key }) },
      body: JSON.stringify({ query, variables }),
    });
    return response.json();
  };
  const FACETS = `query($locale: I18NLocaleCode!, $filters: ProductFiltersInput!, $groups: [ProductFacetGroupInput!]!) {
    productFacets(locale: $locale, filters: $filters, groups: $groups) { total groups { field counts { value count } } }
  }`;
  const facets = async (variables, key) => {
    const result = await graphql(FACETS, variables, key);
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    const { total, groups } = result.data.productFacets;
    return {
      total,
      groups: Object.fromEntries(
        groups.map(({ field, counts }) => [field, Object.fromEntries(counts.map(({ value, count }) => [value, count]))])
      ),
    };
  };
  const listTotal = async (locale, filters) => {
    const result = await graphql(
      `query($locale: I18NLocaleCode!, $filters: ProductFiltersInput) {
        products: products_connection(locale: $locale, filters: $filters, pagination: { limit: 1 }) {
          meta { pagination { total } }
        }
      }`,
      { locale, filters }
    );
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    return result.data.products.meta.pagination.total;
  };

  const accessoryA = { category: { name: { eq: "accessory" } }, brand: { slug: { in: ["a"] } } };
  const groups = [
    { field: "brand.slug.in", values: ["a", "b"] },
    { field: "type.slugType.in", values: ["kolbi", "chasha"] },
    { field: "numberOf.gt", values: [0] },
    { field: "discount.gt", values: [0] },
  ];

  before(async () => {
    ({ strapi, stop, url } = await startStrapi({ name: "product_facets", seedLocalesBeforeBootstrap: true, listen: true }));
    admin = await adminClient(strapi, url);
    image = await createTestImage(strapi);
    token = await strapi.service("admin::api-token").create({ name: "Facet reader", type: "read-only", lifespan: null });
    for (const name of ["accessory", "coal"]) {
      categories[name] = (
        await strapi.documents("api::category.category").create({ status: "published", data: { name } })
      ).documentId;
    }
    for (const slug of ["a", "b"]) {
      brands[slug] = (
        await strapi.documents("api::brand.brand").create({ status: "published", data: { name: "Brand " + slug, slug } })
      ).documentId;
    }
    for (const slug of ["kolbi", "chasha"]) {
      const documents = strapi.documents("api::type.type");
      const data = { name: slug, slug, slugType: slug };
      const { documentId } = await documents.create({ locale: "uk", status: "published", data });
      await documents.update({ documentId, locale: "ru", status: "published", data });
      types[slug] = documentId;
    }
    const kolbiA = { category: "accessory", type: "kolbi", brand: "a" };
    const kolbiB = { category: "accessory", type: "kolbi", brand: "b" };
    const chashaA = { category: "accessory", type: "chasha", brand: "a" };
    const coalA = { category: "coal", brand: "a" };
    const p1 = await createProduct("Колба P1", kolbiA, { numberOf: 3, discount: 0 });
    const p2 = await createProduct("Колба P2", kolbiB, { numberOf: 0, discount: 10 });
    await createProduct("Чаша P3", chashaA, { numberOf: 2, discount: 15 });
    await createProduct("Колба P4", kolbiA, { numberOf: 4 }, "draft");
    const p5 = await createProduct("Вугілля P5", coalA, { numberOf: 5 });
    await translate(p1, kolbiA);
    await translate(p2, kolbiB);
    await translate(p5, coalA);
  });
  after(async () => {
    await stop?.();
  });

  test("counts are faceted", async () => {
    assert.deepEqual(await facets({ locale: "uk", filters: accessoryA, groups }), {
      total: 2,
      groups: {
        "brand.slug.in": { a: 2, b: 1 },
        "type.slugType.in": { kolbi: 1, chasha: 1 },
        "numberOf.gt": { 0: 2 },
        "discount.gt": { 0: 1 },
      },
    });
  });

  test("counts only published products of the locale", async () => {
    const { total, groups: counts } = await facets({ locale: "ru", filters: accessoryA, groups });
    assert.equal(total, 1);
    assert.equal(counts["brand.slug.in"].a, 1);
  });

  test("counts agree with the product list", async () => {
    const { groups: counts } = await facets({ locale: "uk", filters: accessoryA, groups });
    const brandB = { category: { name: { eq: "accessory" } }, brand: { slug: { in: ["b"] } } };
    assert.equal(await listTotal("uk", brandB), counts["brand.slug.in"].b);
    assert.equal(counts["brand.slug.in"].b, 1);
    assert.equal(await listTotal("uk", accessoryA), 2);
  });

  test("type page scope counts brands of that type", async () => {
    const filters = { category: { name: { eq: "accessory" } }, type: { slugType: { eq: "chasha" } } };
    const result = await facets({ locale: "uk", filters, groups: [{ field: "brand.slug.in", values: ["a", "b"] }] });
    assert.deepEqual(result.groups["brand.slug.in"], { a: 1, b: 0 });
  });

  test("rejects unknown paths, ranges and oversized requests", async () => {
    const rejected = async (requestGroups) => {
      const result = await graphql(FACETS, { locale: "uk", filters: accessoryA, groups: requestGroups });
      assert.ok(result.errors, JSON.stringify(result));
      assert.equal(result.data?.productFacets ?? null, null);
      return result.errors[0];
    };
    for (const field of ["brand.secret.in", "product.x.in", "price.between", "brand.in", "compatibilitySetRef.eq"]) {
      const error = await rejected([{ field, values: ["a"] }]);
      assert.match(error.message, /Invalid facet field/, field);
      assert.equal(error.extensions?.error?.name, "ValidationError", field);
    }
    const many = Array.from({ length: 201 }, (_, index) => "v" + index);
    assert.match((await rejected([{ field: "brand.slug.in", values: many }])).message, /At most 200/);
    const thirteen = Array.from({ length: 13 }, () => ({ field: "brand.slug.in", values: ["a"] }));
    assert.match((await rejected(thirteen)).message, /At most 12/);
    assert.match((await rejected([{ field: "brand.slug.in", values: [{ a: 1 }] }])).message, /Invalid facet value/);
  });

  test("rejects tokenless and admin callers", async () => {
    const variables = { locale: "uk", filters: accessoryA, groups };
    assert.ok((await graphql(FACETS, variables, "")).errors);
    const viaAdmin = await admin("POST", "/graphql", { query: FACETS, variables });
    assert.ok(viaAdmin.status >= 400 || viaAdmin.body.errors, JSON.stringify(viaAdmin.body));
    const authenticated = await strapi.db.query("plugin::users-permissions.role").findOne({ where: { type: "authenticated" } });
    await strapi.db.query("plugin::users-permissions.permission").create({
      data: { action: "api::product.product.find", role: authenticated.id },
    });
    const user = await strapi.db.query("plugin::users-permissions.user").create({
      data: { username: "facet-shopper", email: "facet-shopper@example.com", provider: "local", confirmed: true, role: authenticated.id },
    });
    const jwt = await strapi.plugin("users-permissions").service("jwt").issue({ id: user.id });
    assert.match(JSON.stringify(await graphql(FACETS, variables, jwt)), /Forbidden/);
  });

  test("facetFilter builds GraphQL filters", () => {
    assert.deepEqual(facetFilter(strapi, "brand.slug.in", "a"), { brand: { slug: { in: ["a"] } } });
    assert.deepEqual(facetFilter(strapi, "numberOf.gt", 0), { numberOf: { gt: 0 } });
    assert.deepEqual(facetFilter(strapi, "currentProduct.coal.size.in", "25"), {
      currentProduct: { coal: { size: { in: ["25"] } } },
    });
    for (const field of ["brand.secret.in", "product.x.in", "price.between", "brand.in", "price", ""]) {
      assert.throws(() => facetFilter(strapi, field, "a"), { name: "ValidationError" }, field);
    }
  });
});
